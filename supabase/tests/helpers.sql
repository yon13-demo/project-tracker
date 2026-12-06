-- TEST ONLY. Assertion helpers for the project-hours database tests (scripts/test-ph-sql.sh).
-- Results go to tests.results; the runner prints every failure and exits non-zero if there is one.

create schema tests;
grant usage on schema tests to anon, authenticated, service_role;
create table tests.results (id serial primary key, file text, label text not null, ok boolean not null, detail text);

-- Runs as its owner so a test can record a result while it is acting as anon or authenticated.
create function tests.record(p_label text, p_ok boolean, p_detail text default null) returns void
language sql security definer set search_path = '' as $$
  insert into tests.results (file, label, ok, detail) values (current_setting('tests.file', true), p_label, p_ok, p_detail);
$$;
grant execute on function tests.record(text, boolean, text) to anon, authenticated, service_role;

create function tests.ok(p_label text, p_cond boolean, p_detail text default null) returns void language sql as $$
  select tests.record(p_label, coalesce(p_cond, false),
    case when coalesce(p_cond, false) then null else coalesce(p_detail, 'condition was ' || coalesce(p_cond::text, 'NULL')) end);
$$;

create function tests.eq(p_label text, p_actual anyelement, p_expected anyelement) returns void language sql as $$
  select tests.record(p_label, p_actual is not distinct from p_expected,
    case when p_actual is not distinct from p_expected then null
         else format('got %s, expected %s', coalesce(p_actual::text, 'NULL'), coalesce(p_expected::text, 'NULL')) end);
$$;

-- Runs p_sql as the CURRENT role (security invoker) and checks it fails with p_state (42501 = permission denied).
create function tests.throws(p_label text, p_sql text, p_state text) returns void language plpgsql as $$
begin
  execute p_sql;
  perform tests.record(p_label, false, 'no error, expected ' || p_state);
exception when others then
  perform tests.record(p_label, sqlstate = p_state,
    case when sqlstate = p_state then null else format('got %s (%s), expected %s', sqlstate, sqlerrm, p_state) end);
end $$;

create function tests.runs(p_label text, p_sql text) returns void language plpgsql as $$
begin
  execute p_sql;
  perform tests.record(p_label, true);
exception when others then
  perform tests.record(p_label, false, format('%s: %s', sqlstate, sqlerrm));
end $$;

grant execute on all functions in schema tests to anon, authenticated, service_role;

