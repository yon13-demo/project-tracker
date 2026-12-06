-- Migration v14: what changed, on the TV (PROJECT_HOURS_DASHBOARD.md §6, slide 5 "Pembaruan").
-- Run once in the Weave Supabase project's SQL Editor, AFTER v13. Safe to run again.
--
-- ph_dashboard_tv() gains one key, "updates":
--   source        'weave' | 'upload' (ph_config.log_source)
--   weave         only when the source is Weave: when the last Automation entry on a linked project was saved, hours
--                 logged today and in the last 7 days per project (with today's PICs), and the 8 latest log rows
--   plan_changes  the last 12 plan saves, undos and baselines of the last 14 days: when, who (first name), project,
--                 and per work type the dates before → after
-- Nothing else in the answer changes. Like the rest of ph_dashboard_tv it holds project / work type / first names only.

create or replace function private.ph_tv_updates(p_upload bigint) returns jsonb
language plpgsql stable set search_path = '' set jit = off as $$
declare
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_source text := private.ph_log_source();
  v_weave jsonb;
  v_plan jsonb;
begin
  if p_upload is null then
    return jsonb_build_object('source', v_source, 'weave', null, 'plan_changes', '[]'::jsonb);
  end if;

  if v_source = 'weave' then
    with lg as materialized (select * from private.ph_calc_log(p_upload)),
    sheet as (select p.slot, p.name, private.ph_key(p.name) as k from public.ph_projects p
              where p.upload_id = p_upload and private.ph_key(p.name) is not null),
    linked as (select distinct lk.project_id from sheet s cross join lateral private.ph_link(s.name) lk where lk.project_id is not null)
    select jsonb_build_object(
      'last_entry_at', (select max(w.updated_at) from public.work_logs w
                        join public.profiles pr on pr.id = w.user_id and lower(btrim(coalesce(pr.division, ''))) = 'automation'
                        where w.project_id in (select project_id from linked) and not w.is_leave),
      'hours_today', (select coalesce(sum(lg.hours_eff), 0) from lg where lg.work_date = v_today),
      'hours_7d', (select coalesce(sum(lg.hours_eff), 0) from lg where lg.work_date between v_today - 6 and v_today),
      'projects', (select coalesce(jsonb_agg(x order by (x ->> 'today')::numeric desc, (x ->> 'week')::numeric desc), '[]'::jsonb) from (
          select jsonb_build_object('slot', s.slot, 'name', s.name,
            'today', coalesce(sum(lg.hours_eff) filter (where lg.work_date = v_today), 0),
            'week', coalesce(sum(lg.hours_eff), 0),
            'days', (select jsonb_agg(coalesce((select sum(l2.hours_eff) from lg l2 where l2.project_key = s.k and l2.work_date = v_today - g), 0) order by g desc)
                     from generate_series(0, 6) g),
            'pics_today', coalesce(jsonb_agg(distinct lg.pic_name) filter (where lg.work_date = v_today and lg.pic_name is not null), '[]'::jsonb)) as x
          from sheet s join lg on lg.project_key = s.k and lg.work_date between v_today - 6 and v_today
          group by s.slot, s.name, s.k
          having sum(lg.hours_eff) > 0 or bool_or(lg.progress is not null)) y),
      'latest', (select coalesce(jsonb_agg(jsonb_build_object('date', z.work_date, 'project', z.project_name, 'work_type', z.type_name,
                   'pic', z.pic_name, 'hours', z.hours_eff, 'progress', z.progress, 'done', z.done) order by z.work_date desc, z.row_no desc), '[]'::jsonb)
                 from (select * from lg where lg.work_date <= v_today and lg.project_name is not null
                       order by lg.work_date desc, lg.row_no desc limit 8) z)
    ) into v_weave;
  end if;

  with sheet as (
    select distinct on (lk.project_id) lk.project_id, p.slot, p.name
    from public.ph_projects p cross join lateral private.ph_link(p.name) lk
    where p.upload_id = p_upload and private.ph_key(p.name) is not null and lk.project_id is not null
    order by lk.project_id, p.slot
  ),
  batches as (
    select c.batch_id, c.project_id, min(c.at) as at, (array_agg(c.by order by c.id))[1] as by_id,
      case when bool_or(c.reason = 'undo') then 'undo' else 'edit' end as kind,
      coalesce(jsonb_agg(distinct c.field) filter (where c.field <> 'noop'), '[]'::jsonb) as fields
    from public.ph_plan_changes c
    where c.reason in ('edit', 'undo') and c.at >= now() - interval '14 days' and c.project_id in (select project_id from sheet)
    group by c.batch_id, c.project_id
  ),
  events as (
    select b.at, b.by_id, b.project_id, b.kind, b.fields,
      (select coalesce(jsonb_agg(jsonb_build_object('slot', pt.type_slot, 'name', wt.name,
          'old_start', c.old ->> 'start', 'old_finish', c.old ->> 'finish', 'new_start', c.new ->> 'start', 'new_finish', c.new ->> 'finish')
          order by pt.type_slot), '[]'::jsonb)
       from public.ph_plan_changes c join public.ph_plan_tasks pt on pt.task_id = c.task_id
       left join public.ph_work_types wt on wt.upload_id = p_upload and wt.slot = pt.type_slot
       where c.batch_id = b.batch_id and c.field = 'dates') as types,
      (select count(distinct c.task_id) from public.ph_plan_changes c where c.batch_id = b.batch_id and c.task_id is not null) as n_types
    from batches b
    union all
    select bl.taken_at, bl.taken_by, bl.project_id, 'baseline', '[]'::jsonb, '[]'::jsonb, jsonb_array_length(bl.tasks)
    from public.ph_plan_baselines bl
    where bl.upload_id is null and bl.taken_at >= now() - interval '14 days' and bl.project_id in (select project_id from sheet)
  )
  select coalesce(jsonb_agg(jsonb_build_object('at', e.at, 'kind', e.kind, 'project_slot', s.slot, 'project', s.name,
      'by', (select split_part(btrim(pr.full_name), ' ', 1) from public.profiles pr where pr.id = e.by_id),
      'fields', e.fields, 'n_types', e.n_types, 'types', e.types) order by e.at desc), '[]'::jsonb)
  into v_plan
  from (select * from events order by at desc limit 12) e join sheet s on s.project_id = e.project_id;

  return jsonb_build_object('source', v_source, 'weave', v_weave, 'plan_changes', v_plan);
end $$;

revoke all on all functions in schema private from public, anon, authenticated;

create or replace function public.ph_dashboard_tv() returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.ph_build(private.ph_current(), private.ph_ref_date(private.ph_current()), 'tv')
    || jsonb_build_object('updates', private.ph_tv_updates(private.ph_current()));
$$;

revoke all on function public.ph_dashboard_tv() from public, anon, authenticated;
grant execute on function public.ph_dashboard_tv() to anon, authenticated, service_role;

notify pgrst, 'reload schema';
