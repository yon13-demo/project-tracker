-- Migration v13: Project Hours phase 6c + 6f — hours from Weave, and saving the plan (PROJECT_HOURS_DASHBOARD.md §13.14).
-- Run once in the Weave Supabase project's SQL Editor, AFTER v11 and v12. Safe to run again.
--
-- What it does:
--   1. ph_config.log_source — where the "actual" side of every Project Hours number comes from:
--        'weave'  (default) Weave's own worklog: work_logs split per Automation task as lib/logHarian.ts splits it,
--                 progress / Selesai from approved task_progress_updates. Live: a saved entry shows at once.
--        'upload' the Log Harian sheet of the uploaded workbook (v11 behaviour).
--      Uploaders switch it on /proyek/upload (ph_log_source_set). The upload's check table always compares the workbook
--      with the workbook (its own log, its own Setup hours), whatever the switch says.
--   2. Once a project has a Weave plan, its plan dates and allocated hours feed every number (§13.1), not the upload's.
--   3. ph_plan_apply — a planner saves an edit of the Gantt (dates, constraints, links, hours) as one batch, refused when
--      someone saved in between (version). ph_plan_undo — reverses the last saved edit. ph_plan_baseline_take — the plan
--      as it is now becomes the current baseline. ph_calendar — public holidays for the Gantt's calendar.

-- ─── 1. Where the hours come from ───────────────────────────────────────────────
create table if not exists public.ph_config (
  id boolean primary key default true check (id),
  log_source text not null default 'weave' check (log_source in ('weave', 'upload')),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null
);
insert into public.ph_config (id) values (true) on conflict (id) do nothing;
alter table public.ph_config enable row level security;
revoke all on public.ph_config from public, anon, authenticated;

-- ph.workbook_only = 'on' (set by ph_check for its own call): the workbook's log and Setup, nothing from Weave.
create or replace function private.ph_workbook_only() returns boolean language sql stable set search_path = '' as $$
  select coalesce(current_setting('ph.workbook_only', true), '') = 'on';
$$;
create or replace function private.ph_log_source() returns text language sql stable set search_path = '' as $$
  select case when private.ph_workbook_only() then 'upload'
              else coalesce((select c.log_source from public.ph_config c where c.id), 'weave') end;
$$;

-- Weave's worklog as Log Harian rows for the projects of upload p_upload that are linked to a Weave project.
-- Same rules as the admin "Log Harian" export (lib/logHarian.ts): Automation division only, project lines only,
-- one row per date + project + task + person; typed task hours kept, the rest of the line shared equally by the
-- tasks without hours; PIC = first name (+ last initial when two Automation people share it); progress / Selesai?
-- from steps the PM approved, on their day (an approved step whose line changed later still counts, with 0 hours).
-- Hours without an Automation task (no task, other discipline, leftover) are not work-type hours and are left out.
create or replace function private.ph_weave_log(p_upload bigint)
returns table (row_no int, work_date date, project text, work_type text, pic text, hours_entered numeric,
  progress numeric, done boolean, note text)
