-- Migration v31: Historical / opening hours on project_tasks (for tasks completed or partially done before Weave logging,
-- or adjusted manually by Admin). Run once in the Weave Supabase project's SQL Editor, AFTER v30. Safe to run again.
--
-- Why a separate column instead of inserting synthetic work_logs:
--   - work_logs, Rekapan, Beban PIC, and Bentrok (> 8 j/hari) stay 100% pure real employee entries.
--   - Project Hours (/proyek, /proyek/[kode], S-curve, and Office TV) include opening_hours in Actual / Utilization,
--     % used, EAC, and health status automatically.
--
-- What it does:
--   1. project_tasks.opening_hours — numeric(8,2) >= 0, default 0 (baseline hours outside daily work_logs).
--   2. private.ph_task_allocated(task) — resolves a task's allocated hours (ph_plan_tasks → budget_hours → upload ph_allocations).
--   3. public.set_task_progress(task, progress, fill_hours default false) — admin-only; when fill_hours is true, sets
--      opening_hours = greatest(0, round(allocated * progress - logged_hours, 2)).
--   4. public.set_task_opening_hours(task, hours) — admin-only manual override or reset to 0.
--   5. public.fill_project_opening_hours(project) — admin-only 1-click backfill for leaf tasks already having progress > 0.
--   6. private.ph_calc_types, private.ph_calc_projects, public.ph_project, public.ph_curve — include opening_hours
--      (gated on log_source = 'weave' and not workbook_only, so workbook checks stay identical).

-- ─── 1. Column on project_tasks ─────────────────────────────────────────────────
alter table public.project_tasks
  add column if not exists opening_hours numeric(8,2) not null default 0
  check (opening_hours >= 0 and opening_hours <= 100000);

