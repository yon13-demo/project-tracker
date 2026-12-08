-- TEST ONLY. v23: what Weave remembers about a file's mapping (ph_mpp_maps). Runs after ph-v22.sql.
select set_config('tests.file', 'ph-v23-mpp-maps', false);
create temp table hk as select (select id from public.projects where project_code = '2260801') as pid;
grant select on hk to authenticated, anon;

select tests.login('00000000-0000-0000-0000-000000000077');
select tests.throws('viewer: cannot save a mapping', $$select public.ph_mpp_map_set((select pid from hk), 'x', '{}')$$, '42501');
select tests.eq('viewer: reads the mappings (none yet)', public.ph_mpp_maps(), '[]'::jsonb);
select tests.logout();

select tests.login('00000000-0000-0000-0000-000000000002');
select tests.throws('a type outside 1–8', $$select public.ph_mpp_map_set((select pid from hk), 'x', '{"9": [1]}')$$, '22023');
select tests.throws('a UID that is not a whole number', $$select public.ph_mpp_map_set((select pid from hk), 'x', '{"7": [1.5]}')$$, '22023');
select tests.throws('not an object', $$select public.ph_mpp_map_set((select pid from hk), 'x', '[1]')$$, '22023');
select tests.throws('an unknown project', $$select public.ph_mpp_map_set(gen_random_uuid(), 'x', '{}')$$, 'P0002');
create temp table s1 as select public.ph_mpp_map_set((select pid from hk), '  2260801_Henkel_ Ims ts ap small mixer ', '{"7": [1259], "8": [1266, 1267], "5": []}') as j;
select tests.logout();
select tests.eq('saved: the trimmed name, the picks without the empty one', (select format('%s %s %s', e ->> 'code', e ->> 'root_name', e -> 'picks') from s1, jsonb_array_elements(j) e),
  '2260801 2260801_Henkel_ Ims ts ap small mixer {"7": [1259], "8": [1266, 1267]}');
select tests.login('00000000-0000-0000-0000-000000000002');
select public.ph_mpp_map_set((select pid from hk), 'Henkel', '{"7": [996]}');
select tests.logout();
select tests.eq('saved again: replaced, still one row', (select format('%s %s', count(*), max(picks::text)) from public.ph_mpp_maps), '1 {"7": [996]}');
select tests.anon();
select tests.throws('anon: refused', $$select public.ph_mpp_maps()$$, '42501');
select tests.logout();
