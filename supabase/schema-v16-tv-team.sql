-- Migration v16: the team on the TV (PROJECT_HOURS_DASHBOARD.md §6, slide 6 "Tim"; slide 3's estimate).
-- Run once in the Weave Supabase project's SQL Editor, AFTER v15. Safe to run again.
--
-- ph_dashboard_tv() gains "team": every Automation person by their Log Harian name (first name, + last initial when two
-- share it), with the work types planned on them in Rencana (ph_plan_people, v15) as {project_slot, type_slot}.
-- Names only, like the rest of the TV answer.

create or replace function private.ph_tv_team(p_upload bigint) returns jsonb
language sql stable set search_path = '' as $$
  with people as (
    select pr.id, x.w[1] as first, x.w[cardinality(x.w)] as last, cardinality(x.w) as n
    from public.profiles pr cross join lateral (select regexp_split_to_array(btrim(pr.full_name), '\s+') as w) x
    where lower(btrim(coalesce(pr.division, ''))) = 'automation' and btrim(pr.full_name) <> ''
  ),
  named as (
    select p.id, case when count(*) over (partition by lower(p.first)) > 1 and p.n > 1
                      then p.first || ' ' || upper(left(p.last, 1)) || '.' else p.first end as name
    from people p
  ),
  sheet as (
    select distinct on (lk.project_id) lk.project_id, p.slot
    from public.ph_projects p cross join lateral private.ph_link(p.name) lk
    where p.upload_id = p_upload and private.ph_key(p.name) is not null and lk.project_id is not null
    order by lk.project_id, p.slot
  )
  select coalesce(jsonb_agg(jsonb_build_object('name', n.name,
      'assigned', (select coalesce(jsonb_agg(jsonb_build_object('project_slot', s.slot, 'type_slot', t.type_slot,
                     'shared', (select count(*) from public.ph_plan_people x where x.task_id = t.task_id))
                   order by s.slot, t.type_slot), '[]'::jsonb)
                   from public.ph_plan_people pe join public.ph_plan_tasks t on t.task_id = pe.task_id
                   join sheet s on s.project_id = t.project_id
                   where pe.profile_id = n.id)) order by n.name), '[]'::jsonb)
  from named n
  where p_upload is not null;
$$;

revoke all on all functions in schema private from public, anon, authenticated;

create or replace function public.ph_dashboard_tv() returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.ph_build(private.ph_current(), private.ph_ref_date(private.ph_current()), 'tv')
    || jsonb_build_object('updates', private.ph_tv_updates(private.ph_current()),
                          'team', coalesce(private.ph_tv_team(private.ph_current()), '[]'::jsonb));
$$;

revoke all on function public.ph_dashboard_tv() from public, anon, authenticated;
grant execute on function public.ph_dashboard_tv() to anon, authenticated, service_role;

notify pgrst, 'reload schema';
