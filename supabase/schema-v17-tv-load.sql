-- Migration v17: real workload on the TV (PROJECT_HOURS_DASHBOARD.md §6, slide 3 "Beban PIC").
-- Run once in the Weave Supabase project's SQL Editor, AFTER v16. Safe to run again.
--
-- ph_dashboard_tv() gains "load": every Automation person in Weave by their Log Harian name (same names as "team"), with
-- ALL their Weave hours (every project, quotation, training, other — not only the projects in the upload), per week for
-- the same 8 weeks as "weeks", days over hours_per_day (bentrok), leave days, and this month's totals.
-- Names and numbers only, like the rest of the TV answer.

create or replace function private.ph_tv_load(p_upload bigint, p_ref date) returns jsonb
language sql stable set search_path = '' set jit = off as $$
  with s as (select coalesce((select hours_per_day from public.ph_settings where upload_id = p_upload), 8) as hpd),
  people as (
    select pr.id, x.w[1] as first, x.w[cardinality(x.w)] as last, cardinality(x.w) as n
    from public.profiles pr cross join lateral (select regexp_split_to_array(btrim(pr.full_name), '\s+') as w) x
    where lower(btrim(coalesce(pr.division, ''))) = 'automation' and btrim(pr.full_name) <> ''
  ),
  named as (
    select p.id, case when count(*) over (partition by lower(p.first)) > 1 and p.n > 1
                      then p.first || ' ' || upper(left(p.last, 1)) || '.' else p.first end as name
    from people p
  ),
  wk as (select (p_ref - (extract(isodow from p_ref)::int - 1) - 7 * g)::date as w from generate_series(7, 0, -1) g),
  days as (
    select w.user_id, w.log_date,
      sum(coalesce(w.hours, 0)) filter (where not w.is_leave) as h,
      bool_or(w.is_leave) as leave
    from public.work_logs w
    where w.user_id in (select id from named)
      and w.log_date >= (select min(wk.w) from wk) and w.log_date <= p_ref + 40
    group by w.user_id, w.log_date
  )
  select coalesce(jsonb_agg(jsonb_build_object('name', n.name,
      'weeks', (select jsonb_agg(jsonb_build_object('start', wk.w,
                  'hours', coalesce((select sum(d.h) from days d where d.user_id = n.id and d.log_date >= wk.w and d.log_date < wk.w + 7), 0),
                  'bentrok_days', (select count(*) from days d, s where d.user_id = n.id and d.log_date >= wk.w and d.log_date < wk.w + 7 and d.h > s.hpd),
                  'leave_days', (select count(*) from days d where d.user_id = n.id and d.log_date >= wk.w and d.log_date < wk.w + 7 and d.leave))
                order by wk.w) from wk),
      'hours_month', coalesce((select sum(d.h) from days d where d.user_id = n.id and date_trunc('month', d.log_date) = date_trunc('month', p_ref)), 0),
      'bentrok_days_month', (select count(*) from days d, s where d.user_id = n.id and date_trunc('month', d.log_date) = date_trunc('month', p_ref) and d.h > s.hpd))
    order by n.name), '[]'::jsonb)
  from named n
  where p_upload is not null;
$$;

revoke all on all functions in schema private from public, anon, authenticated;

create or replace function public.ph_dashboard_tv() returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.ph_build(private.ph_current(), private.ph_ref_date(private.ph_current()), 'tv')
    || jsonb_build_object('updates', private.ph_tv_updates(private.ph_current()),
                          'team', coalesce(private.ph_tv_team(private.ph_current()), '[]'::jsonb),
                          'load', coalesce(private.ph_tv_load(private.ph_current(), private.ph_ref_date(private.ph_current())), '[]'::jsonb));
$$;

revoke all on function public.ph_dashboard_tv() from public, anon, authenticated;
grant execute on function public.ph_dashboard_tv() to anon, authenticated, service_role;

notify pgrst, 'reload schema';