language sql stable rows 500 set search_path = '' set jit = off as $$
  with proj as materialized (
    select distinct on (lk.project_id) lk.project_id, p.name
    from public.ph_projects p cross join lateral private.ph_link(p.name) lk
    where p.upload_id = p_upload and private.ph_key(p.name) is not null
    order by lk.project_id, p.slot
  ),
  people as (
    select pr.id, x.w[1] as first, x.w[cardinality(x.w)] as last, cardinality(x.w) as n
    from public.profiles pr cross join lateral (select regexp_split_to_array(btrim(pr.full_name), '\s+') as w) x
    where lower(btrim(coalesce(pr.division, ''))) = 'automation' and btrim(pr.full_name) <> ''
  ),
  pic as materialized (
    select p.id, case when count(*) over (partition by lower(p.first)) > 1 and p.n > 1
                      then p.first || ' ' || upper(left(p.last, 1)) || '.' else p.first end as name
    from people p
  ),
  -- An Automation task → the upload's work type name (a sub-task counts for its top-level task): the plan's type slot,
  -- else the work type with the task's name, else the task's position 1–8 (v10 seeds the 8 in the workbook's order).
  typ as materialized (
    select t.id, t.project_id, wt.name
    from public.project_tasks t
    left join public.project_tasks par on par.id = t.parent_id
    cross join lateral (select coalesce(par.id, t.id) as root_id, coalesce(par.name, t.name) as root_name,
                               coalesce(par.sort_order, t.sort_order) as root_order) r
    left join public.ph_plan_tasks pt on pt.task_id = r.root_id
    join public.ph_work_types wt on wt.upload_id = p_upload and wt.slot = coalesce(pt.type_slot,
      (select w2.slot from public.ph_work_types w2 where w2.upload_id = p_upload and private.ph_key(w2.name) = private.ph_key(r.root_name) order by w2.slot limit 1),
      case when r.root_order between 1 and 8 then r.root_order end)
    where t.discipline = 'electrical_automation' and t.project_id in (select project_id from proj)
  ),
  lines as (
    select w.user_id, w.log_date, w.project_id, coalesce(w.hours, 0)::numeric as hours,
      nullif(btrim(coalesce(w.description, '')), '') as note, coalesce(w.tasks, '[]'::jsonb) as tasks
    from public.work_logs w
    where not w.is_leave and coalesce(w.category, 'project') = 'project'
      and w.project_id in (select project_id from proj) and w.user_id in (select id from pic)
  ),
  items as (
    select l.user_id, l.log_date, l.project_id, l.hours, l.note, (x.e ->> 'task_id')::uuid as task_id,
      nullif(x.e ->> 'hours', '')::numeric as th, x.ord
    from lines l cross join lateral jsonb_array_elements(l.tasks) with ordinality as x(e, ord)
  ),
  shares as (
    select i.*,
      greatest(0, i.hours - coalesce(sum(i.th) over w, 0)) as rest,
      count(*) filter (where i.th is null) over w as n_open,
      case when i.th is null then count(*) filter (where i.th is null) over (w order by i.ord rows between unbounded preceding and current row) end as k_open
    from items i
    window w as (partition by i.user_id, i.log_date, i.project_id)
  ),
  split as (
    select s.user_id, s.log_date, s.project_id, s.task_id, s.note,
      case when s.th is not null then round(s.th, 2)
           when s.k_open < s.n_open then round(s.rest / s.n_open, 2)
           else round(s.rest, 2) - round(s.rest / s.n_open, 2) * (s.n_open - 1) end as h
    from shares s
  ),
  steps as (
    select u.user_id, u.log_date, u.task_id, max(u.to_progress) as prog
    from public.task_progress_updates u
    where u.status = 'approved' and u.task_id in (select id from typ)
    group by u.user_id, u.log_date, u.task_id
  ),
  rows_ as (
    select s.log_date as d, s.project_id, t.name as tname, s.user_id, s.h as hrs, st.prog, coalesce(s.note, '') as note
    from split s join typ t on t.id = s.task_id
    left join steps st on st.user_id = s.user_id and st.log_date = s.log_date and st.task_id = s.task_id
    union all
    select st.log_date, t.project_id, t.name, st.user_id, 0, st.prog, ''
    from steps st join typ t on t.id = st.task_id
    where st.user_id in (select id from pic)
      and not exists (select 1 from split s where s.user_id = st.user_id and s.log_date = st.log_date and s.task_id = st.task_id)
  )
  select (5 + row_number() over (order by r.d, pr.name, pc.name, r.tname))::int, r.d, pr.name, r.tname, pc.name, r.hrs,
    r.prog, coalesce(r.prog >= 1, false), nullif(r.note, '')
  from rows_ r join proj pr on pr.project_id = r.project_id join pic pc on pc.id = r.user_id;
$$;

-- The log the calculations read: the upload's Log Harian, or Weave's worklog (ph_config.log_source).
create or replace function private.ph_log_rows(p_upload bigint)
returns table (row_no int, work_date date, project text, work_type text, pic text, hours_entered numeric,
  progress numeric, done boolean, note text)
language sql stable rows 500 set search_path = '' set jit = off as $$
  select l.row_no, l.work_date, l.project, l.work_type, l.pic, l.hours_entered, l.progress, l.done, l.note
  from public.ph_log l where l.upload_id = p_upload and private.ph_log_source() = 'upload'
  union all
  select w.* from private.ph_weave_log(p_upload) w where private.ph_log_source() = 'weave';
$$;

-- v11's Log Harian I:O, reading private.ph_log_rows instead of ph_log (nothing else changed).
create or replace function private.ph_calc_log(p_upload bigint)
returns table (row_no int, work_date date, project text, work_type text, pic text, project_key text, type_key text, pic_key text,
  project_name text, type_name text, pic_name text, hours_entered numeric, progress numeric, done boolean, note text,
  hours_eff numeric, pic_day_total numeric, other_tasks int, flag text, first_of_day boolean, bentrok_day int, multi_day int)
language sql stable rows 500 set search_path = '' set jit = off as $$
  with s as (select hours_per_day as hpd from public.ph_settings where upload_id = p_upload),
  l as (
    select l.*, private.ph_key(l.project) as pk, private.ph_key(l.work_type) as tk, private.ph_key(l.pic) as ck
    from private.ph_log_rows(p_upload) l
  ),
  e as (
    select l.*, case when l.work_date is null or l.pk is null or l.tk is null then 0 else coalesce(l.hours_entered, (select hpd from s)) end as he
    from l
  ),
  w as (
    select e.*,
      case when e.work_date is not null and e.ck is not null then sum(e.he) over (partition by e.work_date, e.ck) end as total,
      case when e.work_date is not null and e.ck is not null then
        (count(*) over (partition by e.work_date, e.ck))::int
        - case when e.pk is null or e.tk is null then 0 else (count(*) over (partition by e.work_date, e.ck, e.pk, e.tk))::int end
      end as other,
      coalesce(e.work_date is not null and e.ck is not null
               and row_number() over (partition by e.work_date, e.ck order by e.row_no) = 1, false) as first
    from e
  )
  select w.row_no, w.work_date, w.project, w.work_type, w.pic, w.pk, w.tk, w.ck,
    coalesce((select p.name from public.ph_projects p where p.upload_id = p_upload and private.ph_key(p.name) = w.pk order by p.slot limit 1), btrim(w.project)),
    coalesce((select t.name from public.ph_work_types t where t.upload_id = p_upload and private.ph_key(t.name) = w.tk order by t.slot limit 1), btrim(w.work_type)),
    coalesce((select c.name from public.ph_pics c where c.upload_id = p_upload and private.ph_key(c.name) = w.ck order by c.slot limit 1), btrim(w.pic)),
    w.hours_entered, w.progress, w.done, w.note, w.he, w.total, w.other,
    case when w.work_date is null then null
         when w.ck is null then 'Tanpa PIC'
         when w.total > (select hpd from s) then 'BENTROK (overload)'
         when w.other > 0 then 'Multi-task'
         else 'OK' end,
    w.first,
    case when w.first and w.total > (select hpd from s) then 1 else 0 end,
    case when w.first and w.total <= (select hpd from s) and w.other > 0 then 1 else 0 end
  from w order by w.row_no;
$$;

-- ─── 2. The plan feeds the numbers ──────────────────────────────────────────────
-- Plan dates and allocated hours of the planned projects of upload p_upload, per (project slot, type slot).
create or replace function private.ph_plan_overlay(p_upload bigint)
returns table (project_slot int, type_slot int, start_date date, finish_date date, duration_days int, allocated_hours numeric)
language sql stable rows 160 set search_path = '' as $$
  select p.slot::int, pt.type_slot::int, pt.start_date, pt.finish_date, pt.duration_days, pt.allocated_hours
  from public.ph_projects p cross join lateral private.ph_link(p.name) lk
  join public.ph_plan_tasks pt on pt.project_id = lk.project_id
  where p.upload_id = p_upload and not private.ph_workbook_only();
$$;

-- v11's Project sheets C:AA with the plan's allocated hours and dates where a plan exists (else Setup / MPP, as before).
create or replace function private.ph_calc_types(p_upload bigint, p_ref date)
returns table (project_slot int, type_slot int, project text, work_type text, allocated numeric, pic_last text, n_pics int,
  first_log date, last_log date, man_days numeric, actual numeric, remaining numeric, pct_used numeric, status text,
  quota_alert text, remark text, plan_start date, plan_finish date, plan_status text, plan_days int, mpp_task text, mpp_pct numeric,
  actual_start date, actual_finish date, status_start text, status_finish text, progress numeric, earned numeric,
  idx numeric, eac numeric, projection numeric, prog_vs_hours text, progress_entered boolean)
language sql stable rows 160 set search_path = '' set jit = off as $$
  with s as (select * from public.ph_settings where upload_id = p_upload),
  pics as (select slot, name, private.ph_key(name) as k from public.ph_pics where upload_id = p_upload),
  lg as (select * from private.ph_calc_log(p_upload)),
  ov as (select * from private.ph_plan_overlay(p_upload)),
  agg as (
    select l.project_key, l.type_key,
      sum(l.hours_eff) as actual,
      min(l.work_date) as first_log, max(l.work_date) as last_log,
      bool_or(l.done or l.progress = 1) as is_done,
      coalesce(max(l.progress), 0) as max_progress,
      bool_or(l.progress is not null or l.done) as entered,
      max(l.work_date) filter (where l.done) as d_ya,
      max(l.work_date) filter (where l.progress = 1) as d_100,
      (array_agg(l.pic_name order by l.row_no desc) filter (where l.pic_key is not null))[1] as pic_last,
      array_agg(distinct l.pic_key) filter (where l.pic_key is not null) as pic_keys
    from lg l where l.project_key is not null and l.type_key is not null
    group by l.project_key, l.type_key
  ),
  g as (
    select p.slot as ps, p.name as pn, t.slot as ts, t.name as tn,
      case when o.project_slot is not null then o.allocated_hours else coalesce(a.hours, 0) end as alloc, a.remark,
      coalesce(ag.actual, 0) as act, ag.first_log, ag.last_log, coalesce(ag.is_done, false) as is_done,
      coalesce(ag.max_progress, 0) as maxp, coalesce(ag.entered, false) as entered, ag.d_ya, ag.d_100, ag.pic_last,
      coalesce((select count(*) from pics where pics.k = any(ag.pic_keys)), 0)::int as n_pics,
      case when o.project_slot is not null then o.start_date else pl.plan_start end as plan_start,
      case when o.project_slot is not null then o.finish_date else pl.plan_finish end as plan_finish,
      case when o.project_slot is not null then case when o.start_date is null then 'Plan Weave tanpa tanggal' else 'Plan Weave' end
           else pl.plan_status end as plan_status,
      case when o.project_slot is not null then o.duration_days else pl.plan_days end as plan_days,
      pl.mpp_task, pl.mpp_pct
    from public.ph_projects p
    cross join public.ph_work_types t
    left join public.ph_allocations a on a.upload_id = p_upload and a.project_slot = p.slot and a.type_slot = t.slot
    left join agg ag on ag.project_key = private.ph_key(p.name) and ag.type_key = private.ph_key(t.name)
    left join private.ph_plan(p_upload) pl on pl.project_slot = p.slot and pl.type_slot = t.slot
    left join ov o on o.project_slot = p.slot and o.type_slot = t.slot
    where p.upload_id = p_upload and t.upload_id = p_upload
  ),
  c as (
    select g.*,
      case when g.alloc = 0 then 0 else g.act / g.alloc end as k_used,
      case when g.is_done then 1::numeric else g.maxp end as u_prog,
      case when g.is_done then greatest(g.d_ya, g.d_100) end as afin
    from g
  ),
  d as (
    select c.*, c.alloc * c.u_prog as earned_,
      case when c.act = 0 or not c.entered then null else (c.alloc * c.u_prog) / c.act end as idx_,
      case when c.u_prog = 0 then null else c.act / c.u_prog end as eac_
    from c
  )
  select d.ps::int, d.ts::int, d.pn, d.tn, d.alloc, d.pic_last, d.n_pics, d.first_log, d.last_log,
    case when s.hours_per_day = 0 then 0 else d.act / s.hours_per_day end,
    d.act, d.alloc - d.act, d.k_used,
    case when d.is_done then 'Selesai' when d.act = 0 then 'Belum Mulai' else 'Berjalan' end,
    case when d.alloc = 0 then '-' when d.k_used > 1 then 'OVER QUOTA' when d.k_used >= s.crit_pct then 'Kritis'
         when d.k_used >= s.warn_pct then 'Waspada' else 'Aman' end,
    d.remark, d.plan_start, d.plan_finish, d.plan_status, d.plan_days, d.mpp_task, d.mpp_pct,
    d.first_log, d.afin,
    case when d.plan_start is null then '-'
         when d.first_log is null then case when p_ref > d.plan_start then 'Terlambat ' || (p_ref - d.plan_start) || ' hr (belum mulai)' else 'Belum jatuh tempo' end
         when d.first_log > d.plan_start then 'Terlambat ' || (d.first_log - d.plan_start) || ' hr'
         else 'Tepat waktu' end,
    case when d.plan_finish is null then '-'
         when d.afin is not null then case when d.afin > d.plan_finish then 'Terlambat ' || (d.afin - d.plan_finish) || ' hr' else 'Tepat waktu' end
         when p_ref > d.plan_finish then 'Terlambat ' || (p_ref - d.plan_finish) || ' hr (belum selesai)'
         else 'Belum jatuh tempo' end,
    d.u_prog, d.earned_, d.idx_, d.eac_,
    case when d.eac_ is null then null else d.eac_ - d.alloc end,
    case when d.alloc = 0 and d.act = 0 then '-'
         when d.act = 0 then case when d.u_prog > 0 then 'Progress tanpa jam (cek log)' else 'Belum mulai' end
         when d.alloc = 0 then 'Jam tanpa allocated'
         when not d.entered then 'Progress belum diisi'
         when d.k_used < s.index_min_used then 'Belum dinilai (jam < ' || private.ph_xl_pct(s.index_min_used) || ')'
         when d.idx_ >= s.index_ok then 'Sebanding'
         when d.idx_ >= s.index_warn then 'Waspada'
         else 'Tidak sebanding' end,
    d.entered
  from d cross join s
  order by d.ps, d.ts;
$$;

-- The upload's check table: the workbook against the database computed from the same workbook (its log, its Setup).
-- v11's body moved to ph_check_wb; ph_check runs it with ph.workbook_only on.
create or replace function private.ph_check_wb(p_upload bigint) returns jsonb
language sql stable set search_path = '' set jit = off as $$
  with u as (select workbook_check as wc, coalesce(check_ref_date, private.ph_ref_date(id)) as ref from public.ph_uploads where id = p_upload),
  db as (select * from private.ph_calc_projects(p_upload, (select ref from u))),
  w as (select x as wb, (x ->> 'slot')::int as slot from u cross join jsonb_array_elements(u.wc) x),
  pairs as (
    select w.slot, coalesce(db.name, w.wb ->> 'name') as name, coalesce(db.active, false) as active,
      jsonb_build_object('allocated', w.wb -> 'allocated', 'actual', w.wb -> 'actual', 'progress', w.wb -> 'progress',
        'index', w.wb -> 'index', 'health', w.wb -> 'health', 'alarms', w.wb -> 'alarms') as wbv,
      jsonb_build_object('allocated', db.allocated, 'actual', db.actual, 'progress', db.progress,
        'index', db.idx, 'health', db.health, 'alarms', db.alarms) as dbv
    from w left join db on db.slot = w.slot
  ),
  d as (
    select pairs.*, (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(pairs.wbv) k
      where pairs.wbv -> k <> 'null'::jsonb and not private.ph_same(pairs.dbv -> k, pairs.wbv -> k)) as diff
    from pairs
  )
  select coalesce(jsonb_agg(jsonb_build_object('slot', d.slot, 'name', d.name, 'active', d.active, 'workbook', d.wbv,
    'database', d.dbv, 'diff', d.diff, 'ok', jsonb_array_length(d.diff) = 0) order by d.slot), '[]'::jsonb)
  from d;
$$;
create or replace function private.ph_check(p_upload bigint) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare v jsonb; v_prev text := coalesce(current_setting('ph.workbook_only', true), '');
begin
  perform set_config('ph.workbook_only', 'on', true);
  v := private.ph_check_wb(p_upload);
  perform set_config('ph.workbook_only', v_prev, true);
  return v;
end $$;

-- ─── 3. Saving the plan ─────────────────────────────────────────────────────────
alter table public.ph_plan_changes add column if not exists undo_of bigint;   -- the batch an 'undo' batch reversed

-- Checks shared by the plan writers; returns the project's version. Locks the plan row for the transaction.
create or replace function private.ph_plan_lock(p_project uuid, p_version int) returns int
language plpgsql set search_path = '' as $$
declare v int; v_by text;
begin
  if not private.ph_can('plan') then
    raise exception 'Hanya planner yang bisa mengubah plan.' using errcode = '42501';
  end if;
  select pp.version, pr.full_name into v, v_by from public.ph_plan_projects pp
  left join public.profiles pr on pr.id = pp.updated_by where pp.project_id = p_project for update of pp;
  if v is null then
    raise exception 'Proyek ini belum punya plan Weave.' using errcode = 'P0002';
  end if;
  if p_version is distinct from v then
    raise exception 'Plan baru saja diubah oleh %, muat ulang dulu.', coalesce(v_by, 'orang lain') using errcode = '40001';
  end if;
  perform set_config('ph.plan_write', 'on', true);
  return v;
end $$;

-- After a write: links still loop-free, version bumped, project_tasks mirrored.
create or replace function private.ph_plan_finish(p_project uuid) returns void
language plpgsql set search_path = '' as $$
begin
  if private.ph_links_loop((select coalesce(jsonb_agg(jsonb_build_object('from', f.type_slot, 'to', t.type_slot)), '[]'::jsonb)
      from public.ph_plan_links l join public.ph_plan_tasks f on f.task_id = l.from_task join public.ph_plan_tasks t on t.task_id = l.to_task
      where l.project_id = p_project and l.active)) then
    raise exception 'Link membentuk lingkaran (loop); tidak disimpan.' using errcode = '22023';
  end if;
  update public.ph_plan_projects set version = version + 1, updated_at = now(), updated_by = auth.uid() where project_id = p_project;
  update public.project_tasks pt set planned_start = p.start_date, planned_end = p.finish_date, budget_hours = p.allocated_hours
  from public.ph_plan_tasks p where p.project_id = p_project and pt.id = p.task_id
    and (pt.planned_start, pt.planned_end, pt.budget_hours) is distinct from (p.start_date, p.finish_date, p.allocated_hours);
end $$;

-- One row's new values (any subset of: start, finish, duration_days, mode, constraint_type, constraint_date,
-- allocated_hours) → writes it and records one change per field group. Returns how many fields changed.
create or replace function private.ph_plan_set_task(p_batch bigint, p_project uuid, p_task uuid, p jsonb, p_reason text, p_undo_of bigint)
returns int language plpgsql set search_path = '' as $$
declare
  o public.ph_plan_tasks;
  n public.ph_plan_tasks;
  k int := 0;
