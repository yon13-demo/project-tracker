-- Migration v19: Project Hours step H2 — one project's page, /proyek/[kode] (REWORK-PLAN.md phase H, briefs/H2.md).
-- Run once in the Weave Supabase project's SQL Editor, AFTER v11–v17. Safe to run again.
-- v18 is skipped on purpose: a "v18 merge" draft (7 Dec 2026) was withdrawn and must never be run.
--
-- What it does:
--   1. private.ph_task_hours(project) — the hours of one project per task, person and day, split the way
--      private.ph_weave_log splits them (typed task hours kept, the rest of the line shared equally by the tasks
--      without hours; a line with no task is not task hours). Every discipline and every person, not only Automation.
--   2. public.ph_project(code) — everything the project page shows, for ONE Weave project, read from Weave's own
--      tables (projects, project_tasks, the ph_plan_* plan, work_logs, task_progress_updates), not from the uploaded
--      workbook: it works for every project, planned or not. One call per page, so the page loads one project only.
--      Who: Project Hours viewers (badge with can_view, can_upload or can_plan) and Weave admins.

-- ─── 1. Hours per task ──────────────────────────────────────────────────────────
create or replace function private.ph_task_hours(p_project uuid)
returns table (task_id uuid, user_id uuid, log_date date, hours numeric)
language sql stable rows 200 set search_path = '' set jit = off as $$
  with lines as (
    select w.user_id, w.log_date, coalesce(w.hours, 0)::numeric as hours, coalesce(w.tasks, '[]'::jsonb) as tasks
    from public.work_logs w
    where w.project_id = p_project and not w.is_leave and coalesce(w.category, 'project') = 'project'
  ),
  items as (
    select l.user_id, l.log_date, l.hours, (x.e ->> 'task_id')::uuid as task_id,
      nullif(x.e ->> 'hours', '')::numeric as th, x.ord
    from lines l cross join lateral jsonb_array_elements(l.tasks) with ordinality as x(e, ord)
  ),
  shares as (
    select i.*,
      greatest(0, i.hours - coalesce(sum(i.th) over w, 0)) as rest,
      count(*) filter (where i.th is null) over w as n_open,
      case when i.th is null then count(*) filter (where i.th is null) over (w order by i.ord rows between unbounded preceding and current row) end as k_open
    from items i
    window w as (partition by i.user_id, i.log_date)
  )
  select s.task_id, s.user_id, s.log_date,
    case when s.th is not null then round(s.th, 2)
         when s.k_open < s.n_open then round(s.rest / s.n_open, 2)
         else round(s.rest, 2) - round(s.rest / s.n_open, 2) * (s.n_open - 1) end
  from shares s
  where s.task_id is not null;
$$;
revoke execute on function private.ph_task_hours(uuid) from public, anon, authenticated;

-- ─── 2. The project page ────────────────────────────────────────────────────────
create or replace function public.ph_project(p_code text) returns jsonb
language plpgsql stable security definer set search_path = '' set jit = off as $$
declare
  v_pid uuid;
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_week date;
  v_out jsonb;
