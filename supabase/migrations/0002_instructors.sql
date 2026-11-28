-- Drivers Ed Scheduler: instructors + automatic instructor assignment
-- Run once in the Supabase SQL editor, after 0001_schema.sql.

-- Driving instructors (shared across classes).
create table if not exists instructors (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  email       text,
  phone       text,
  token       text not null unique default encode(gen_random_bytes(16), 'hex'),
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

-- Which drive times each instructor can work.
create table if not exists instructor_availability (
  instructor_id uuid not null references instructors(id) on delete cascade,
  drive_id      uuid not null references drives(id) on delete cascade,
  primary key (instructor_id, drive_id)
);
create index if not exists availability_drive_idx on instructor_availability(drive_id);

-- Who is driving each drive. 'manual' picks are never changed by auto-assign.
alter table drives add column if not exists instructor_id uuid references instructors(id) on delete set null;
alter table drives add column if not exists assign_method text check (assign_method in ('auto','manual'));
create index if not exists drives_instructor_idx on drives(instructor_id);

-- Where drives start and who families call, shown on schedules and calendar events.
alter table classes add column if not exists location text;
alter table classes add column if not exists office_phone text;

alter table instructors enable row level security;
alter table instructor_availability enable row level security;

-- Is instructor I free for drive D (available, and not already driving an overlapping drive)?
create or replace function instructor_free(p_instructor uuid, p_drive uuid)
returns boolean language sql stable as $$
  select exists (select 1 from instructor_availability a where a.instructor_id = p_instructor and a.drive_id = p_drive)
     and exists (select 1 from instructors i where i.id = p_instructor and i.active)
     and not exists (
       select 1
       from drives d join drives o on o.instructor_id = p_instructor and o.id <> d.id
       where d.id = p_drive
         and o.drive_date = d.drive_date
         and o.start_time < d.end_time
         and d.start_time < o.end_time
     );
$$;

-- Assign instructors to every drive in a class.
-- 1. Hardest groups first (fewest instructors available to them).
-- 2. Each group gets the instructor who can cover the MOST of its drives
--    (ties go to whoever has the fewest drives so far, to share the load).
-- 3. Any drive still open gets a substitute: someone already in that group
--    first, otherwise the least-busy free instructor.
-- Manual assignments are kept. Returns {drives, covered, unfilled}.
create or replace function assign_instructors(p_class uuid)
returns jsonb language plpgsql as $$
declare
  g record;
  d record;
  cand record;
  best uuid;
  clash uuid;
begin
  perform pg_advisory_xact_lock(hashtext('instructors'));

  update drives set instructor_id = null, assign_method = null
  where assign_method = 'auto'
    and group_id in (select id from groups where class_id = p_class);

  for g in
    select gr.id
    from groups gr
    where gr.class_id = p_class
    order by (
      select count(distinct a.instructor_id)
      from instructor_availability a
      join drives dr on dr.id = a.drive_id
      join instructors i on i.id = a.instructor_id and i.active
      where dr.group_id = gr.id
    ), gr.sort, gr.name
  loop
    select i.id into best
    from instructors i
    where i.active
    order by
      (select count(*) from drives dr
        where dr.group_id = g.id and dr.instructor_id is null and instructor_free(i.id, dr.id)) desc,
      (select count(*) from drives dr where dr.instructor_id = i.id),
      i.name
    limit 1;

    if best is not null and exists (
      select 1 from drives dr where dr.group_id = g.id and dr.instructor_id is null and instructor_free(best, dr.id)
    ) then
      for d in select id from drives where group_id = g.id and instructor_id is null order by drive_date, start_time loop
        if instructor_free(best, d.id) then
          update drives set instructor_id = best, assign_method = 'auto' where id = d.id;
        end if;
      end loop;
    end if;
  end loop;

  -- Substitutes for anything left open.
  for d in
    select dr.id, dr.group_id
    from drives dr join groups gr on gr.id = dr.group_id
    where gr.class_id = p_class and dr.instructor_id is null
    order by dr.drive_date, dr.start_time
  loop
    select i.id into best
    from instructors i
    where i.active and instructor_free(i.id, d.id)
    order by
      exists (select 1 from drives x where x.group_id = d.group_id and x.instructor_id = i.id) desc,
      (select count(*) from drives x where x.instructor_id = i.id),
      i.name
    limit 1;
    if best is not null then
      update drives set instructor_id = best, assign_method = 'auto' where id = d.id;
    end if;
  end loop;

  -- Swaps: an open drive whose only available instructors are busy at that time.
  -- Hand the clashing drive to someone else who is free, then take the open one.
  for d in
    select dr.id
    from drives dr join groups gr on gr.id = dr.group_id
    where gr.class_id = p_class and dr.instructor_id is null
    order by dr.drive_date, dr.start_time
  loop
    for cand in
      select a.instructor_id as id
      from instructor_availability a join instructors x on x.id = a.instructor_id and x.active
      where a.drive_id = d.id
    loop
      select o.id into clash
      from drives o join drives me on me.id = d.id
      where o.instructor_id = cand.id and o.assign_method = 'auto'
        and o.drive_date = me.drive_date and o.start_time < me.end_time and me.start_time < o.end_time
      limit 1;
      continue when clash is null;
      select j.id into best
      from instructors j
      where j.active and j.id <> cand.id and instructor_free(j.id, clash)
      order by (select count(*) from drives x where x.instructor_id = j.id), j.name
      limit 1;
      continue when best is null;
      update drives set instructor_id = best where id = clash;
      if instructor_free(cand.id, d.id) then
        update drives set instructor_id = cand.id, assign_method = 'auto' where id = d.id;
        exit;
      else
        update drives set instructor_id = cand.id where id = clash; -- undo
      end if;
    end loop;
  end loop;

  return (
    select jsonb_build_object(
      'drives', count(*),
      'covered', count(*) filter (where dr.instructor_id is not null),
      'unfilled', count(*) filter (where dr.instructor_id is null)
    )
    from drives dr join groups gr on gr.id = dr.group_id
    where gr.class_id = p_class
  );
end;
$$;

-- Admin override for one drive (null clears it). Refuses a double-booking.
create or replace function set_drive_instructor(p_drive uuid, p_instructor uuid)
returns jsonb language plpgsql as $$
begin
  perform pg_advisory_xact_lock(hashtext('instructors'));
  if p_instructor is not null and exists (
    select 1 from drives d join drives o on o.instructor_id = p_instructor and o.id <> d.id
    where d.id = p_drive and o.drive_date = d.drive_date and o.start_time < d.end_time and d.start_time < o.end_time
  ) then
    return jsonb_build_object('status','error','message','That instructor is already driving at that time.');
  end if;
  update drives
  set instructor_id = p_instructor,
      assign_method = case when p_instructor is null then null else 'manual' end
  where id = p_drive;
  return jsonb_build_object('status','ok');
end;
$$;

-- Called from an instructor's private link: replace their availability for the
-- given classes with the checked drives. Auto-assigned drives they unchecked
-- are released so the office can re-run assignment.
create or replace function save_availability(p_token text, p_classes uuid[], p_drives uuid[])
returns jsonb language plpgsql as $$
declare
  v_id uuid;
begin
  select id into v_id from instructors where token = p_token and active;
  if v_id is null then
    return jsonb_build_object('status','error','message','This link is not valid.');
  end if;
  perform pg_advisory_xact_lock(hashtext('instructors'));

  delete from instructor_availability a
  using drives d, groups g
  where a.instructor_id = v_id and d.id = a.drive_id and g.id = d.group_id and g.class_id = any(p_classes);

  insert into instructor_availability (instructor_id, drive_id)
  select v_id, d.id
  from drives d join groups g on g.id = d.group_id
  where d.id = any(coalesce(p_drives, '{}')) and g.class_id = any(p_classes)
  on conflict do nothing;

  update drives d set instructor_id = null, assign_method = null
  from groups g
  where g.id = d.group_id and g.class_id = any(p_classes)
    and d.instructor_id = v_id and d.assign_method = 'auto'
    and not exists (select 1 from instructor_availability a where a.instructor_id = v_id and a.drive_id = d.id);

  return jsonb_build_object('status','ok','count',(select count(*) from instructor_availability where instructor_id = v_id));
end;
$$;

-- Same lockdown and grants as the rest of the app.
do $$
declare f text;
begin
  foreach f in array array[
    'instructor_free(uuid,uuid)','assign_instructors(uuid)','set_drive_instructor(uuid,uuid)',
    'save_availability(text,uuid[],uuid[])'
  ] loop
    execute format('revoke execute on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke execute on function %s from anon', f);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke execute on function %s from authenticated', f);
    end if;
  end loop;
end $$;

grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