-- ─── 2. Allocated hours lookup for a task ───────────────────────────────────────
-- Priority matches ph_calc_types: Rencana plan (ph_plan_tasks) → task budget_hours → current upload ph_allocations
-- (top-level Automation tasks only, so sub-tasks never duplicate their parent's allocation).
create or replace function private.ph_task_allocated(p_task uuid) returns numeric
language sql stable set search_path = '' as $$
  with t as (
    select t.id, t.project_id, t.parent_id, t.discipline, t.name, t.sort_order, t.budget_hours,
           pt.allocated_hours as plan_hours, pt.type_slot
    from public.project_tasks t
    left join public.ph_plan_tasks pt on pt.task_id = t.id
    where t.id = p_task
  ),
  up as (select private.ph_current() as id),
  wb as (
    select a.hours
    from t
    join up on up.id is not null
    join public.ph_projects p on p.upload_id = up.id and private.ph_key(p.name) is not null
    cross join lateral private.ph_link(p.name) lk
    join public.ph_work_types wt on wt.upload_id = up.id and wt.slot = coalesce(
      t.type_slot,
      (select w2.slot from public.ph_work_types w2
       where w2.upload_id = up.id and private.ph_key(w2.name) = private.ph_key(t.name)
       order by w2.slot limit 1),
      case when t.sort_order between 1 and 8 then t.sort_order end
    )
    join public.ph_allocations a on a.upload_id = up.id and a.project_slot = p.slot and a.type_slot = wt.slot
    where t.parent_id is null and t.discipline = 'electrical_automation' and lk.project_id = t.project_id
    order by p.slot
    limit 1
  )
  select coalesce((select t.plan_hours from t), (select t.budget_hours from t), (select wb.hours from wb), 0)::numeric;
$$;

-- ─── 3. Admin RPCs: set progress (optional fill), edit opening_hours, backfill ──
-- Drop the v7 2-arg overload so PostgREST resolves set_task_progress unambiguously with default p_fill_hours = false.
drop function if exists public.set_task_progress(uuid, numeric);

create or replace function public.set_task_progress(
  p_task uuid,
  p_progress numeric,
  p_fill_hours boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project uuid;
  v_from numeric;
  v_old_opening numeric;
  v_new_opening numeric;
  v_alloc numeric := null;
  v_logged numeric := null;
begin
  if not public.is_admin() then raise exception 'admins only' using errcode = '42501'; end if;
  if p_progress is null or p_progress < 0 or p_progress > 1 then
    raise exception 'progress must be between 0 and 1' using errcode = '22023';
  end if;

  select t.project_id, t.progress, coalesce(t.opening_hours, 0)
    into v_project, v_from, v_old_opening
    from public.project_tasks t
    where t.id = p_task;
  if not found then raise exception 'task not found' using errcode = 'P0002'; end if;

  v_new_opening := v_old_opening;
  if coalesce(p_fill_hours, false) then
    v_alloc := private.ph_task_allocated(p_task);
    select coalesce(sum(h.hours), 0) into v_logged
      from private.ph_task_hours(v_project) h
      where h.task_id = p_task;
    v_new_opening := greatest(0, round(coalesce(v_alloc, 0) * p_progress - coalesce(v_logged, 0), 2));
  end if;

  update public.project_tasks
    set progress = p_progress, opening_hours = v_new_opening, updated_at = now()
    where id = p_task;

  insert into public.task_progress_updates (task_id, user_id, log_date, from_progress, to_progress, status, reviewed_by, reviewed_at, note)
  values (p_task, auth.uid(), (now() at time zone 'Asia/Jakarta')::date, v_from, p_progress, 'approved', auth.uid(), now(), 'Diatur admin');

  update public.task_progress_updates
    set status = 'superseded', reviewed_by = auth.uid(), reviewed_at = now()
    where task_id = p_task and status = 'pending';

  insert into public.admin_logs (admin_id, action, details)
  values (auth.uid(), 'SET_TASK_PROGRESS', jsonb_build_object(
    'task_id', p_task, 'from', v_from, 'to', p_progress,
    'fill_hours', coalesce(p_fill_hours, false),
    'opening_hours_from', v_old_opening, 'opening_hours_to', v_new_opening
  ));

  return jsonb_build_object(
    'task_id', p_task, 'progress', p_progress, 'opening_hours', v_new_opening,
    'allocated', v_alloc, 'logged', v_logged
  );
end;
$$;

create or replace function public.set_task_opening_hours(p_task uuid, p_hours numeric) returns numeric
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old numeric;
  v_new numeric;
begin
  if not public.is_admin() then raise exception 'admins only' using errcode = '42501'; end if;
  if p_hours is null or p_hours < 0 or p_hours > 100000 then
    raise exception 'opening_hours must be between 0 and 100000' using errcode = '22023';
  end if;

  select coalesce(t.opening_hours, 0) into v_old from public.project_tasks t where t.id = p_task;
  if not found then raise exception 'task not found' using errcode = 'P0002'; end if;

  v_new := round(p_hours, 2);
  update public.project_tasks set opening_hours = v_new, updated_at = now() where id = p_task;

  insert into public.admin_logs (admin_id, action, details)
  values (auth.uid(), 'SET_TASK_OPENING_HOURS', jsonb_build_object('task_id', p_task, 'from', v_old, 'to', v_new));

  return v_new;
end;
$$;

-- One-click backfill for a project's live leaf tasks that already have progress > 0.
-- Does not alter task_progress_updates or work_logs.
create or replace function public.fill_project_opening_hours(p_project uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rec record;
  v_alloc numeric;
  v_logged numeric;
  v_target numeric;
  v_updated int := 0;
  v_skipped int := 0;
  v_total numeric := 0;
begin
  if not public.is_admin() then raise exception 'admins only' using errcode = '42501'; end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'project not found' using errcode = 'P0002';
  end if;

  for v_rec in
    select t.id, t.progress, coalesce(t.opening_hours, 0) as opening_hours
    from public.project_tasks t
    where t.project_id = p_project
      and t.archived_at is null
      and t.progress > 0
      and not exists (select 1 from public.project_tasks c where c.parent_id = t.id and c.archived_at is null)
  loop
    v_alloc := private.ph_task_allocated(v_rec.id);
    if v_alloc <= 0 then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    select coalesce(sum(h.hours), 0) into v_logged
      from private.ph_task_hours(p_project) h
      where h.task_id = v_rec.id;

    v_target := greatest(0, round(v_alloc * v_rec.progress - v_logged, 2));
    v_total := v_total + v_target;

    if v_target is distinct from v_rec.opening_hours then
      update public.project_tasks set opening_hours = v_target, updated_at = now() where id = v_rec.id;
      v_updated := v_updated + 1;
    end if;
  end loop;

  if v_updated > 0 then
    insert into public.admin_logs (admin_id, action, details)
    values (auth.uid(), 'FILL_PROJECT_OPENING_HOURS', jsonb_build_object(
      'project_id', p_project, 'updated', v_updated, 'skipped_no_alloc', v_skipped, 'total_opening_hours', v_total
    ));
  end if;

  return jsonb_build_object('updated', v_updated, 'skipped', v_skipped, 'total_opening_hours', v_total);
end;
$$;

-- ─── 4. Project Hours calculations include opening_hours (Weave mode only) ──────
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
  -- Opening hours and admin-set task progress from Weave project_tasks (skipped in workbook check / upload log mode).
  oh as materialized (
    with proj as (
      select distinct on (lk.project_id) lk.project_id, p.slot as ps
      from public.ph_projects p cross join lateral private.ph_link(p.name) lk
      where p.upload_id = p_upload and private.ph_key(p.name) is not null
        and private.ph_log_source() = 'weave' and not private.ph_workbook_only()
      order by lk.project_id, p.slot
    ),
    mapped as (
      select pr.ps as project_slot, wt.slot as type_slot,
        coalesce(t.opening_hours, 0) as opening_hours,
        t.progress,
        coalesce(t.weight, 1) as weight,
        not exists (select 1 from public.project_tasks c where c.parent_id = t.id and c.archived_at is null) as is_leaf
      from public.project_tasks t
      join proj pr on pr.project_id = t.project_id
      left join public.project_tasks p1 on p1.id = t.parent_id
      left join public.project_tasks p2 on p2.id = p1.parent_id
      left join public.project_tasks p3 on p3.id = p2.parent_id
      cross join lateral (
        select coalesce(p3.id, p2.id, p1.id, t.id) as root_id,
               coalesce(p3.name, p2.name, p1.name, t.name) as root_name,
               coalesce(p3.sort_order, p2.sort_order, p1.sort_order, t.sort_order) as root_order
      ) r
      left join public.ph_plan_tasks pt on pt.task_id = r.root_id
      join public.ph_work_types wt on wt.upload_id = p_upload and wt.slot = coalesce(pt.type_slot,
        (select w2.slot from public.ph_work_types w2
         where w2.upload_id = p_upload and private.ph_key(w2.name) = private.ph_key(r.root_name)
         order by w2.slot limit 1),
        case when r.root_order between 1 and 8 then r.root_order end)
      where t.discipline = 'electrical_automation' and t.archived_at is null
    )
    select m.project_slot, m.type_slot,
      sum(m.opening_hours) as opening_hours,
      coalesce(sum(m.progress * m.weight) filter (where m.is_leaf) / nullif(sum(m.weight) filter (where m.is_leaf), 0), 0) as task_progress,
      bool_or(m.is_leaf and m.progress > 0) as has_task_progress
    from mapped m
    group by m.project_slot, m.type_slot
  ),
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
      coalesce(ag.actual, 0) + coalesce(oh.opening_hours, 0) as act, ag.first_log, ag.last_log,
      coalesce(ag.is_done, false) or (coalesce(oh.has_task_progress, false) and oh.task_progress >= 1) as is_done,
      greatest(coalesce(ag.max_progress, 0), case when coalesce(oh.has_task_progress, false) then oh.task_progress else 0 end) as maxp,
      coalesce(ag.entered, false) or coalesce(oh.has_task_progress, false) as entered,
      ag.d_ya, ag.d_100, ag.pic_last,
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
    left join oh on oh.project_slot = p.slot and oh.type_slot = t.slot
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
         when d.first_log is null then
           case when d.is_done or d.act > 0 then 'Tepat waktu'
                when p_ref > d.plan_start then 'Terlambat ' || (p_ref - d.plan_start) || ' hr (belum mulai)'
                else 'Belum jatuh tempo' end
         when d.first_log > d.plan_start then 'Terlambat ' || (d.first_log - d.plan_start) || ' hr'
         else 'Tepat waktu' end,
    case when d.plan_finish is null then '-'
         when d.afin is not null then case when d.afin > d.plan_finish then 'Terlambat ' || (d.afin - d.plan_finish) || ' hr' else 'Tepat waktu' end
         when d.is_done then 'Tepat waktu'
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

-- Recognise progress entered via project_tasks (non-Automation admin) as well as Log Harian rows.
create or replace function private.ph_calc_projects(p_upload bigint, p_ref date)
returns table (slot int, name text, active boolean, allocated numeric, actual numeric, pct_used numeric, pct_used_na boolean,
  progress numeric, earned numeric, idx numeric, eac numeric, projection numeric, n_done int, n_over int, n_kritis int,
  over_kritis int, late int, bentrok int, prog_vs_hours text, health text, n_kritis_alarms int, n_waspada_alarms int,
  alarms int, alarm_list text[], alarm_text text, remarks text, mgmt_note text, earned_entered numeric, actual_entered numeric,
  plan_start date, plan_finish date)
language sql stable rows 20 set search_path = '' set jit = off as $$
  with s as (select * from public.ph_settings where upload_id = p_upload),
  tc as (select * from private.ph_calc_types(p_upload, p_ref)),
  lg as (select * from private.ph_calc_log(p_upload)),
  agg as (
    select tc.project_slot as ps,
      sum(tc.allocated) as alloc, sum(tc.actual) as act, sum(tc.earned) as earned,
      sum(tc.progress * tc.allocated) as pa,
      sum(case when tc.progress_entered then tc.earned else 0 end) as ab,     -- AB18
      sum(case when tc.progress_entered then tc.actual else 0 end) as ac,     -- AC18
      bool_or(tc.progress_entered) as any_entered,
      count(*) filter (where tc.eac is not null) as n_x,
      count(*) filter (where tc.actual > 0) as n_i,
      coalesce(sum(tc.eac), 0) as sum_x,
      sum(case when tc.actual = 0 then tc.allocated else 0 end) as alloc_no_hours,
      count(*) filter (where tc.status = 'Selesai') as n_done,
      count(*) filter (where tc.quota_alert = 'OVER QUOTA') as n_over,
      count(*) filter (where tc.quota_alert = 'Kritis') as n_kritis,
      count(*) filter (where tc.status_start like 'Terlambat%') + count(*) filter (where tc.status_finish like 'Terlambat%') as late,
      count(*) filter (where tc.prog_vs_hours = 'Tidak sebanding') as n_tidak,
      count(*) filter (where tc.prog_vs_hours = 'Progress belum diisi') as n_kosong,
      count(*) filter (where tc.prog_vs_hours = 'Jam tanpa allocated') as n_noalloc,
      string_agg(case when tc.remark is not null then tc.work_type || ': ' || tc.remark end, E'\n' order by tc.type_slot) as remarks,
      min(tc.plan_start) as plan_start, max(tc.plan_finish) as plan_finish
    from tc group by tc.project_slot
  ),
  x as (
    select p.slot, p.name, p.mgmt_note, a.*,
      (coalesce(a.any_entered, false)
        or exists (select 1 from lg where lg.project_key = private.ph_key(p.name) and (lg.progress is not null or lg.done))) as entered,
      (select count(*) from lg where lg.project_key = private.ph_key(p.name) and lg.flag = 'BENTROK (overload)')::int as bentrok,
      case when a.alloc = 0 then 0 else a.pa / a.alloc end as prog,
      case when a.ac = 0 then null else a.ab / a.ac end as idx_,
      case when a.act = 0 or a.n_x < a.n_i then null else a.sum_x + a.alloc_no_hours end as eac_
    from public.ph_projects p join agg a on a.ps = p.slot
    where p.upload_id = p_upload
  ),
  y as (
    select x.*,
      case when x.eac_ is null then null else x.eac_ - x.alloc end as proj,
      case when x.alloc = 0 then case when x.act > 0 then null else 0 end else x.act / x.alloc end as used,
      case when x.alloc = 0 and x.act = 0 then '-'
           when x.act = 0 then case when x.prog > 0 then 'Progress tanpa jam (cek log)' else 'Belum mulai' end
           when x.alloc = 0 then 'Jam tanpa allocated'
           when not x.entered then 'Progress belum diisi'
           when x.act / x.alloc < s.index_min_used then 'Belum dinilai (jam < ' || private.ph_xl_pct(s.index_min_used) || ')'
           when x.idx_ is null then 'Sebanding'
           when x.idx_ >= s.index_ok then 'Sebanding'
           when x.idx_ >= s.index_warn then 'Waspada'
           else 'Tidak sebanding' end as pvh
    from x cross join s
  ),
  z as (
    select y.*,
      (y.alloc > 0 and y.act > y.alloc) as a_w, y.n_over > 0 as a_x, y.pvh = 'Tidak sebanding' as a_z,
      (y.proj is not null and y.proj > y.alloc * s.overrun_pct) as a_ac,
      y.n_kritis > 0 as a_y, y.pvh = 'Waspada' as a_aa, y.n_tidak > 0 as a_ab, y.late > 0 as a_ad, y.bentrok > 0 as a_ae,
      y.n_kosong > 0 as a_af, y.n_noalloc > 0 as a_ag
    from y cross join s
  ),
  q as (
    select z.*,
      z.a_w::int + z.a_x::int + z.a_z::int + z.a_ac::int as kr,
      z.a_y::int + z.a_aa::int + z.a_ab::int + z.a_ad::int + z.a_ae::int + z.a_af::int + z.a_ag::int as wa,
      array_remove(array[
        case when z.a_w then 'KRITIS — Over quota total (' || private.ph_xl_pct(z.used) || ' dari allocated)' end,
        case when z.a_x then 'KRITIS — ' || z.n_over || ' tipe pekerjaan OVER QUOTA' end,
        case when z.a_z then 'KRITIS — Progress tidak sebanding jam (indeks ' || private.ph_xl_dec2(z.idx_) || ')' end,
        case when z.a_ac then 'KRITIS — Proyeksi overrun +' || private.ph_xl_int(z.proj) || ' h' end,
        case when z.a_y then 'WASPADA — ' || z.n_kritis || ' tipe pekerjaan quota kritis' end,
        case when z.a_aa then 'WASPADA — Progress perlu dicek (indeks ' || private.ph_xl_dec2(z.idx_) || ')' end,
        case when z.a_ab then 'WASPADA — ' || z.n_tidak || ' tipe progress tidak sebanding' end,
        case when z.a_ad then 'WASPADA — ' || z.late || ' jadwal start/finish terlambat' end,
        case when z.a_ae then 'WASPADA — ' || z.bentrok || ' entri log saat PIC bentrok' end,
        case when z.a_af then 'WASPADA — ' || z.n_kosong || ' tipe sudah ada jam, progress belum diisi' end,
        case when z.a_ag then 'WASPADA — ' || z.n_noalloc || ' tipe ada jam tanpa allocated' end
      ], null) as alarm_list
    from z
  )
  select q.slot::int, q.name, not (q.alloc = 0 and q.act = 0), q.alloc, q.act, q.used, (q.alloc = 0 and q.act > 0),
    q.prog, q.earned, q.idx_, q.eac_, q.proj, q.n_done::int, q.n_over::int, q.n_kritis::int, (q.n_over + q.n_kritis)::int,
    q.late::int, q.bentrok, q.pvh,
    case when q.alloc = 0 and q.act = 0 then 'Tidak aktif' when q.kr > 0 then 'KRITIS' when q.wa > 0 then 'WASPADA'
         when q.act = 0 then 'Belum mulai' else 'ON TRACK' end,
    q.kr, q.wa, q.kr + q.wa, q.alarm_list,
    case when q.kr + q.wa = 0 then case when q.alloc = 0 and q.act = 0 then '-' else 'Tidak ada alarm' end
         else array_to_string(q.alarm_list, E'\n') end,
    q.remarks, q.mgmt_note, q.ab, q.ac, q.plan_start, q.plan_finish
  from q order by q.slot;
$$;

-- ─── 5. Project detail page (/proyek/[kode]) includes opening_hours ─────────────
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
  v_week := v_today - ((extract(isodow from v_today)::int - 1));

  with
  hrs as materialized (select * from private.ph_task_hours(v_pid)),
  base as materialized (
    select b.taken_at, b.tasks from public.ph_plan_baselines b where b.project_id = v_pid and b.is_current
  ),
  task_rows as (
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
      coalesce(t.opening_hours, 0) as opening_hours,
      (select coalesce(sum(h.hours), 0) from hrs h where h.task_id = t.id) + coalesce(t.opening_hours, 0) as hours,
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
                  'opening_hours', r.opening_hours, 'hours', r.hours,
                  'first_log', r.first_log, 'last_log', r.last_log, 'pending', r.pending,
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

-- ─── 6. S-curve starts cumulative logged hours at project opening_hours ─────────
create or replace function public.ph_curve(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = '' set jit = off as $$
declare
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_opening numeric := 0;
  v_out jsonb;
begin
  if not (private.ph_can('view') or public.is_admin()) then
    raise exception 'Project Hours belum dibuka untuk akun Anda.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Project Weave tidak ditemukan.' using errcode = 'P0002';
  end if;

  select coalesce(sum(coalesce(t.opening_hours, 0)), 0) into v_opening
  from public.project_tasks t
  where t.project_id = p_project and t.discipline = 'electrical_automation' and t.archived_at is null;

  with
  types as materialized (
    select t.id, coalesce(pt.allocated_hours, t.budget_hours, 0)::numeric as alloc,
      coalesce(pt.start_date, t.planned_start) as start_date, t.progress
    from public.project_tasks t left join public.ph_plan_tasks pt on pt.task_id = t.id
    where t.project_id = p_project and t.parent_id is null and t.discipline = 'electrical_automation' and t.archived_at is null
  ),
  hrs as materialized (
    select h.log_date, h.hours
    from private.ph_task_hours(p_project) h
    join public.project_tasks t on t.id = h.task_id
    join public.profiles pr on pr.id = h.user_id
    where t.discipline = 'electrical_automation' and coalesce(t.parent_id, t.id) in (select id from types)
      and lower(btrim(coalesce(pr.division, ''))) = 'automation' and h.hours > 0
  ),
  first_day as (
    select case when x.d is null then null else greatest(x.d, v_today - 7 * 155) end as d
    from (select least((select min(log_date) from hrs), (select min(start_date) from types)) as d) x
  ),
  wk as (
    select (f.d - (extract(isodow from f.d)::int - 1) + 7 * g)::date as w
    from first_day f, generate_series(0, 156) g
    where f.d is not null
  )
  select jsonb_build_object(
    'today', v_today,
    'alloc', (select coalesce(sum(alloc), 0) from types),
    'opening_hours', v_opening,
    'weeks', coalesce((select jsonb_agg(jsonb_build_object('week', w.w,
        'logged', (select round(v_opening + coalesce(sum(h.hours), 0), 1) from hrs h where h.log_date <= w.w + 6),
        'earned', (select round(coalesce(sum(ty.alloc * coalesce(
                      (select u.to_progress from public.task_progress_updates u
                       where u.task_id = ty.id and u.status = 'approved' and u.log_date <= w.w + 6
                       order by u.log_date desc, u.to_progress desc limit 1),
                      case when w.w + 6 >= v_today and not exists (select 1 from public.task_progress_updates u2
                        where u2.task_id = ty.id and u2.status = 'approved') then ty.progress end, 0)), 0), 1)
                   from types ty))
      order by w.w) from wk w where w.w <= v_today), '[]'::jsonb))
  into v_out;
  return v_out;
end $$;

-- ─── 7. Permissions & PostgREST reload ──────────────────────────────────────────
revoke all on function private.ph_task_allocated(uuid), private.ph_calc_types(bigint, date), private.ph_calc_projects(bigint, date)
  from public, anon, authenticated;
revoke all on function public.set_task_progress(uuid, numeric, boolean), public.set_task_opening_hours(uuid, numeric),
  public.fill_project_opening_hours(uuid), public.ph_project(text), public.ph_curve(uuid)
  from public, anon;
grant execute on function public.set_task_progress(uuid, numeric, boolean), public.set_task_opening_hours(uuid, numeric),
  public.fill_project_opening_hours(uuid), public.ph_project(text), public.ph_curve(uuid)
  to authenticated;

notify pgrst, 'reload schema';