begin
  select * into o from public.ph_plan_tasks where task_id = p_task and project_id = p_project;
  if o.task_id is null then
    raise exception 'Tipe pekerjaan tidak ada di plan proyek ini.' using errcode = '22023';
  end if;
  n := o;
  if p ? 'start' then n.start_date := (p ->> 'start')::date; end if;
  if p ? 'finish' then n.finish_date := (p ->> 'finish')::date; end if;
  if p ? 'duration_days' then n.duration_days := (p ->> 'duration_days')::int; end if;
  if p ? 'mode' then n.mode := p ->> 'mode'; end if;
  if p ? 'constraint_type' then n.constraint_type := coalesce(p ->> 'constraint_type', 'asap'); end if;
  if p ? 'constraint_date' then n.constraint_date := (p ->> 'constraint_date')::date; end if;
  if n.constraint_type in ('asap', 'alap') then n.constraint_date := null; end if;
  if p ? 'allocated_hours' then n.allocated_hours := (p ->> 'allocated_hours')::numeric; end if;
  if (n.start_date is null) <> (n.finish_date is null) or n.finish_date < n.start_date then
    raise exception 'Tanggal tidak valid untuk tipe %: selesai sebelum mulai.', o.type_slot using errcode = '22023';
  end if;
  if n.constraint_type not in ('asap', 'alap') and n.constraint_date is null then
    raise exception 'Constraint % butuh tanggal.', upper(n.constraint_type) using errcode = '22023';
  end if;
  -- Dates changed without a duration: the duration follows them, in working days of the company calendar.
  if not p ? 'duration_days' and (o.start_date, o.finish_date) is distinct from (n.start_date, n.finish_date) then
    n.duration_days := case when n.start_date is null then null else greatest(1, private.ph_workdays(n.start_date, n.finish_date,
      (select s.workdays_per_week from public.ph_settings s where s.upload_id = private.ph_current()))) end;
  end if;

  if (o.start_date, o.finish_date, o.duration_days) is distinct from (n.start_date, n.finish_date, n.duration_days) then
    insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, p_task, 'dates',
      jsonb_build_object('start', o.start_date, 'finish', o.finish_date, 'duration_days', o.duration_days),
      jsonb_build_object('start', n.start_date, 'finish', n.finish_date, 'duration_days', n.duration_days), p_reason, p_undo_of);
    k := k + 1;
  end if;
  if (o.mode, o.constraint_type, o.constraint_date) is distinct from (n.mode, n.constraint_type, n.constraint_date) then
    insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, p_task, 'constraint',
      jsonb_build_object('mode', o.mode, 'constraint_type', o.constraint_type, 'constraint_date', o.constraint_date),
      jsonb_build_object('mode', n.mode, 'constraint_type', n.constraint_type, 'constraint_date', n.constraint_date), p_reason, p_undo_of);
    k := k + 1;
  end if;
  if o.allocated_hours is distinct from n.allocated_hours then
    insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, p_task, 'hours', jsonb_build_object('hours', o.allocated_hours),
      jsonb_build_object('hours', n.allocated_hours), p_reason, p_undo_of);
    k := k + 1;
  end if;
  if k > 0 then
    update public.ph_plan_tasks set start_date = n.start_date, finish_date = n.finish_date, duration_days = n.duration_days,
      mode = n.mode, constraint_type = n.constraint_type, constraint_date = n.constraint_date, allocated_hours = n.allocated_hours,
      updated_at = now(), updated_by = auth.uid()
    where task_id = p_task;
  end if;
  return k;
