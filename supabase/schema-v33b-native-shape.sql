-- Hotfix v33b: Align private.ph_build_native() JSON keys 1-to-1 with Automation private.ph_build()
-- (adds project.pics, uses `idx` instead of `index`, full portfolio fields, full pics stats, hours_entered, manual_ref_date).
-- Safe to run directly in Supabase SQL Editor AFTER schema-v33-process-division.sql (or re-run schema-v33).

create or replace function private.ph_build_native(p_discipline text, p_ref date, p_mode text) returns jsonb
language plpgsql stable set search_path = '' set jit = off as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  v_div text := private.ph_division_match(v_disc);
  v_tv boolean := p_mode = 'tv';
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_week date := p_ref - (extract(isodow from p_ref)::int - 1);
  v_month date := date_trunc('month', p_ref)::date;
  v_hpd numeric := coalesce((select s.hours_per_day from public.ph_settings s where s.upload_id = private.ph_current()), 8);
  v_warn numeric := coalesce((select s.warn_pct from public.ph_settings s where s.upload_id = private.ph_current()), 0.75);
  v_crit numeric := coalesce((select s.crit_pct from public.ph_settings s where s.upload_id = private.ph_current()), 0.90);
  v_wd numeric := coalesce((select s.workdays_per_week from public.ph_settings s where s.upload_id = private.ph_current()), 5);
  v_idx_ok numeric := coalesce((select s.index_ok from public.ph_settings s where s.upload_id = private.ph_current()), 0.90);
  v_idx_warn numeric := coalesce((select s.index_warn from public.ph_settings s where s.upload_id = private.ph_current()), 0.75);
  v_idx_min numeric := coalesce((select s.index_min_used from public.ph_settings s where s.upload_id = private.ph_current()), 0.10);
  v_overrun numeric := coalesce((select s.overrun_pct from public.ph_settings s where s.upload_id = private.ph_current()), 0.15);
  v_mpp_date date;
  v_out jsonb;
