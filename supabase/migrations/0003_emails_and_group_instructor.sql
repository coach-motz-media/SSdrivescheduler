-- Drivers Ed Scheduler: confirmation emails + one-click group instructor.
-- Run once in the Supabase SQL editor, after 0002_instructors.sql.

-- When the family was last emailed their schedule (null = needs an email).
alter table placements add column if not exists notified_at timestamptz;
-- When the office was emailed that this class filled up.
alter table classes add column if not exists filled_notified_at timestamptz;

-- Existing placements from before this update: don't email everyone at once.
update placements set notified_at = now() where notified_at is null;

-- A moved student should get a fresh confirmation email.
create or replace function move_student(p_student uuid, p_group uuid, p_force boolean default false)
returns jsonb language plpgsql as $$
declare
  v_class uuid;
  v_seats int;
  v_rank int;
begin
  select s.class_id, c.seats_per_group into v_class, v_seats
  from students s join classes c on c.id = s.class_id where s.id = p_student;
  if v_class is null or not exists (select 1 from groups where id = p_group and class_id = v_class) then
    return jsonb_build_object('status','error','message','Student or group not found in this class.');
  end if;
  perform pg_advisory_xact_lock(hashtext('place:' || v_class::text));
  if not p_force and (select count(*) from placements where group_id = p_group and student_id <> p_student) >= v_seats then
    return jsonb_build_object('status','error','message','That group is full.');
  end if;
  select rank into v_rank from rankings where student_id = p_student and group_id = p_group;
  insert into placements (student_id, group_id, method, rank_got, notified_at)
  values (p_student, p_group, 'manual', v_rank, null)
  on conflict (student_id) do update
    set group_id = excluded.group_id, method = 'manual', rank_got = excluded.rank_got, placed_at = now(),
        notified_at = case when placements.group_id = excluded.group_id then placements.notified_at else null end;
  perform fill_waitlist(v_class);
  return jsonb_build_object('status','ok');
end;
$$;

-- Set one instructor for every drive in a group (null clears them all).
-- Drives where that instructor is already driving somewhere else at the same
-- time are skipped and listed. Returns {set, skipped: [dates]}.
create or replace function set_group_instructor(p_group uuid, p_instructor uuid)
returns jsonb language plpgsql as $$
declare
  d record;
  n int := 0;
  skipped text[] := '{}';
begin
  perform pg_advisory_xact_lock(hashtext('instructors'));
  for d in select id, drive_date, start_time, end_time from drives where group_id = p_group order by drive_date, start_time loop
    if p_instructor is not null and exists (
      select 1 from drives o
      where o.instructor_id = p_instructor and o.id <> d.id
        and o.drive_date = d.drive_date and o.start_time < d.end_time and d.start_time < o.end_time
    ) then
      skipped := skipped || to_char(d.drive_date, 'FMMon FMDD');
    else
      update drives
      set instructor_id = p_instructor,
          assign_method = case when p_instructor is null then null else 'manual' end
      where id = d.id;
      n := n + 1;
    end if;
  end loop;
  return jsonb_build_object('set', n, 'skipped', to_jsonb(skipped));
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['move_student(uuid,uuid,boolean)','set_group_instructor(uuid,uuid)'] loop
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