end $$;

-- A link given by its two tasks: p = {from_task, to_task, type, lag_days} to add or change it, null to remove it.
create or replace function private.ph_plan_set_link(p_batch bigint, p_project uuid, p_from uuid, p_to uuid, p jsonb, p_reason text, p_undo_of bigint)
returns int language plpgsql set search_path = '' as $$
declare o public.ph_plan_links; v_type text; v_lag int;
begin
  if not exists (select 1 from public.ph_plan_tasks where task_id = p_from and project_id = p_project)
     or not exists (select 1 from public.ph_plan_tasks where task_id = p_to and project_id = p_project) then
    raise exception 'Link hanya antar tipe pekerjaan proyek yang sama.' using errcode = '22023';
  end if;
  if p_from = p_to then
    raise exception 'Tipe pekerjaan tidak bisa di-link ke dirinya sendiri.' using errcode = '22023';
  end if;
  select * into o from public.ph_plan_links where from_task = p_from and to_task = p_to;
  if p is null then
    if o.id is null then return 0; end if;
    delete from public.ph_plan_links where id = o.id;
    insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, p_to, 'link',
      jsonb_build_object('from_task', p_from, 'to_task', p_to, 'type', o.link_type, 'lag_days', o.lag_days, 'active', o.active), null, p_reason, p_undo_of);
    return 1;
  end if;
  v_type := upper(coalesce(p ->> 'type', 'FS'));
  v_lag := coalesce((p ->> 'lag_days')::int, 0);
  if v_type not in ('FS', 'SS', 'FF', 'SF') or v_lag not between -365 and 365 then
    raise exception 'Link tidak valid (% %).', v_type, v_lag using errcode = '22023';
  end if;
  if o.id is not null and o.link_type = v_type and o.lag_days = v_lag and o.active then return 0; end if;
  insert into public.ph_plan_links (project_id, from_task, to_task, link_type, lag_days, active)
  values (p_project, p_from, p_to, v_type, v_lag, true)
  on conflict (from_task, to_task) do update set link_type = excluded.link_type, lag_days = excluded.lag_days, active = true;
  insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
  values (p_batch, auth.uid(), p_project, p_to, 'link',
    case when o.id is null then null else jsonb_build_object('from_task', p_from, 'to_task', p_to, 'type', o.link_type, 'lag_days', o.lag_days, 'active', o.active) end,
    jsonb_build_object('from_task', p_from, 'to_task', p_to, 'type', v_type, 'lag_days', v_lag, 'active', true), p_reason, p_undo_of);
  return 1;