-- An Excel value against a database value: '-', '' and null all mean "nothing"; 1/0 match true/false;
-- numbers match within 1e-9 (Excel works in binary floating point, the database in exact decimals).
create function tests.same(a jsonb, e jsonb) returns boolean language sql immutable as $$
  select case
    when e is null or e = 'null'::jsonb or e = '"-"'::jsonb or e = '""'::jsonb
      then a is null or a = 'null'::jsonb or a = '"-"'::jsonb or a = '""'::jsonb
    when jsonb_typeof(e) = 'number' and jsonb_typeof(a) = 'number'
      then abs((a #>> '{}')::numeric - (e #>> '{}')::numeric) <= 1e-9 * greatest(1, abs((e #>> '{}')::numeric))
    when jsonb_typeof(e) = 'number' and jsonb_typeof(a) = 'boolean'
      then (e #>> '{}')::numeric = case when (a #>> '{}')::boolean then 1 else 0 end
    else (a #>> '{}') is not distinct from (e #>> '{}')
  end;
$$;

-- Every field of every expected row must match the actual row with the same key fields.
create function tests.rows_match(p_label text, p_actual jsonb, p_expected jsonb, p_keys text[], p_skip text[] default '{}')
returns void language plpgsql as $$
declare
  e jsonb; a jsonb; k text; id text; bad text[] := '{}'; n int := 0;
begin
  for e in select x from jsonb_array_elements(coalesce(p_expected, '[]')) x loop
    id := (select string_agg(kk || '=' || (e ->> kk), ',') from unnest(p_keys) kk);
    select x into a from jsonb_array_elements(coalesce(p_actual, '[]')) x
      where (select bool_and(x -> kk = e -> kk) from unnest(p_keys) kk);
    if a is null then bad := bad || (id || ': row missing'); continue; end if;
    for k in select jsonb_object_keys(e) loop
      continue when k = any(p_keys) or k = any(p_skip);
      n := n + 1;
      if not tests.same(a -> k, e -> k) then
        bad := bad || format('%s %s: got %s, expected %s', id, k, coalesce(a -> k, 'null'::jsonb), e -> k);
      end if;
    end loop;
  end loop;
  perform tests.record(format('%s (%s values)', p_label, n), cardinality(bad) = 0, array_to_string(bad[1:40], E'\n'));
end $$;

-- Test users. Badge 2 is seeded by schema-v11 as the first uploader.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000002', 'uploader@test.local'),
  ('00000000-0000-0000-0000-000000000077', 'viewer@test.local'),
  ('00000000-0000-0000-0000-000000000099', 'nolist@test.local'),
  ('00000000-0000-0000-0000-0000000000aa', 'nobadge@test.local'),
  ('00000000-0000-0000-0000-0000000000ad', 'admin@test.local');
insert into public.profiles (id, full_name, role) values
  ('00000000-0000-0000-0000-000000000002', 'Uploader Dua', 'user'),
  ('00000000-0000-0000-0000-000000000077', 'Viewer Manajemen', 'user'),
  ('00000000-0000-0000-0000-000000000099', 'Tanpa Akses', 'user'),
  ('00000000-0000-0000-0000-0000000000aa', 'Tanpa Badge', 'user'),
  ('00000000-0000-0000-0000-0000000000ad', 'Admin Weave', 'admin');
insert into public.profile_badges (profile_id, badge_number) values
  ('00000000-0000-0000-0000-000000000002', '2'),
  ('00000000-0000-0000-0000-000000000077', '77'),
  ('00000000-0000-0000-0000-000000000099', '99');
insert into public.ph_access (badge_number, can_upload, can_view, note) values ('77', false, true, 'test: management viewer');
insert into public.projects (project_code, name, company) values ('2250101', 'Alpha Mixing Skid', 'PT Alpha'), ('2250102', 'Beta Tank', 'PT Beta');

-- Act as a signed-in user (as PostgREST does) or as the anon key; tests.logout() goes back to the superuser.
create function tests.login(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, false);
  execute 'set role authenticated';
end $$;
create function tests.anon() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', false);
  execute 'set role anon';
end $$;
create function tests.logout() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', '', false);
end $$;
grant execute on function tests.login(uuid), tests.anon(), tests.logout() to anon, authenticated;

-- A small valid upload: project 1 "Alpha" with two log rows. p_rows adds more log rows.
create function tests.mini_payload(p_rows jsonb default '[]') returns jsonb language sql as $$
  select jsonb_build_object(
    'version', 1,
    'file', jsonb_build_object('name', 'mini.xlsx', 'modified_at', null, 'size', 1000),
    'check_ref_date', '2026-11-30',
    'settings', jsonb_build_object('hours_per_day', 8, 'warn_pct', 0.75, 'crit_pct', 0.9, 'manual_ref_date', '2026-11-30',
      'workdays_per_week', 5, 'index_ok', 0.9, 'index_warn', 0.75, 'index_min_used', 0.1, 'overrun_pct', 0.1,
      'progress_options', jsonb_build_array(0, 0.2, 0.5, 0.8, 1)),
    'work_types', (select jsonb_agg(jsonb_build_object('slot', i, 'name', 'T' || i) order by i) from generate_series(1, 8) i),
    'pics', jsonb_build_array(jsonb_build_object('slot', 1, 'name', 'Ana'), jsonb_build_object('slot', 2, 'name', 'Budi')),
    'projects', (select jsonb_agg(jsonb_build_object('slot', i, 'name', case i when 1 then 'Alpha' else 'Project ' || i end,
      'mgmt_note', case i when 1 then 'catatan manajemen rahasia' end) order by i) from generate_series(1, 20) i),
    'allocations', (select jsonb_agg(jsonb_build_object('project_slot', p, 'type_slot', t, 'hours', case when p = 1 then 40 else 0 end,
      'remark', case when p = 1 and t = 1 then 'remark rahasia' end) order by p, t) from generate_series(1, 20) p, generate_series(1, 8) t),
    'log', jsonb_build_array(
      jsonb_build_object('row_no', 6, 'work_date', '2026-11-02', 'project', 'Alpha', 'work_type', 'T1', 'pic', 'Ana', 'hours', null, 'progress', null, 'done', false, 'note', 'isi catatan rahasia'),
      jsonb_build_object('row_no', 7, 'work_date', '2026-11-03', 'project', 'Alpha', 'work_type', 'T1', 'pic', 'Budi', 'hours', 4, 'progress', 0.5, 'done', false, 'note', null)
    ) || p_rows,
    'mpp', jsonb_build_object('export_date', '2026-11-30', 'tasks', '[]'::jsonb),
    'mpp_map', (select jsonb_agg(jsonb_build_object('project_slot', p, 'type_slot', t, 'rule', null, 'uid1', null, 'uid2', null, 'uid3', null,
      'manual_start', null, 'manual_finish', null) order by p, t) from generate_series(1, 20) p, generate_series(1, 8) t),
    'workbook_check', '[]'::jsonb
  );
$$;
grant execute on function tests.mini_payload(jsonb) to authenticated, anon;

-- v13 reads actual hours from Weave's worklog by default; the v11/v12 tests are about the uploaded Log Harian.
update public.ph_config set log_source = 'upload';
