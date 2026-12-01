-- Drivers Ed Scheduler: one instructor per group + TBD drives.
-- Run once in the Supabase SQL editor, after 0003.

-- Dates a student can't make (marked when ranking groups).
create table if not exists student_conflicts (
  student_id uuid not null references students(id) on delete cascade,
  drive_id   uuid not null references drives(id) on delete cascade,
  primary key (student_id, drive_id)
);
create index if not exists conflicts_drive_idx on student_conflicts(drive_id);
alter table student_conflicts enable row level security;

-- Save the dates a student can't make (only drives in their own class).
create or replace function save_student_conflicts(p_token text, p_drives uuid[])
returns void language plpgsql as $$
declare v_student uuid; v_class uuid;
begin
  select id, class_id into v_student, v_class from students where token = p_token;
  if v_student is null then return; end if;
  delete from student_conflicts where student_id = v_student;
  insert into student_conflicts (student_id, drive_id)
  select v_student, d.id
  from drives d join groups g on g.id = d.group_id
  where d.id = any(coalesce(p_drives, '{}')) and g.class_id = v_class
  on conflict do nothing;
end;
$$;

-- One instructor per group, for every drive they can make.
-- 1. Groups with the fewest possible instructors go first.
-- 2. A group that already has a hand-picked instructor keeps them.
-- 3. Otherwise the group gets the instructor who can make the MOST of its
--    drives without being double-booked (ties: whoever has fewer drives so far).
-- 4. Drives that instructor can't make stay open: they are TBD.
-- Returns {groups, full_groups, drives, covered, tbd}.
create or replace function assign_instructors(p_class uuid)
returns jsonb language plpgsql as $$
declare
  g record;
  d record;
  best uuid;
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
    select instructor_id into best
    from drives where group_id = g.id and assign_method = 'manual' and instructor_id is not null
    group by instructor_id order by count(*) desc limit 1;

    if best is null then
      select i.id into best
      from instructors i
      where i.active
      order by
        (select count(*) from drives dr where dr.group_id = g.id and instructor_free(i.id, dr.id)) desc,
        (select count(*) from drives dr where dr.instructor_id = i.id),
        i.name
      limit 1;
      if best is not null and not exists (
        select 1 from drives dr where dr.group_id = g.id and instructor_free(best, dr.id)
      ) then
        best := null;
      end if;
    end if;

    if best is not null then
      for d in select id from drives where group_id = g.id and instructor_id is null order by drive_date, start_time loop
        if instructor_free(best, d.id) then
          update drives set instructor_id = best, assign_method = 'auto' where id = d.id;
        end if;
      end loop;
    end if;
  end loop;

  return (
    with per as (
      select gr.id,
             count(dr.id) as n,
             count(dr.id) filter (
               where dr.instructor_id is not null
                 and not exists (
                   select 1 from student_conflicts sc join placements p on p.student_id = sc.student_id
                   where sc.drive_id = dr.id and p.group_id = gr.id)
             ) as ok
      from groups gr left join drives dr on dr.group_id = gr.id
      where gr.class_id = p_class
      group by gr.id
    )
    select jsonb_build_object(
      'groups', count(*),
      'full_groups', count(*) filter (where n > 0 and ok = n),
      'drives', coalesce(sum(n), 0),
      'covered', coalesce(sum(ok), 0),
      'tbd', coalesce(sum(n - ok), 0)
    ) from per
  );
end;
$$;

-- Give a (TBD) drive a new date/time. Keeps the group's instructor if they
-- are free then, and clears old "can't make it" marks for that drive.
create or replace function reschedule_drive(p_drive uuid, p_date date, p_start time, p_end time)
returns jsonb language plpgsql as $$
declare
  v_group uuid;
  v_inst uuid;
begin
  if p_end <= p_start then
    return jsonb_build_object('status','error','message','End time must be after start time.');
  end if;
  perform pg_advisory_xact_lock(hashtext('instructors'));
  select group_id into v_group from drives where id = p_drive;
  if v_group is null then
    return jsonb_build_object('status','error','message','Drive not found.');
  end if;
  select instructor_id into v_inst from drives
  where group_id = v_group and instructor_id is not null
  group by instructor_id order by count(*) desc limit 1;

  update drives set drive_date = p_date, start_time = p_start, end_time = p_end,
    instructor_id = null, assign_method = null
  where id = p_drive;
  delete from student_conflicts where drive_id = p_drive;

  if v_inst is not null and not exists (
    select 1 from drives o
    where o.instructor_id = v_inst and o.id <> p_drive
      and o.drive_date = p_date and o.start_time < p_end and p_start < o.end_time
  ) then
    update drives set instructor_id = v_inst, assign_method = 'manual' where id = p_drive;
    return jsonb_build_object('status','ok','instructor_kept', true);
  end if;
  return jsonb_build_object('status','ok','instructor_kept', false);
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['save_student_conflicts(text,uuid[])','assign_instructors(uuid)','reschedule_drive(uuid,date,time,time)'] loop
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