end $$;

revoke all on all functions in schema private from public, anon, authenticated;

-- A planner's edit of one project's plan, as one batch (one undo step).
-- p_changes = {tasks: [{task_id, start?, finish?, duration_days?, mode?, constraint_type?, constraint_date?, allocated_hours?}],
--              links: [{from_task, to_task, type, lag_days} | {from_task, to_task, remove: true}]}
-- Refused when p_version is not the plan's version (someone saved in between). Returns ph_plan_get of the project.
create or replace function public.ph_plan_apply(p_project uuid, p_version int, p_changes jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_batch bigint := nextval('public.ph_plan_batch_seq');
  x jsonb;
  k int := 0;
begin
  perform private.ph_plan_lock(p_project, p_version);
  for x in select e from jsonb_array_elements(coalesce(p_changes -> 'tasks', '[]'::jsonb)) e loop
    k := k + private.ph_plan_set_task(v_batch, p_project, (x ->> 'task_id')::uuid, x - 'task_id', 'edit', null);
  end loop;
  for x in select e from jsonb_array_elements(coalesce(p_changes -> 'links', '[]'::jsonb)) e loop
    k := k + private.ph_plan_set_link(v_batch, p_project, (x ->> 'from_task')::uuid, (x ->> 'to_task')::uuid,
      case when coalesce((x ->> 'remove')::boolean, false) then null else x end, 'edit', null);
  end loop;
  if k > 0 then perform private.ph_plan_finish(p_project); end if;
  return public.ph_plan_get(p_project);
end $$;

-- Reverses the project's last saved edit that has not been undone yet (seeds and syncs are not undone here).
create or replace function public.ph_plan_undo(p_project uuid, p_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_last bigint;
  v_batch bigint;
  c record;
begin
  perform private.ph_plan_lock(p_project, p_version);
  select max(e.batch_id) into v_last from public.ph_plan_changes e
  where e.project_id = p_project and e.reason = 'edit'
    and not exists (select 1 from public.ph_plan_changes u where u.project_id = p_project and u.undo_of = e.batch_id);
  if v_last is null then
    raise exception 'Tidak ada perubahan yang bisa dibatalkan.' using errcode = 'P0002';
  end if;
  v_batch := nextval('public.ph_plan_batch_seq');
  for c in select * from public.ph_plan_changes where batch_id = v_last order by id desc loop
    if c.field = 'link' then
      perform private.ph_plan_set_link(v_batch, p_project, (coalesce(c.old, c.new) ->> 'from_task')::uuid, (coalesce(c.old, c.new) ->> 'to_task')::uuid,
        c.old, 'undo', v_last);
    elsif c.field = 'dates' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, c.old, 'undo', v_last);
    elsif c.field = 'constraint' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, c.old, 'undo', v_last);
    elsif c.field = 'hours' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, jsonb_build_object('allocated_hours', c.old -> 'hours'), 'undo', v_last);
    end if;
  end loop;
  -- Nothing to reverse any more (the fields were changed back by hand): still mark the batch as undone.
  if not exists (select 1 from public.ph_plan_changes where batch_id = v_batch) then
    insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
    values (v_batch, auth.uid(), p_project, null, 'noop', null, null, 'undo', v_last);
  end if;
  perform private.ph_plan_finish(p_project);
  return public.ph_plan_get(p_project);