begin
  select max(s.status_date) into v_mpp_date from public.ph_mpp_status s where s.discipline = v_disc;

  with
  wt as materialized (
    select i::int as slot, x.name
    from public.ph_disciplines d
    cross join lateral unnest(d.task_names) with ordinality x(name, i)
    where d.key = v_disc
  ),
  projs as materialized (select * from private.ph_native_projects(v_disc)),
  people_raw as materialized (
    select pr.id, pr.full_name, x.w[1] as first, x.w[cardinality(x.w)] as last, cardinality(x.w) as n
    from public.profiles pr cross join lateral (select regexp_split_to_array(btrim(pr.full_name), '\s+') as w) x
    where lower(btrim(coalesce(pr.division, ''))) = v_div and btrim(pr.full_name) <> ''
  ),
  people as materialized (
    select row_number() over (order by p.first, p.last)::int as slot, p.id, p.full_name,
      case when count(*) over (partition by lower(p.first)) > 1 and p.n > 1
           then p.first || ' ' || upper(left(p.last, 1)) || '.' else p.first end as name
    from people_raw p
  ),
  task_tree as materialized (
    select pr.slot as project_slot, pr.project_id, t.id as task_id, t.parent_id, t.name,
      coalesce(t.weight, 1) as weight, t.progress, coalesce(t.opening_hours, 0) as opening_hours,
      r.root_id,
      coalesce(pt.type_slot,
        (select w2.slot from wt w2 where private.ph_key(w2.name) = private.ph_key(r.root_name) limit 1),
        case when v_disc = 'process' and private.ph_key(r.root_name) in ('pid', 'p&id') then 1
             when v_disc = 'process' and private.ph_key(r.root_name) in ('pid approval', 'p&id approval') then 6
             when r.root_order between 1 and 8 then r.root_order end
      )::int as type_slot,
      not exists (select 1 from public.project_tasks c where c.parent_id = t.id and c.archived_at is null) as is_leaf
    from projs pr
    join public.project_tasks t on t.project_id = pr.project_id and t.discipline = v_disc and t.archived_at is null
    left join public.project_tasks p1 on p1.id = t.parent_id
    left join public.project_tasks p2 on p2.id = p1.parent_id
    left join public.project_tasks p3 on p3.id = p2.parent_id
    cross join lateral (
      select coalesce(p3.id, p2.id, p1.id, t.id) as root_id,
             coalesce(p3.name, p2.name, p1.name, t.name) as root_name,
             coalesce(p3.sort_order, p2.sort_order, p1.sort_order, t.sort_order) as root_order
    ) r
    left join public.ph_plan_tasks pt on pt.task_id = r.root_id and pt.discipline = v_disc
  ),
  raw_log as materialized (
    select row_number() over (order by h.log_date, pr.slot, tt.type_slot, pe.name)::int as row_no,
      h.log_date as work_date, pr.slot as project_slot, pr.name as project_name,
      tt.type_slot, w.name as type_name, pe.id as user_id, pe.name as pic_name,
      h.hours as hours_eff,
      (select u.to_progress from public.task_progress_updates u
        where u.task_id = h.task_id and u.user_id = h.user_id and u.log_date = h.log_date and u.status = 'approved'
        order by u.created_at desc limit 1) as progress
    from projs pr
    cross join lateral private.ph_task_hours(pr.project_id) h
    join people pe on pe.id = h.user_id
    join task_tree tt on tt.task_id = h.task_id and tt.type_slot is not null
    join wt w on w.slot = tt.type_slot
    where h.log_date <= p_ref and h.hours > 0
  ),
  day_tot as (
    select l.user_id, l.work_date, sum(l.hours_eff) as total_day, count(distinct (l.project_slot, l.type_slot)) as n_combo
    from raw_log l group by l.user_id, l.work_date
  ),
  lg as materialized (
    select l.*,
      (l.progress >= 1) as done,
      case when dt.total_day > v_hpd then 'BENTROK (overload)'
           when dt.n_combo > 1 then 'Multi-task'
           else 'OK' end as flag,
      row_number() over (partition by l.user_id, l.work_date order by l.row_no) = 1 as first_in_day,
      case when row_number() over (partition by l.user_id, l.work_date order by l.row_no) = 1 and dt.total_day > v_hpd then 1 else 0 end as bentrok_inc
    from raw_log l join day_tot dt on dt.user_id = l.user_id and dt.work_date = l.work_date
  ),
  t_rollup as materialized (
    select tt.project_slot, tt.type_slot,
      sum(tt.opening_hours) as opening_hours,
      coalesce(sum(tt.progress * tt.weight) filter (where tt.is_leaf) / nullif(sum(tt.weight) filter (where tt.is_leaf), 0), 0) as task_progress,
      bool_or(tt.is_leaf and tt.progress > 0) as has_task_progress,
      count(*) filter (where tt.parent_id is not null and tt.is_leaf)::int as sub_total,
      count(*) filter (where tt.parent_id is not null and tt.is_leaf and tt.progress >= 1)::int as sub_done
    from task_tree tt
    where tt.type_slot is not null
    group by tt.project_slot, tt.type_slot
  ),
  plan_ov as materialized (
    select pr.slot as project_slot, w.slot as type_slot,
      coalesce(pt.allocated_hours, root_t.budget_hours, 0)::numeric as alloc,
      coalesce(pt.start_date, root_t.planned_start) as plan_start,
      coalesce(pt.finish_date, root_t.planned_end) as plan_finish,
      case when pt.task_id is not null then
             case when pt.start_date is null then 'Plan Weave tanpa tanggal' else 'Plan Weave' end
           when root_t.planned_start is not null then 'Plan Tugas'
           else 'Belum dijadwalkan' end as plan_status,
      coalesce(pt.duration_days,
        case when root_t.planned_start is not null and root_t.planned_end >= root_t.planned_start
             then greatest(1, private.ph_workdays(root_t.planned_start, root_t.planned_end, v_wd)) end) as plan_days
    from projs pr
    cross join wt w
    left join public.ph_plan_tasks pt on pt.project_id = pr.project_id and pt.discipline = v_disc and pt.type_slot = w.slot
    left join lateral (
      select t.planned_start, t.planned_end, t.budget_hours
      from public.project_tasks t
      where t.id = coalesce(pt.task_id, private.ph_type_task(pr.project_id, w.slot, w.name, v_disc))
      limit 1
    ) root_t on true
  ),
  log_agg as materialized (
    select l.project_slot, l.type_slot,
      sum(l.hours_eff) as actual,
      min(l.work_date) as first_log, max(l.work_date) as last_log,
      bool_or(l.done) as is_done,
      coalesce(max(l.progress), 0) as max_progress,
      bool_or(l.progress is not null) as entered,
      max(l.work_date) filter (where l.done) as d_done,
      (array_agg(l.pic_name order by l.row_no desc))[1] as pic_last,
      count(distinct l.user_id)::int as n_pics
    from lg l
    group by l.project_slot, l.type_slot
  ),
  g as (
    select pr.slot as ps, pr.name as pn, w.slot as ts, w.name as tn,
      ov.alloc,
      coalesce(la.actual, 0) + coalesce(tr.opening_hours, 0) as act,
      la.first_log, la.last_log,
      coalesce(la.is_done, false) or (coalesce(tr.has_task_progress, false) and tr.task_progress >= 1) as is_done,
      greatest(coalesce(la.max_progress, 0), case when coalesce(tr.has_task_progress, false) then tr.task_progress else 0 end) as maxp,
      coalesce(la.entered, false) or coalesce(tr.has_task_progress, false) as entered,
      la.d_done, la.pic_last, coalesce(la.n_pics, 0) as n_pics,
      ov.plan_start, ov.plan_finish, ov.plan_status, ov.plan_days,
      coalesce(tr.sub_total, 0) as sub_total, coalesce(tr.sub_done, 0) as sub_done
    from projs pr
    cross join wt w
    join plan_ov ov on ov.project_slot = pr.slot and ov.type_slot = w.slot
    left join log_agg la on la.project_slot = pr.slot and la.type_slot = w.slot
    left join t_rollup tr on tr.project_slot = pr.slot and tr.type_slot = w.slot
  ),
  c as (
    select g.*,
      case when g.alloc = 0 then 0 else g.act / g.alloc end as k_used,
      case when g.is_done then 1::numeric else g.maxp end as u_prog,
      case when g.is_done then g.d_done end as afin
    from g
  ),
  d as (
    select c.*, c.alloc * c.u_prog as earned_,
      case when c.act = 0 or not c.entered or c.alloc = 0 then null else (c.alloc * c.u_prog) / c.act end as idx_,
      case when c.u_prog = 0 or c.act = 0 then null else c.act / c.u_prog end as eac_
    from c
  ),
  tc as materialized (
    select d.ps as project_slot, d.ts as type_slot, d.pn as project, d.tn as work_type,
      d.alloc as allocated, d.pic_last, d.n_pics, d.first_log, d.last_log,
      case when v_hpd = 0 then 0 else d.act / v_hpd end as man_days,
      d.act as actual, d.alloc - d.act as remaining, d.k_used as pct_used,
      case when d.is_done then 'Selesai' when d.act = 0 and d.u_prog = 0 then 'Belum Mulai' else 'Berjalan' end as status,
      case when d.alloc = 0 then '-' when d.k_used > 1 then 'OVER QUOTA' when d.k_used >= v_crit then 'Kritis'
           when d.k_used >= v_warn then 'Waspada' else 'Aman' end as quota_alert,
      null::text as remark, d.plan_start, d.plan_finish, d.plan_status, d.plan_days,
      null::text as mpp_task, null::numeric as mpp_pct,
      d.first_log as actual_start, d.afin as actual_finish,
      case when d.plan_start is null then '-'
           when d.first_log is null then
             case when d.is_done or d.act > 0 or d.u_prog > 0 then 'Tepat waktu'
                  when p_ref > d.plan_start then 'Terlambat ' || (p_ref - d.plan_start) || ' hr (belum mulai)'
                  else 'Belum jatuh tempo' end
           when d.first_log > d.plan_start then 'Terlambat ' || (d.first_log - d.plan_start) || ' hr'
           else 'Tepat waktu' end as status_start,
      case when d.plan_finish is null then '-'
           when d.afin is not null then case when d.afin > d.plan_finish then 'Terlambat ' || (d.afin - d.plan_finish) || ' hr' else 'Tepat waktu' end
           when d.is_done then 'Tepat waktu'
           when p_ref > d.plan_finish then 'Terlambat ' || (p_ref - d.plan_finish) || ' hr (belum selesai)'
           else 'Belum jatuh tempo' end as status_finish,
      d.u_prog as progress, d.earned_ as earned, d.idx_ as idx, d.eac_ as eac,
      case when d.eac_ is null then null else d.eac_ - d.alloc end as projection,
      case when d.alloc = 0 and d.act = 0 and d.u_prog = 0 then '-'
           when d.act = 0 then case when d.u_prog > 0 then 'Progress tanpa jam (cek log)' else 'Belum mulai' end
           when d.alloc = 0 then 'Jam tanpa allocated'
           when not d.entered then 'Progress belum diisi'
           when d.k_used < v_idx_min then 'Belum dinilai (jam < ' || private.ph_xl_pct(v_idx_min) || ')'
           when d.idx_ >= v_idx_ok then 'Sebanding'
           when d.idx_ >= v_idx_warn then 'Waspada'
           else 'Tidak sebanding' end as prog_vs_hours,
      d.entered as progress_entered,
      d.sub_total, d.sub_done
    from d
  ),
  p_agg as (
    select tc.project_slot as ps,
      sum(tc.allocated) as alloc, sum(tc.actual) as act, sum(tc.earned) as earned,
      sum(tc.progress * tc.allocated) as pa,
      avg(tc.progress) filter (where tc.allocated > 0 or tc.actual > 0 or tc.progress > 0 or tc.sub_total > 0) as prog_unweighted,
      sum(case when tc.progress_entered then tc.earned else 0 end) as ab,
      sum(case when tc.progress_entered then tc.actual else 0 end) as ac,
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
      min(tc.plan_start) as plan_start, max(tc.plan_finish) as plan_finish
    from tc group by tc.project_slot
  ),
  px as (
    select pr.slot, pr.project_id, pr.code, pr.name, pr.company, a.*,
      coalesce((select sum(l.bentrok_inc) from lg l where l.project_slot = pr.slot), 0)::int as bentrok,
      case when a.alloc > 0 then a.pa / a.alloc else coalesce(a.prog_unweighted, 0) end as prog,
      case when a.ac = 0 or a.alloc = 0 then null else a.ab / a.ac end as idx_,
      case when a.act = 0 or a.n_x < a.n_i or a.alloc = 0 then null else a.sum_x + a.alloc_no_hours end as eac_
    from projs pr join p_agg a on a.ps = pr.slot
  ),
  py as (
    select px.*,
      case when px.eac_ is null then null else px.eac_ - px.alloc end as proj,
      case when px.alloc = 0 then case when px.act > 0 then null else 0 end else px.act / px.alloc end as used,
      case when px.alloc = 0 and px.act = 0 and px.prog = 0 then '-'
           when px.act = 0 then case when px.prog > 0 then 'Progress tanpa jam (cek log)' else 'Belum mulai' end
           when px.alloc = 0 then 'Jam tanpa allocated'
           when not px.any_entered then 'Progress belum diisi'
           when px.act / px.alloc < v_idx_min then 'Belum dinilai (jam < ' || private.ph_xl_pct(v_idx_min) || ')'
           when px.idx_ is null then 'Sebanding'
           when px.idx_ >= v_idx_ok then 'Sebanding'
           when px.idx_ >= v_idx_warn then 'Waspada'
           else 'Tidak sebanding' end as pvh
    from px
  ),
  pz as (
    select py.*,
      (py.alloc > 0 and py.act > py.alloc) as a_w, py.n_over > 0 as a_x, py.pvh = 'Tidak sebanding' as a_z,
      (py.proj is not null and py.proj > py.alloc * v_overrun) as a_ac,
      py.n_kritis > 0 as a_y, py.pvh = 'Waspada' as a_aa, py.n_tidak > 0 as a_ab, py.late > 0 as a_ad, py.bentrok > 0 as a_ae,
      py.n_kosong > 0 as a_af, py.n_noalloc > 0 as a_ag
    from py
  ),
  pc as materialized (
    select pz.*,
      (pz.a_w::int + pz.a_x::int + pz.a_z::int + pz.a_ac::int) as n_kritis_alarms,
      (pz.a_y::int + pz.a_aa::int + pz.a_ab::int + pz.a_ad::int + pz.a_ae::int + pz.a_af::int + pz.a_ag::int) as n_waspada_alarms,
      case when (pz.a_w or pz.a_x or pz.a_z or pz.a_ac) then 'KRITIS'
           when (pz.a_y or pz.a_aa or pz.a_ab or pz.a_ad or pz.a_ae or pz.a_af or pz.a_ag) then 'WASPADA'
           when pz.act = 0 and pz.prog = 0 then 'Belum mulai'
           else 'ON TRACK' end as health,
      array_remove(array[
        case when pz.a_w then 'KRITIS — Over quota total (' || private.ph_xl_pct(pz.used) || ' dari allocated)' end,
        case when pz.a_x then 'KRITIS — ' || pz.n_over || ' tipe OVER QUOTA' end,
        case when pz.a_z then 'KRITIS — Progress tidak sebanding dengan jam (indeks ' || private.ph_xl_dec2(pz.idx_) || ')' end,
        case when pz.a_ac then 'KRITIS — Proyeksi overrun +' || private.ph_xl_int(pz.proj) || ' jam' end,
        case when pz.a_y then 'WASPADA — ' || pz.n_kritis || ' tipe di zona kritis' end,
        case when pz.a_aa then 'WASPADA — Indeks efisiensi waspada (' || private.ph_xl_dec2(pz.idx_) || ')' end,
        case when pz.a_ab then 'WASPADA — ' || pz.n_tidak || ' tipe progress tidak sebanding' end,
        case when pz.a_ad then 'WASPADA — ' || pz.late || ' jadwal terlambat vs plan' end,
        case when pz.a_ae then 'WASPADA — ' || pz.bentrok || ' hari bentrok (overload)' end,
        case when pz.a_af then 'WASPADA — ' || pz.n_kosong || ' tipe ada jam tapi progress belum diisi' end,
        case when pz.a_ag then 'WASPADA — ' || pz.n_noalloc || ' tipe ada jam tanpa alokasi' end
      ], null) as alarm_list
    from pz
  ),
  weeks as (select (v_week - 7 * g)::date as w from generate_series(7, 0, -1) g),
  pic_tot as (select coalesce(sum(hours_eff), 0) as total_all from lg),
  pic_stats as (
    select pe.slot, pe.id, pe.name,
      coalesce((select sum(l.hours_eff) from lg l where l.user_id = pe.id), 0) as total_hours,
      coalesce((select count(distinct l.work_date) from lg l where l.user_id = pe.id), 0)::int as work_days,
      coalesce((select sum(l.bentrok_inc) from lg l where l.user_id = pe.id), 0)::int as bentrok_days,
      coalesce((select count(distinct l.work_date) from lg l where l.user_id = pe.id and l.flag = 'Multi-task'), 0)::int as multi_days,
      coalesce((select count(distinct (l.project_slot, l.type_slot)) from lg l where l.user_id = pe.id), 0)::int as jobs,
      coalesce((select count(distinct pt.task_id) from public.ph_plan_people pp
                  join public.ph_plan_tasks pt on pt.task_id = pp.task_id
                  join projs pr on pr.project_id = pt.project_id
                 where pp.profile_id = pe.id and pt.discipline = v_disc), 0)::int as jobs_allocated,
      coalesce((select sum(l.hours_eff) from lg l where l.user_id = pe.id and l.work_date >= v_week and l.work_date <= p_ref), 0) as hours_week,
      coalesce((select sum(l.hours_eff) from lg l where l.user_id = pe.id and l.work_date >= v_month and l.work_date <= p_ref), 0) as hours_month,
      coalesce((select sum(l.bentrok_inc) from lg l where l.user_id = pe.id and l.work_date >= v_month and l.work_date <= p_ref), 0)::int as bentrok_days_month
    from people pe
  ),
  port as (
    select
      coalesce(sum(alloc), 0) as alloc,
      coalesce(sum(act), 0) as act,
      coalesce(sum(earned), 0) as earned,
      coalesce(sum(ab), 0) as ab,
      coalesce(sum(ac), 0) as ac,
      coalesce(sum(n_done), 0)::int as n_done,
      coalesce(sum(n_over + n_kritis), 0)::int as over_kritis,
      coalesce(sum(late), 0)::int as late,
      coalesce(sum(bentrok), 0)::int as bentrok,
      coalesce(sum(n_kritis_alarms + n_waspada_alarms), 0)::int as alarms,
      count(*)::int as active,
      count(*) filter (where health = 'KRITIS')::int as n_kritis,
      count(*) filter (where health = 'WASPADA')::int as n_waspada,
      count(*) filter (where health = 'ON TRACK')::int as n_on_track,
      count(*) filter (where health = 'Belum mulai')::int as n_not_started,
      case when coalesce(sum(alloc), 0) > 0 then sum(prog * alloc) / sum(alloc) else coalesce(avg(prog), 0) end as prog,
      case when coalesce(sum(ac), 0) = 0 or coalesce(sum(alloc), 0) = 0 then null else sum(ab) / sum(ac) end as idx_,
      case when coalesce(sum(act), 0) = 0 or count(*) filter (where eac_ is null and act > 0) > 0 or coalesce(sum(alloc), 0) = 0
           then null else coalesce(sum(coalesce(eac_, alloc)), 0) end as eac_,
      (select count(*)::int from tc where allocated > 0 or actual > 0 or progress > 0 or sub_total > 0) as n_types,
      coalesce((select name from pc order by
        case health when 'KRITIS' then 0 when 'WASPADA' then 1 when 'Belum mulai' then 2 else 3 end,
        (n_kritis_alarms + n_waspada_alarms) desc, late desc, act desc, slot limit 1), '-') as most_attention
    from pc
  )
  select jsonb_build_object(
    'discipline', private.ph_discipline_meta(v_disc),
    'generated_at', now(), 'timezone', 'Asia/Jakarta', 'today', v_today, 'ref_date', p_ref,
    'upload', jsonb_build_object('id', 0, 'uploaded_at', now(), 'mpp_export_date', v_mpp_date,
      'file_modified_at', null, 'native', true)
      || case when v_tv then '{}'::jsonb else jsonb_build_object('file_name', 'Weave Native (' || initcap(v_div) || ')', 'check_ok', true) end,
    'settings', jsonb_build_object('hours_per_day', v_hpd, 'warn_pct', v_warn, 'crit_pct', v_crit,
      'workdays_per_week', v_wd, 'index_ok', v_idx_ok, 'index_warn', v_idx_warn,
      'index_min_used', v_idx_min, 'overrun_pct', v_overrun, 'manual_ref_date', null),
    'portfolio', (select jsonb_build_object(
        'allocated', pt.alloc,
        'actual', pt.act,
        'pct_used', case when pt.alloc = 0 then 0 else pt.act / pt.alloc end,
        'progress', pt.prog,
        'earned', pt.earned,
        'idx', pt.idx_,
        'eac', pt.eac_,
        'projection', case when pt.eac_ is null then null else pt.eac_ - pt.alloc end,
        'n_done', pt.n_done,
        'n_types', pt.n_types,
        'over_kritis', pt.over_kritis,
        'late', pt.late,
        'bentrok', pt.bentrok,
        'alarms', pt.alarms,
        'active', pt.active,
        'n_kritis', pt.n_kritis,
        'n_waspada', pt.n_waspada,
        'n_on_track', pt.n_on_track,
        'n_not_started', pt.n_not_started,
        'most_attention', pt.most_attention
      ) from port pt),
    'work_types', (select coalesce(jsonb_agg(jsonb_build_object('slot', w.slot, 'name', w.name) order by w.slot), '[]'::jsonb) from wt w),
    'projects', (select coalesce(jsonb_agg(jsonb_build_object(
        'slot', p.slot, 'name', p.name, 'code', p.code, 'client', nullif(p.company, ''),
        'allocated', p.alloc, 'actual', p.act, 'pct_used', p.used, 'pct_used_na', (p.alloc = 0 and p.act > 0),
        'progress', p.prog, 'earned', p.earned, 'idx', p.idx_, 'eac', p.eac_, 'projection', p.proj,
        'n_done', p.n_done, 'n_over', p.n_over, 'n_kritis', p.n_kritis, 'over_kritis', p.n_over + p.n_kritis,
        'late', p.late, 'bentrok', p.bentrok, 'prog_vs_hours', p.pvh, 'health', p.health,
        'n_kritis_alarms', p.n_kritis_alarms, 'n_waspada_alarms', p.n_waspada_alarms,
        'alarms', p.n_kritis_alarms + p.n_waspada_alarms, 'alarm_list', to_jsonb(p.alarm_list),
        'plan_start', p.plan_start, 'plan_finish', p.plan_finish,
        'pics', (select coalesce(jsonb_agg(q.pic_name order by q.ord, q.pic_name), '[]'::jsonb) from (
                   select distinct on (x.pic_name) x.pic_name, x.ord from (
                     select l.pic_name, min(l.row_no) as ord from lg l where l.project_slot = p.slot group by l.pic_name
                     union all
                     select pe.name as pic_name, 1000000 + pe.slot as ord
                       from public.ph_plan_tasks pt
                       join public.ph_plan_people pp on pp.task_id = pt.task_id
                       join people pe on pe.id = pp.profile_id
                      where pt.project_id = p.project_id and pt.discipline = v_disc
                   ) x order by x.pic_name, x.ord
                 ) q),
        'types', (select coalesce(jsonb_agg(jsonb_build_object(
            'slot', t.type_slot, 'name', t.work_type, 'allocated', t.allocated, 'actual', t.actual, 'remaining', t.remaining,
            'pct_used', t.pct_used, 'man_days', t.man_days, 'pic_last', t.pic_last, 'n_pics', t.n_pics,
            'first_log', t.first_log, 'last_log', t.last_log, 'status', t.status, 'quota_alert', t.quota_alert,
            'plan_start', t.plan_start, 'plan_finish', t.plan_finish, 'plan_status', t.plan_status, 'plan_days', t.plan_days,
            'mpp_task', t.mpp_task, 'mpp_pct', t.mpp_pct, 'actual_start', t.actual_start, 'actual_finish', t.actual_finish,
            'status_start', t.status_start, 'status_finish', t.status_finish, 'progress', t.progress,
            'earned', t.earned, 'idx', t.idx, 'eac', t.eac, 'projection', t.projection, 'prog_vs_hours', t.prog_vs_hours,
            'sub_total', t.sub_total, 'sub_done', t.sub_done
          ) || case when v_tv then '{}'::jsonb else jsonb_build_object('remark', t.remark) end
          order by t.type_slot), '[]'::jsonb) from tc t where t.project_slot = p.slot)
      ) || case when v_tv then '{}'::jsonb else jsonb_build_object('project_id', p.project_id, 'project_name', p.name, 'remarks', null, 'mgmt_note', null, 'alarm_text', array_to_string(p.alarm_list, ' | ')) end
      order by p.slot), '[]'::jsonb) from pc p),
    'weeks', (select jsonb_agg(w order by w) from weeks),
    'pics', (select coalesce(jsonb_agg(jsonb_build_object(
        'slot', ps.slot, 'name', ps.name,
        'total_hours', ps.total_hours,
        'share', case when (select total_all from pic_tot) > 0 then ps.total_hours / (select total_all from pic_tot) else 0 end,
        'work_days', ps.work_days,
        'bentrok_days', ps.bentrok_days,
        'multi_days', ps.multi_days,
        'jobs', ps.jobs,
        'jobs_allocated', ps.jobs_allocated,
        'alert', case when ps.total_hours = 0 then '-'
                      when ps.bentrok_days > 0 then 'BENTROK'
                      when ps.hours_week > v_hpd * v_wd then 'Beban tinggi'
                      else 'Normal' end,
        'hours_week', ps.hours_week,
        'hours_month', ps.hours_month,
        'bentrok_days_month', ps.bentrok_days_month,
        'weeks', (select jsonb_agg(jsonb_build_object('start', w.w,
            'hours', coalesce((select sum(l.hours_eff) from lg l where l.user_id = ps.id and l.work_date >= w.w and l.work_date < w.w + 7), 0),
            'bentrok_days', coalesce((select sum(l.bentrok_inc) from lg l where l.user_id = ps.id and l.work_date >= w.w and l.work_date < w.w + 7), 0))
          order by w.w) from weeks w)
      ) order by ps.slot), '[]'::jsonb) from pic_stats ps),
    'log', case when v_tv then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('row_no', l.row_no, 'date', l.work_date, 'project_slot', l.project_slot,
        'project', l.project_name, 'type_slot', l.type_slot, 'work_type', l.type_name, 'pic', l.pic_name,
        'hours', l.hours_eff, 'hours_entered', l.hours_eff, 'progress', l.progress, 'done', l.done, 'flag', l.flag, 'note', null) order by l.work_date desc, l.row_no desc)
      from lg l), '[]'::jsonb) end
  ) into v_out;

  return case when v_tv then v_out - 'log' else v_out end;
end $$;

revoke all on function private.ph_build_native(text, date, text) from public, anon, authenticated;
notify pgrst, 'reload schema';
