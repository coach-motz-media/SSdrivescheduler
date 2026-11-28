-- Optional: demo instructors for "Demo Class". Run after 0002_instructors.sql
-- and seed_demo.sql. Creates 6 made-up instructors with different
-- availability, then runs automatic assignment.
-- Remove later with: delete from instructors where email like '%@demo.example.com';

do $$
declare
  v_class uuid;
  r record;
begin
  select id into v_class from classes where name = 'Demo Class';
  if v_class is null then
    raise exception 'Run seed_demo.sql first (no Demo Class found).';
  end if;

  delete from instructors where email like '%@demo.example.com';

  insert into instructors (name, email) values
    ('Dana Hayes',   'dana@demo.example.com'),    -- weekday evenings
    ('Marcus Cole',  'marcus@demo.example.com'),  -- weekends
    ('Tina Brooks',  'tina@demo.example.com'),    -- almost anything
    ('Greg Olsen',   'greg@demo.example.com'),    -- afternoons
    ('Priya Shah',   'priya@demo.example.com'),   -- mornings, away the 3rd week
    ('Luis Romero',  'luis@demo.example.com');    -- fills in here and there

  perform setseed(0.61);
  for r in
    select d.id, d.drive_date, d.start_time,
           extract(isodow from d.drive_date) as dow,
           d.drive_date - (select min(drive_date) from drives d2 join groups g2 on g2.id = d2.group_id where g2.class_id = v_class) as day_no
    from drives d join groups g on g.id = d.group_id
    where g.class_id = v_class
  loop
    insert into instructor_availability (instructor_id, drive_id)
    select i.id, r.id from instructors i
    where i.email like '%@demo.example.com'
      and case i.name
        when 'Dana Hayes'  then r.dow <= 5 and r.start_time >= time '16:00' and random() < 0.9
        when 'Marcus Cole' then r.dow >= 6 and random() < 0.9
        when 'Tina Brooks' then random() < 0.75
        when 'Greg Olsen'  then r.start_time >= time '12:00' and random() < 0.7
        when 'Priya Shah'  then r.start_time < time '12:00' and not (r.day_no between 14 and 20) and random() < 0.9
        when 'Luis Romero' then random() < 0.35
      end
    on conflict do nothing;
  end loop;

  perform assign_instructors(v_class);
end $$;

select i.name, count(d.id) as drives_assigned
from instructors i left join drives d on d.instructor_id = i.id
where i.email like '%@demo.example.com'
group by i.name order by drives_assigned desc;
