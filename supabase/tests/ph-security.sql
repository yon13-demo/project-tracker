-- TEST ONLY. Who can do what (PROJECT_HOURS_DASHBOARD.md §9 security checklist).
select set_config('tests.file', 'ph-security', false);

-- ── The publishable (anon) key: only ph_dashboard_tv() ──
select tests.anon();
select tests.runs('anon: ph_dashboard_tv() works (no upload yet)', 'select public.ph_dashboard_tv()');
select tests.ok('anon: before the first upload the TV gets no upload and no projects',
  (select d -> 'upload' = 'null'::jsonb and jsonb_array_length(d -> 'projects') = 0 from (select public.ph_dashboard_tv() d) x));
select tests.throws('anon: reads ' || t, 'select * from public.' || t, '42501')
  from unnest(array['ph_access', 'ph_project_links', 'ph_uploads', 'ph_settings', 'ph_projects', 'ph_work_types', 'ph_pics',
                    'ph_allocations', 'ph_log', 'ph_mpp_tasks', 'ph_mpp_map', 'profile_badges', 'ph_mpp_links', 'ph_plan_projects',
                    'ph_plan_tasks', 'ph_plan_links', 'ph_plan_people', 'ph_plan_baselines', 'ph_plan_changes', 'ph_plan_signals',
                    'ph_calendar_holidays', 'ph_leave']) t;
select tests.throws('anon: ph_upload', $$select public.ph_upload(tests.mini_payload())$$, '42501');
select tests.throws('anon: ph_explorer', $$select public.ph_explorer('{}')$$, '42501');
select tests.throws('anon: ph_set_current', $$select public.ph_set_current(1)$$, '42501');
select tests.throws('anon: ph_upload_page', $$select public.ph_upload_page()$$, '42501');
select tests.throws('anon: ph_link_project', $$select public.ph_link_project('Alpha', null)$$, '42501');
select tests.throws('anon: ph_my_access', $$select public.ph_my_access()$$, '42501');
select tests.throws('anon: ph_access_list', $$select public.ph_access_list()$$, '42501');
select tests.throws('anon: ph_access_set', $$select public.ph_access_set('5', true, true, '')$$, '42501');
select tests.throws('anon: the private schema', $$select * from private.ph_calc_log(1)$$, '42501');
select tests.logout();

-- ── Signed in, no badge known yet ──
select tests.login('00000000-0000-0000-0000-0000000000aa');
select tests.eq('no badge: ph_my_access', public.ph_my_access(),
  '{"badge_known": false, "can_upload": false, "can_view": false, "can_plan": false, "is_admin": false}'::jsonb);
select tests.throws('no badge: ph_upload', $$select public.ph_upload(tests.mini_payload())$$, '42501');
select tests.throws('no badge: ph_explorer', $$select public.ph_explorer('{}')$$, '42501');
select tests.throws('no badge: reads ph_log directly', 'select * from public.ph_log', '42501');
select tests.throws('no badge: reads profile_badges', 'select * from public.profile_badges', '42501');
select tests.throws('no badge: gives itself badge 2', $$insert into public.profile_badges (profile_id, badge_number) values (auth.uid(), '2')$$, '42501');
select tests.throws('no badge: adds itself to ph_access', $$insert into public.ph_access (badge_number, can_upload, can_view) values ('5', true, true)$$, '42501');
select tests.throws('no badge: ph_access_list (not a Weave admin)', $$select public.ph_access_list()$$, '42501');
select tests.throws('no badge: ph_access_set (not a Weave admin)', $$select public.ph_access_set('5', true, true, '')$$, '42501');
select tests.logout();

-- ── Badge 99: known badge, not in the list ──
select tests.login('00000000-0000-0000-0000-000000000099');
select tests.eq('badge 99: ph_my_access', public.ph_my_access(),
  '{"badge_known": true, "can_upload": false, "can_view": false, "can_plan": false, "is_admin": false}'::jsonb);
select tests.throws('badge 99: ph_upload', $$select public.ph_upload(tests.mini_payload())$$, '42501');
select tests.throws('badge 99: ph_explorer', $$select public.ph_explorer('{}')$$, '42501');
select tests.throws('badge 99: changes its badge to 2', $$update public.profile_badges set badge_number = '2' where profile_id = auth.uid()$$, '42501');
select tests.logout();

-- ── Badge 2: the uploader ──
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.eq('badge 2: ph_my_access', public.ph_my_access(),
  '{"badge_known": true, "can_upload": true, "can_view": true, "can_plan": true, "is_admin": false}'::jsonb);
create temp table sec_up as select public.ph_upload(tests.mini_payload()) as r;
select tests.ok('badge 2: ph_upload returns the new upload id', (select (r ->> 'upload_id') is not null from sec_up), (select r::text from sec_up));
select tests.runs('badge 2: ph_explorer', $$select public.ph_explorer('{}')$$);
select tests.runs('badge 2: ph_upload_page', $$select public.ph_upload_page()$$);
select tests.runs('badge 2: links a workbook project to a Weave project',
  $$select public.ph_link_project('Alpha', (select id from public.projects where project_code = '2250101'))$$);
select tests.throws('badge 2: ph_upload refuses a log project that is not in Setup',
  $$select public.ph_upload(tests.mini_payload('[{"row_no": 8, "work_date": "2026-11-04", "project": "Gamma", "work_type": "T1", "pic": "Ana", "hours": null, "progress": null, "done": false, "note": null}]'))$$, '22023');