begin
  if not (private.ph_can('view') or coalesce(public.is_admin(), false)) then
    raise exception 'Project Hours belum dibuka untuk akun Anda.' using errcode = '42501';
  end if;
  select p.id into v_pid from public.projects p where p.project_code = btrim(coalesce(p_code, ''));
  if v_pid is null then
    raise exception 'Proyek % tidak ada di Weave.', coalesce(p_code, '') using errcode = 'P0002';
  end if;
  v_week := v_today - ((extract(isodow from v_today)::int - 1));   -- this week's Monday

  with
  hrs as materialized (select * from private.ph_task_hours(v_pid)),
  base as materialized (
    select b.taken_at, b.tasks from public.ph_plan_baselines b where b.project_id = v_pid and b.is_current
  ),
  task_rows as (
    -- progress: the latest approved step (approval and an admin's direct set both write one, v7), as Project Hours
    -- reads it; the task's own value when it has no step yet
    select t.id, t.parent_id, t.discipline, t.wbs, t.name, t.sort_order,
      coalesce((select u.to_progress from public.task_progress_updates u
                where u.task_id = t.id and u.status = 'approved' and u.log_date <= v_today
                order by u.log_date desc, u.to_progress desc limit 1), t.progress) as progress,
      pt.type_slot, pt.mode, pt.constraint_type, pt.constraint_date,
      coalesce(pt.start_date, t.planned_start) as plan_start,
      coalesce(pt.finish_date, t.planned_end) as plan_finish,
      coalesce(pt.allocated_hours, t.budget_hours) as allocated,
      (select (be ->> 'start')::date from base, jsonb_array_elements(base.tasks) be where (be ->> 'task_id')::uuid = t.id limit 1) as base_start,
      (select (be ->> 'finish')::date from base, jsonb_array_elements(base.tasks) be where (be ->> 'task_id')::uuid = t.id limit 1) as base_finish,
      (select (be ->> 'hours')::numeric from base, jsonb_array_elements(base.tasks) be where (be ->> 'task_id')::uuid = t.id limit 1) as base_hours,
      (select coalesce(sum(h.hours), 0) from hrs h where h.task_id = t.id) as hours,
      (select min(h.log_date) from hrs h where h.task_id = t.id and h.hours > 0) as first_log,
      (select max(h.log_date) from hrs h where h.task_id = t.id and h.hours > 0) as last_log,
      (select max(u.to_progress) from public.task_progress_updates u where u.task_id = t.id and u.status = 'pending') as pending,
      (select coalesce(jsonb_agg(pr.full_name order by pr.full_name), '[]'::jsonb)
         from public.ph_plan_people pp join public.profiles pr on pr.id = pp.profile_id where pp.task_id = t.id) as pics,
      (select pr.full_name from hrs h join public.profiles pr on pr.id = h.user_id
         where h.task_id = t.id and h.hours > 0 order by h.log_date desc, pr.full_name limit 1) as last_pic,
      (select coalesce(jsonb_agg(s.kind order by s.kind), '[]'::jsonb)
         from public.ph_plan_signals s where s.task_id = t.id and s.cleared_at is null) as signals
    from public.project_tasks t
    left join public.ph_plan_tasks pt on pt.task_id = t.id
    where t.project_id = v_pid and t.archived_at is null
  )
  select jsonb_build_object(
    'today', v_today,
    'project', (select jsonb_build_object('id', p.id, 'code', p.project_code, 'name', p.name, 'client', p.company,
                  'description', p.description, 'active', p.is_active) from public.projects p where p.id = v_pid),
    'plan', (select jsonb_build_object('version', pp.version, 'seeded_at', pp.seeded_at, 'updated_at', pp.updated_at,
                  'proposal_upload', pp.proposal_upload, 'baseline_at', (select taken_at from base))
             from public.ph_plan_projects pp where pp.project_id = v_pid),
    'tasks', coalesce((select jsonb_agg(jsonb_build_object(
                  'id', r.id, 'parent_id', r.parent_id, 'discipline', r.discipline, 'wbs', r.wbs, 'name', r.name,
                  'sort_order', r.sort_order, 'progress', r.progress, 'type_slot', r.type_slot, 'mode', r.mode,
                  'constraint', r.constraint_type, 'constraint_date', r.constraint_date,
                  'plan_start', r.plan_start, 'plan_finish', r.plan_finish, 'allocated', r.allocated,
                  'base_start', r.base_start, 'base_finish', r.base_finish, 'base_hours', r.base_hours,
                  'hours', r.hours, 'first_log', r.first_log, 'last_log', r.last_log, 'pending', r.pending,
                  'pics', r.pics, 'last_pic', r.last_pic, 'signals', r.signals)
                order by r.discipline, coalesce(r.type_slot, 99), r.sort_order, r.name) from task_rows r), '[]'::jsonb),
    'links', coalesce((select jsonb_agg(jsonb_build_object('from', l.from_task, 'to', l.to_task, 'type', l.link_type, 'lag', l.lag_days)
                order by l.id) from public.ph_plan_links l where l.project_id = v_pid and l.active), '[]'::jsonb),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object('name', q.name, 'hours', q.hours, 'last_log', q.last_log, 'weeks', q.weeks)
             order by q.hours desc, q.name)
      from (
        select pr.full_name as name, sum(h.hours) as hours, max(h.log_date) as last_log,
          (select coalesce(jsonb_agg(jsonb_build_object('week', g.wk, 'hours', g.wh) order by g.wk), '[]'::jsonb)
             from (select (h2.log_date - (extract(isodow from h2.log_date)::int - 1)) as wk, sum(h2.hours) as wh
                   from hrs h2 where h2.user_id = h.user_id and h2.log_date >= v_week - 49
                   group by 1) g) as weeks
        from hrs h join public.profiles pr on pr.id = h.user_id
        group by h.user_id, pr.full_name
        having sum(h.hours) > 0
      ) q), '[]'::jsonb),
    'untasked_hours', (select coalesce(sum(coalesce(w.hours, 0)), 0) - coalesce((select sum(h.hours) from hrs h), 0)
                       from public.work_logs w
                       where w.project_id = v_pid and not w.is_leave and coalesce(w.category, 'project') = 'project'),
    'changes', coalesce((
      select jsonb_agg(jsonb_build_object('at', c.at, 'by', pr.full_name, 'task_id', c.task_id, 'field', c.field,
               'old', c.old, 'new', c.new, 'reason', c.reason) order by c.id desc)
      from (select * from public.ph_plan_changes c where c.project_id = v_pid and c.at >= now() - interval '14 days'
            order by c.id desc limit 40) c
      left join public.profiles pr on pr.id = c.by), '[]'::jsonb)
  ) into v_out;
  return v_out;
end $$;
revoke execute on function public.ph_project(text) from public, anon;
grant execute on function public.ph_project(text) to authenticated;
