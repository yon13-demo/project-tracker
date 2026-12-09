-- Migration v29: the demo project's row says "not started" the way real rows do (9 Dec 2026).
-- Run once in the Weave Supabase project's SQL Editor, AFTER v28. Safe to run again.
--
-- v25's demo row sent null for status_start / status_finish / quota_alert / prog_vs_hours, where every real row has text
-- ("Belum jatuh tempo", "Aman", "Belum mulai"). The live /proyek Laporan tab calls .startsWith on them and stopped opening
-- (weave.web.id, main branch). Same function, the same words as a real work type that has not started.

create or replace function private.ph_with_demos(j jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare d record; src jsonb; types jsonb; e jsonb; pt record; n int := 0; out jsonb := coalesce(j -> 'projects', '[]'::jsonb);
begin
  if j is null or j -> 'projects' is null then return j; end if;
  for d in select dp.*, p.project_code, p.name as project_name from public.ph_demo_projects dp join public.projects p on p.id = dp.project_id
           where exists (select 1 from public.ph_plan_projects pp where pp.project_id = dp.project_id) order by dp.label loop
    select x into src from jsonb_array_elements(j -> 'projects') x where lower(x ->> 'name') = lower(d.mirror_sheet) limit 1;
    if src is null then continue; end if;
    n := n + 1;
    types := '[]'::jsonb;
    for e in select x from jsonb_array_elements(coalesce(src -> 'types', '[]'::jsonb)) x order by (x ->> 'slot')::int loop
      select * into pt from public.ph_plan_tasks t where t.project_id = d.project_id and t.type_slot = (e ->> 'slot')::int;
      types := types || jsonb_build_array(e || jsonb_build_object(
        'plan_start', pt.start_date, 'plan_finish', pt.finish_date, 'allocated', coalesce(pt.allocated_hours, 0),
        'actual', 0, 'remaining', coalesce(pt.allocated_hours, 0), 'pct_used', 0, 'progress', 0, 'earned', 0, 'idx', null,
        'eac', null, 'projection', null, 'prog_vs_hours', 'Belum mulai', 'pic_last', null, 'n_pics', 0, 'man_days', 0,
        'first_log', null, 'last_log', null, 'actual_start', null, 'actual_finish', null, 'status', 'Belum Mulai',
        'status_start', 'Belum jatuh tempo', 'status_finish', 'Belum jatuh tempo', 'quota_alert', 'Aman', 'remark', 'Proyek demo'));
    end loop;
    out := out || jsonb_build_array(src || jsonb_build_object(
      'slot', 900 + n, 'name', d.label, 'code', d.project_code, 'client', 'Uji coba', 'demo', true,
      'project_id', d.project_id, 'project_name', d.project_name,
      'health', 'Belum mulai', 'alarms', 0, 'n_kritis_alarms', 0, 'n_waspada_alarms', 0, 'alarm_list', '[]'::jsonb, 'alarm_text', '',
      'allocated', (select coalesce(sum(t.allocated_hours), 0) from public.ph_plan_tasks t where t.project_id = d.project_id),
      'actual', 0, 'pct_used', 0, 'progress', 0, 'earned', 0, 'idx', null, 'eac', null, 'projection', null,
      'n_done', 0, 'n_over', 0, 'n_kritis', 0, 'late', 0, 'bentrok', 0, 'prog_vs_hours', 'Belum mulai',
      'plan_start', (select min(t.start_date) from public.ph_plan_tasks t where t.project_id = d.project_id),
      'plan_finish', (select max(t.finish_date) from public.ph_plan_tasks t where t.project_id = d.project_id),
      'pics', '[]'::jsonb, 'remarks', 'Proyek demo: salinan plan ' || d.mirror_sheet || ' untuk mencoba Rencana. Tidak tampil di TV.',
      'mgmt_note', null, 'types', types));
  end loop;
  return jsonb_set(j, '{projects}', out);
end $$;

revoke all on function private.ph_with_demos(jsonb) from public, anon, authenticated;

notify pgrst, 'reload schema';
