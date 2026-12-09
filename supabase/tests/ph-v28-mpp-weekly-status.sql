-- TEST ONLY. v28: the weekly status from MS Project (ph_mpp_status), shown next to Log Harian in ph_explorer and the TV.
-- Runs after ph-v27-pic-shares-fix.sql: the workbook row "Alpha" is linked to a Weave project.
select set_config('tests.file', 'ph-v28-mpp-weekly-status', false);
create temp table s8 as select (select lk.project_id from private.ph_link('Alpha') lk) as pid;
grant select on s8 to authenticated, anon;

select tests.login('00000000-0000-0000-0000-000000000077');
select tests.throws('viewer: cannot save a status', $$select public.ph_mpp_status_set((select pid from s8), date '2026-12-08', '[]')$$, '42501');
select tests.eq('viewer: reads the weeks (none yet)', public.ph_mpp_status_list((select pid from s8)), '[]'::jsonb);
select tests.logout();

select tests.login('00000000-0000-0000-0000-000000000002');
select tests.throws('a % above 100', $$select public.ph_mpp_status_set((select pid from s8), date '2026-12-08', '[{"slot": 1, "pct": 1.5}]')$$, '22023');
select tests.throws('a type outside 1–8', $$select public.ph_mpp_status_set((select pid from s8), date '2026-12-08', '[{"slot": 9, "pct": 0.5}]')$$, '22023');
select tests.throws('not a list', $$select public.ph_mpp_status_set((select pid from s8), date '2026-12-08', '{"slot": 1}')$$, '22023');
select public.ph_mpp_status_set((select pid from s8), date '2026-11-30', '[{"slot": 1, "pct": 0.5, "actual_start": "2026-11-02", "tasks": 2}]', 'Alpha_R1.xml');
select public.ph_mpp_status_set((select pid from s8), date '2026-12-07', '[{"slot": 1, "pct": 0.7}]', 'Alpha_R2.xml');
select public.ph_mpp_status_set((select pid from s8), date '2026-12-09', '[{"slot": 1, "pct": 0.8, "actual_start": "2026-11-02"}]', 'Alpha_R3.xml');   -- same week: replaces
create temp table ex8 as select public.ph_explorer() as j;
select tests.logout();

select tests.eq('one row per week: the second file of a week replaced the first', (select count(*)::text from public.ph_mpp_status where project_id = (select pid from s8)), '2');
select tests.eq('explorer: Alpha type 1 shows the meeting''s 80 % (9 Dec), 50 % the week before, its actual start',
  (select format('%s %s %s %s', t ->> 'mpp_pct', t ->> 'mpp_pct_date', t ->> 'mpp_pct_prev', t ->> 'mpp_actual_start')
   from ex8, jsonb_array_elements(j -> 'projects') p, jsonb_array_elements(p -> 'types') t
   where p ->> 'name' = 'Alpha' and (t ->> 'slot')::int = 1 limit 1), '0.8 2026-12-09 0.5 2026-11-02');
select tests.eq('explorer: Log Harian progress is still there, untouched',
  (select count(*)::text from ex8, jsonb_array_elements(j -> 'projects') p, jsonb_array_elements(p -> 'types') t
   where p ->> 'name' = 'Alpha' and t ? 'progress'), (select count(*)::text from ex8, jsonb_array_elements(j -> 'projects') p, jsonb_array_elements(p -> 'types') t where p ->> 'name' = 'Alpha'));

select tests.anon();
select tests.eq('TV: the same 80 % (found by the project code)',
  (select t ->> 'mpp_pct' from jsonb_array_elements(public.ph_dashboard_tv() -> 'projects') p, jsonb_array_elements(p -> 'types') t
   where p ->> 'name' = 'Alpha' and (t ->> 'slot')::int = 1 limit 1), '0.8');
select tests.throws('anon: cannot read the weeks', $$select public.ph_mpp_status_list((select pid from s8))$$, '42501');
select tests.logout();