end $$;

-- The plan as it is now becomes the project's current baseline (older ones are kept).
create or replace function public.ph_plan_baseline_take(p_project uuid, p_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.ph_plan_lock(p_project, p_version);
  update public.ph_plan_baselines set is_current = false where project_id = p_project and is_current;
  insert into public.ph_plan_baselines (project_id, taken_by, upload_id, tasks)
  select p_project, auth.uid(), null, jsonb_agg(jsonb_build_object('task_id', p.task_id, 'type_slot', p.type_slot,
    'start', p.start_date, 'finish', p.finish_date, 'hours', p.allocated_hours) order by p.type_slot)
  from public.ph_plan_tasks p where p.project_id = p_project;
  update public.ph_plan_projects set updated_at = now(), updated_by = auth.uid() where project_id = p_project;
  return public.ph_plan_get(p_project);
end $$;

-- Public holidays between two dates, for the Gantt's calendar (filled by the attendance sync, step 6e).
create or replace function public.ph_calendar(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.ph_can('view') then
    raise exception 'Project Hours belum dibuka untuk badge Anda.' using errcode = '42501';
  end if;
  return jsonb_build_object('holidays', (select coalesce(jsonb_agg(jsonb_build_object('day', h.day, 'name', h.name) order by h.day), '[]'::jsonb)
    from public.ph_calendar_holidays h where h.day between p_from and p_to));
end $$;

-- Where the actual hours come from, for the upload page; uploaders switch it.
create or replace function public.ph_log_source_get() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_up bigint := private.ph_current();
begin
  if not private.ph_can('view') then
    raise exception 'Project Hours belum dibuka untuk badge Anda.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'source', (select c.log_source from public.ph_config c where c.id),
    'updated_at', (select c.updated_at from public.ph_config c where c.id),
    'updated_by', (select pr.full_name from public.ph_config c join public.profiles pr on pr.id = c.updated_by where c.id),
    'weave', (select jsonb_build_object('rows', count(*), 'hours', coalesce(sum(w.hours_entered), 0), 'first', min(w.work_date), 'last', max(w.work_date))
              from private.ph_weave_log(v_up) w),
    'upload', (select jsonb_build_object('rows', count(*), 'hours', coalesce(sum(coalesce(l.hours_entered, s.hours_per_day)), 0), 'first', min(l.work_date), 'last', max(l.work_date))
               from public.ph_log l left join public.ph_settings s on s.upload_id = l.upload_id where l.upload_id = v_up));
end $$;

create or replace function public.ph_log_source_set(p_source text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not private.ph_can('upload') then
    raise exception 'Upload belum diizinkan untuk badge Anda.' using errcode = '42501';
  end if;
  if p_source not in ('weave', 'upload') then
    raise exception 'Sumber jam tidak dikenal: %', p_source using errcode = '22023';
  end if;
  update public.ph_config set log_source = p_source, updated_at = now(), updated_by = auth.uid() where id;
  return public.ph_log_source_get();
end $$;

revoke all on function public.ph_plan_apply(uuid, int, jsonb), public.ph_plan_undo(uuid, int), public.ph_plan_baseline_take(uuid, int),
  public.ph_calendar(date, date), public.ph_log_source_get(), public.ph_log_source_set(text) from public, anon;
grant execute on function public.ph_plan_apply(uuid, int, jsonb), public.ph_plan_undo(uuid, int), public.ph_plan_baseline_take(uuid, int),
  public.ph_calendar(date, date), public.ph_log_source_get(), public.ph_log_source_set(text) to authenticated;
