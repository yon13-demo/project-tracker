-- TEST ONLY. v27: the PIC split when PICs change (review J4 MUST). Runs after ph-v26-pic-shares.sql: Alpha's type 1 has
-- Budi Wijaya only. Ana Putri (a1) and Budi Wijaya (b2) are Automation people.
select set_config('tests.file', 'ph-v27-pic-shares-fix', false);
create temp table s7 as select (select lk.project_id from private.ph_link('Alpha') lk) as pid,
  (select t.task_id from public.ph_plan_tasks t where t.project_id = (select lk.project_id from private.ph_link('Alpha') lk) and t.type_slot = 1) as tid;
grant select on s7 to authenticated, anon;
create or replace function pg_temp.v7() returns int language sql as $$ select (public.ph_plan_get((select pid from s7)) -> 'plan' ->> 'version')::int $$;
create or replace function pg_temp.sp7() returns text language sql as $$
  select string_agg(format('%s=%s', pr.full_name, coalesce(pe.share::text, '-')), ' ' order by pr.full_name)
  from public.ph_plan_people pe join public.profiles pr on pr.id = pe.profile_id where pe.task_id = (select tid from s7) $$;
create or replace function pg_temp.save(x jsonb) returns void language sql as $$
  select public.ph_plan_apply((select pid from s7), pg_temp.v7(), jsonb_build_object('tasks', jsonb_build_array(x || jsonb_build_object('task_id', (select tid from s7))))) $$;
create or replace function pg_temp.undo() returns void language sql as $$ select public.ph_plan_undo((select pid from s7), pg_temp.v7()) $$;
create or replace function pg_temp.asplanner(f text) returns void language plpgsql as $$
begin perform tests.login('00000000-0000-0000-0000-000000000002'); execute f; perform tests.logout(); end $$;

-- start: Ana 70 %, Budi the rest
select pg_temp.asplanner($$select pg_temp.save('{"people": ["00000000-0000-0000-0000-0000000000a1", "00000000-0000-0000-0000-0000000000b2"]}')$$);
select pg_temp.asplanner($$select pg_temp.save('{"shares": {"00000000-0000-0000-0000-0000000000a1": 0.7}}')$$);
select tests.eq('start: Ana 70 %, Budi the rest', pg_temp.sp7(), 'Ana Putri=0.700 Budi Wijaya=-');

-- 1. Ana removed (people only): logged, and undo brings her back with her 70 %
select pg_temp.asplanner($$select pg_temp.save('{"people": ["00000000-0000-0000-0000-0000000000b2"]}')$$);
select tests.eq('Ana removed: Budi alone, equal', pg_temp.sp7(), 'Budi Wijaya=-');
select tests.eq('the removed share is logged', (select (old -> 'shares' ->> '00000000-0000-0000-0000-0000000000a1') from public.ph_plan_changes
  where task_id = (select tid from s7) and field = 'shares' order by id desc limit 1), '0.700');
select pg_temp.asplanner($$select pg_temp.undo()$$);
select tests.eq('undo: Ana back with 70 %', pg_temp.sp7(), 'Ana Putri=0.700 Budi Wijaya=-');

-- 2. both set (25/75), Ana removed: Budi alone is not left at 75 %
select pg_temp.asplanner($$select pg_temp.save('{"shares": {"00000000-0000-0000-0000-0000000000a1": 0.25, "00000000-0000-0000-0000-0000000000b2": 0.75}}')$$);
select pg_temp.asplanner($$select pg_temp.save('{"people": ["00000000-0000-0000-0000-0000000000b2"]}')$$);
select tests.eq('a split that no longer adds up: equal again', pg_temp.sp7(), 'Budi Wijaya=-');
select pg_temp.asplanner($$select pg_temp.undo()$$);
select tests.eq('undo: 25 / 75 again', pg_temp.sp7(), 'Ana Putri=0.250 Budi Wijaya=0.750');

-- 3. checks: a share that rounds to 0, and a partial split of 100 % (the other PIC would get nothing)
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.throws('0.0004 rounds to 0: refused as a share, not by the table', $$select pg_temp.save('{"shares": {"00000000-0000-0000-0000-0000000000a1": 0.0004}}')$$, '22023');
select tests.throws('one of two at 100 %: the other would get 0', $$select pg_temp.save('{"shares": {"00000000-0000-0000-0000-0000000000a1": 1, "00000000-0000-0000-0000-0000000000b2": null}}')$$, '22023');
select tests.logout();
select tests.eq('refused saves changed nothing', pg_temp.sp7(), 'Ana Putri=0.250 Budi Wijaya=0.750');

-- 4. a PIC added to a full split: the split no longer adds up for three → equal; undo puts the two back as they were
select pg_temp.asplanner($$select pg_temp.save('{"people": ["00000000-0000-0000-0000-0000000000a1", "00000000-0000-0000-0000-0000000000b2", "00000000-0000-0000-0000-0000000000b1"]}')$$);
select tests.eq('third PIC added: equal for all three', pg_temp.sp7(), 'Ana Putri=- Budi Santoso=- Budi Wijaya=-');
select pg_temp.asplanner($$select pg_temp.undo()$$);
select tests.eq('undo: two PICs, 25 / 75', pg_temp.sp7(), 'Ana Putri=0.250 Budi Wijaya=0.750');