select tests.throws('badge 2: ph_upload refuses an unknown payload version', $$select public.ph_upload(tests.mini_payload() || '{"version": 2}')$$, '22023');
select tests.throws('badge 2: ph_upload refuses more than 5 MB',
  $$select public.ph_upload(tests.mini_payload(jsonb_build_array(jsonb_build_object('row_no', 9, 'work_date', '2026-11-04', 'project', 'Alpha', 'work_type', 'T1', 'pic', 'Ana', 'hours', null, 'progress', null, 'done', false, 'note', repeat('x', 5200000)))))$$, '22023');
select tests.throws('badge 2: ph_access_list (not a Weave admin)', $$select public.ph_access_list()$$, '42501');
select tests.logout();
select tests.ok('the upload was not changed by the refused uploads', (select count(*) = 1 from public.ph_uploads));
select tests.ok('the link is remembered by name', (select count(*) = 1 from public.ph_project_links where sheet_name = 'Alpha'));

-- ── Badge 77: management, view only ──
select tests.login('00000000-0000-0000-0000-000000000077');
select tests.eq('badge 77: ph_my_access', public.ph_my_access(),
  '{"badge_known": true, "can_upload": false, "can_view": true, "can_plan": false, "is_admin": false}'::jsonb);
select tests.ok('badge 77: ph_explorer shows the uploaded project', (select public.ph_explorer('{}') -> 'projects' -> 0 ->> 'name' = 'Alpha'));
select tests.ok('badge 77: ph_explorer shows the Weave project code of a linked project', (select public.ph_explorer('{}') -> 'projects' -> 0 ->> 'code' = '2250101'));
select tests.throws('badge 77: ph_upload', $$select public.ph_upload(tests.mini_payload())$$, '42501');
select tests.throws('badge 77: ph_set_current', $$select public.ph_set_current(1)$$, '42501');
select tests.throws('badge 77: ph_upload_page', $$select public.ph_upload_page()$$, '42501');
select tests.throws('badge 77: ph_link_project', $$select public.ph_link_project('Alpha', null)$$, '42501');
select tests.logout();

-- ── A Weave admin without a listed badge: manages the list, does not get the Explorer by default ──
select tests.login('00000000-0000-0000-0000-0000000000ad');
select tests.eq('admin: ph_my_access', public.ph_my_access(),
  '{"badge_known": false, "can_upload": false, "can_view": false, "can_plan": false, "is_admin": true}'::jsonb);
select tests.throws('admin without badge: ph_explorer', $$select public.ph_explorer('{}')$$, '42501');
select tests.throws('admin without badge: ph_upload', $$select public.ph_upload(tests.mini_payload())$$, '42501');
select tests.ok('admin: ph_access_list shows badge 2 and the profile behind it',
  (select exists (select 1 from jsonb_array_elements(public.ph_access_list()) a where a ->> 'badge_number' = '2' and a ->> 'can_upload' = 'true' and a -> 'people' ? 'Uploader Dua')));
select tests.runs('admin: ph_access_set adds badge 99 as viewer', $$select public.ph_access_set('99', false, true, 'test')$$);
select tests.throws('admin: ph_access_set refuses an empty badge', $$select public.ph_access_set('  ', false, true, '')$$, '22023');
select tests.logout();
select tests.login('00000000-0000-0000-0000-000000000099');
select tests.runs('badge 99 after the admin added it: ph_explorer', $$select public.ph_explorer('{}')$$);
select tests.logout();
select tests.login('00000000-0000-0000-0000-0000000000ad');
select tests.runs('admin: ph_access_remove', $$select public.ph_access_remove('99')$$);
select tests.logout();
select tests.login('00000000-0000-0000-0000-000000000099');
select tests.throws('badge 99 after removal: ph_explorer', $$select public.ph_explorer('{}')$$, '42501');
select tests.logout();

-- ── What the TV gets: PIC first names and project data, never notes, remarks, emails or badges ──
select tests.anon();
create temp table tv as select public.ph_dashboard_tv()::text as t;
select tests.logout();
select tests.ok('TV: shows the uploaded project and PIC names', (select t like '%"Alpha"%' and t like '%"Ana"%' and t like '%"Budi"%' from tv), (select left(t, 400) from tv));
select tests.ok('TV: no log note (Catatan)', (select t not like '%isi catatan rahasia%' from tv));
select tests.ok('TV: no management note', (select t not like '%catatan manajemen rahasia%' from tv));
select tests.ok('TV: no remark', (select t not like '%remark rahasia%' from tv));
select tests.ok('TV: no email', (select t not like '%@test.local%' from tv));
select tests.ok('TV: no badge number field', (select t not like '%badge%' from tv));
select tests.ok('TV: no uploader name', (select t not like '%Uploader Dua%' from tv));

-- ── Snapshots: exactly one current, the last 10 kept, rollback ──
select tests.login('00000000-0000-0000-0000-000000000002');
select public.ph_upload(tests.mini_payload()) from generate_series(1, 11);
select tests.logout();
select tests.eq('only the last 10 uploads are kept', (select count(*) from public.ph_uploads), 10::bigint);
select tests.eq('exactly one upload is current', (select count(*) from public.ph_uploads where is_current), 1::bigint);
select tests.ok('the newest upload is current', (select is_current from public.ph_uploads order by id desc limit 1));
select tests.ok('a dropped upload took its rows with it', (select count(*) = 0 from public.ph_log l where not exists (select 1 from public.ph_uploads u where u.id = l.upload_id)));
create temp table oldest as select min(id) as id from public.ph_uploads;   -- looked up as superuser: users cannot read ph_uploads
grant select on oldest to authenticated;
select tests.login('00000000-0000-0000-0000-000000000002');
select public.ph_set_current((select id from oldest));
select tests.logout();
select tests.ok('rollback: the oldest kept upload is now current', (select is_current from public.ph_uploads order by id limit 1));
select tests.eq('rollback: still exactly one current', (select count(*) from public.ph_uploads where is_current), 1::bigint);
