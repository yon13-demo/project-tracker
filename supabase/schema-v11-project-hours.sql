-- Migration v11: Project Hours — the Project Hour Tracker workbook in Weave (PROJECT_HOURS_DASHBOARD.md).
-- Run once in the Weave Supabase project's SQL Editor (NOT the attendance project). Safe to run again.
--
-- What it does:
--   1. profile_badges — each Weave user's attendance badge number, written only by /api/attendance-sync (service key)
--      or here in the SQL Editor. Nobody can read or change it through the API, so nobody can claim a badge.
--   2. ph_access — which badges may upload the workbook and which may open the Explorer. Seeded with badge 2.
--      Weave admins manage it with ph_access_list / ph_access_set / ph_access_remove.
--   3. ph_* snapshot tables — the workbook's INPUT cells, one snapshot per upload, the last 10 kept (rollback).
--      No API access at all; everything goes through the functions below.
--   4. private.ph_calc_* — the calculations of workbook v23, giving the same numbers as Excel (§4 of the spec).
--   5. ph_upload / ph_set_current / ph_upload_page / ph_link_project — the upload page (badges with can_upload).
--      ph_explorer — the Explorer (badges with can_view or can_upload). ph_my_access — what the signed-in user may do.
--      ph_dashboard_tv — the TV page, the ONE function here the publishable (anon) key can call: project numbers and
--      PIC first names only, never notes, remarks, emails, badge numbers or who uploaded.
--
-- Until the new Weave version (which fills badges during the attendance sync) is live, give the first uploader
-- their badge here, with that person's Weave login email:
--     insert into public.profile_badges (profile_id, badge_number)
--     select id, '2' from auth.users where lower(email) = lower('<email of badge 2>')
--     on conflict (profile_id) do update set badge_number = excluded.badge_number, synced_at = now();

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- ─── 1. Badges and access ───────────────────────────────────────────────────────
create table if not exists public.profile_badges (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  badge_number text not null,
  synced_at timestamptz not null default now()
);
create index if not exists profile_badges_badge on public.profile_badges (badge_number);

create table if not exists public.ph_access (
  badge_number text primary key,
  can_upload boolean not null default false,
  can_view boolean not null default false,
  note text not null default '',
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null
);
insert into public.ph_access (badge_number, can_upload, can_view, note)
values ('2', true, true, 'Uploader pertama (1 Des 2026)') on conflict (badge_number) do nothing;

-- A workbook project name → a Weave project, remembered by name (trimmed, ignoring case).
create table if not exists public.ph_project_links (
  sheet_key text primary key,
  sheet_name text not null,
  project_id uuid not null references public.projects(id) on delete cascade,
  linked_by uuid references public.profiles(id) on delete set null,
  linked_at timestamptz not null default now()
);

-- ─── 2. Snapshot tables (one set of rows per upload) ────────────────────────────
create table if not exists public.ph_uploads (
  id bigint generated always as identity primary key,
  uploaded_at timestamptz not null default now(),
  uploaded_by uuid references public.profiles(id) on delete set null,
  file_name text not null,
  file_modified_at timestamptz,
  file_size bigint,
  mpp_export_date date,
  check_ref_date date,              -- Setup C8 as Excel last computed it: the date the workbook's own results are for
  counts jsonb not null default '{}'::jsonb,
  warnings jsonb not null default '[]'::jsonb,
  workbook_check jsonb not null default '[]'::jsonb,   -- Ringkasan D:R as cached by Excel (comparison only)
  check_result jsonb not null default '[]'::jsonb,     -- workbook vs database, per project
  is_current boolean not null default false
);
create unique index if not exists ph_uploads_one_current on public.ph_uploads (is_current) where is_current;

create table if not exists public.ph_settings (
  upload_id bigint primary key references public.ph_uploads(id) on delete cascade,
  hours_per_day numeric not null,
  warn_pct numeric not null,
  crit_pct numeric not null,
  workdays_per_week numeric not null,
  index_ok numeric not null,
  index_warn numeric not null,
  index_min_used numeric not null,
  overrun_pct numeric not null,
  manual_ref_date date,
  progress_options numeric[] not null default '{}'
);
create table if not exists public.ph_projects (
  upload_id bigint not null references public.ph_uploads(id) on delete cascade,
  slot smallint not null check (slot between 1 and 20),
  name text not null,
  mgmt_note text,
  primary key (upload_id, slot)
);
create table if not exists public.ph_work_types (
  upload_id bigint not null references public.ph_uploads(id) on delete cascade,
  slot smallint not null check (slot between 1 and 8),
  name text not null,
  primary key (upload_id, slot)
);
create table if not exists public.ph_pics (
  upload_id bigint not null references public.ph_uploads(id) on delete cascade,
  slot smallint not null check (slot between 1 and 12),
  name text not null,
  primary key (upload_id, slot)
);
create table if not exists public.ph_allocations (
  upload_id bigint not null references public.ph_uploads(id) on delete cascade,
  project_slot smallint not null check (project_slot between 1 and 20),
  type_slot smallint not null check (type_slot between 1 and 8),
  hours numeric not null default 0,
  remark text,
  primary key (upload_id, project_slot, type_slot)
);
create table if not exists public.ph_log (
  upload_id bigint not null references public.ph_uploads(id) on delete cascade,
  row_no int not null,
  work_date date,
  project text,
  work_type text,
  pic text,
  hours_entered numeric,           -- Jam (opsional); null = hours/day
  progress numeric,                -- 0..1
  done boolean not null default false,
  note text,
  primary key (upload_id, row_no)
);
create table if not exists public.ph_mpp_tasks (
  upload_id bigint not null references public.ph_uploads(id) on delete cascade,
  row_no int not null,
  uid bigint not null,
  wbs text,
  name text,
  start_date date,
  finish_date date,
  pct_complete numeric,
  dates_ok boolean not null default true,
  primary key (upload_id, row_no)
);
create index if not exists ph_mpp_tasks_uid on public.ph_mpp_tasks (upload_id, uid, row_no);
create table if not exists public.ph_mpp_map (
  upload_id bigint not null references public.ph_uploads(id) on delete cascade,
  project_slot smallint not null check (project_slot between 1 and 20),
  type_slot smallint not null check (type_slot between 1 and 8),
  rule text,
  uid1 bigint,
  uid2 bigint,
  uid3 bigint,
  manual_start date,
  manual_finish date,
  primary key (upload_id, project_slot, type_slot)
);

alter table public.profile_badges enable row level security;
alter table public.ph_access enable row level security;
alter table public.ph_project_links enable row level security;
alter table public.ph_uploads enable row level security;
alter table public.ph_settings enable row level security;
alter table public.ph_projects enable row level security;
alter table public.ph_work_types enable row level security;
alter table public.ph_pics enable row level security;
alter table public.ph_allocations enable row level security;
alter table public.ph_log enable row level security;
alter table public.ph_mpp_tasks enable row level security;
alter table public.ph_mpp_map enable row level security;
-- No policies on purpose, and no table privileges: the API roles get a permission error, not an empty list.
revoke all on public.profile_badges, public.ph_access, public.ph_project_links, public.ph_uploads, public.ph_settings,
  public.ph_projects, public.ph_work_types, public.ph_pics, public.ph_allocations, public.ph_log, public.ph_mpp_tasks,
  public.ph_mpp_map from public, anon, authenticated;
revoke all on sequence public.ph_uploads_id_seq from public, anon, authenticated;
grant select, insert, update, delete on public.profile_badges to service_role;   -- the attendance sync

-- ─── 3. Small helpers ───────────────────────────────────────────────────────────
-- Names are matched trimmed and ignoring case (Excel's SUMIFS ignores case; trimming is extra).
-- No SET clause on these two on purpose: Postgres inlines a plain SQL function (tens of thousands of calls per
-- dashboard), and a SET clause prevents that. They call only pg_catalog built-ins, named in full.
create or replace function private.ph_key(t text) returns text language sql immutable parallel safe as $$
  select nullif(pg_catalog.lower(pg_catalog.btrim(t)), '');
$$;
-- Badge numbers: "0002" and "2" are the same badge.
create or replace function private.ph_badge_key(t text) returns text language sql immutable parallel safe as $$
  select case when pg_catalog.btrim(t) operator(pg_catalog.~) '^[0-9]+$'
              then coalesce(nullif(pg_catalog.ltrim(pg_catalog.btrim(t), '0'), ''), '0')
              else nullif(pg_catalog.upper(pg_catalog.btrim(t)), '') end;
$$;
-- Excel TEXT() formats used in the alarm words: "#,##0", "0%" and "0.00" (round half away from zero).
create or replace function private.ph_xl_int(x numeric) returns text language sql immutable set search_path = '' as $$
  select to_char(round(x), 'FM999,999,999,990');
$$;
create or replace function private.ph_xl_pct(x numeric) returns text language sql immutable set search_path = '' as $$
  select to_char(round(x * 100), 'FM999999999990') || '%';
$$;
create or replace function private.ph_xl_dec2(x numeric) returns text language sql immutable set search_path = '' as $$
  select to_char(round(x, 2), 'FM999999999990.00');
$$;
-- The same value? '-', '' and null all mean "nothing"; numbers within 1e-9 (Excel works in binary floating point).
create or replace function private.ph_same(a jsonb, e jsonb) returns boolean language sql immutable set search_path = '' as $$
  select case
    when e is null or e = 'null'::jsonb or e = '"-"'::jsonb or e = '""'::jsonb
      then a is null or a = 'null'::jsonb or a = '"-"'::jsonb or a = '""'::jsonb
    when jsonb_typeof(e) = 'number' and jsonb_typeof(a) = 'number'
      then abs((a #>> '{}')::numeric - (e #>> '{}')::numeric) <= 1e-9 * greatest(1, abs((e #>> '{}')::numeric))
    else (a #>> '{}') is not distinct from (e #>> '{}')
  end;
$$;

create or replace function private.ph_badge() returns text language sql stable set search_path = '' as $$
  select b.badge_number from public.profile_badges b where b.profile_id = auth.uid();
$$;
-- p_kind 'upload' or 'view'; uploaders can view too.
create or replace function private.ph_can(p_kind text) returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.profile_badges b
    join public.ph_access a on private.ph_badge_key(a.badge_number) = private.ph_badge_key(b.badge_number)
    where b.profile_id = auth.uid()
      and case p_kind when 'upload' then a.can_upload when 'view' then a.can_view or a.can_upload else false end
  );
$$;
create or replace function private.ph_current() returns bigint language sql stable set search_path = '' as $$
  select id from public.ph_uploads where is_current;
$$;
-- Reference date = Setup C7 if filled, otherwise today in Asia/Jakarta.
create or replace function private.ph_ref_date(p_upload bigint) returns date language sql stable set search_path = '' as $$
  select coalesce((select s.manual_ref_date from public.ph_settings s where s.upload_id = p_upload), (now() at time zone 'Asia/Jakarta')::date);
$$;

-- ─── 4. The workbook's calculations ─────────────────────────────────────────────
drop function if exists private.ph_calc_log(bigint);
drop function if exists private.ph_plan(bigint);
drop function if exists private.ph_calc_types(bigint, date);
drop function if exists private.ph_calc_projects(bigint, date);
drop function if exists private.ph_calc_pics(bigint, date);
drop function if exists private.ph_link(text);

-- Log Harian I:O, one row per log row.
create function private.ph_calc_log(p_upload bigint)
returns table (row_no int, work_date date, project text, work_type text, pic text, project_key text, type_key text, pic_key text,
  project_name text, type_name text, pic_name text, hours_entered numeric, progress numeric, done boolean, note text,
  hours_eff numeric, pic_day_total numeric, other_tasks int, flag text, first_of_day boolean, bentrok_day int, multi_day int)
language sql stable rows 500 set search_path = '' set jit = off as $$
  with s as (select hours_per_day as hpd from public.ph_settings where upload_id = p_upload),
  l as (
    select l.*, private.ph_key(l.project) as pk, private.ph_key(l.work_type) as tk, private.ph_key(l.pic) as ck
    from public.ph_log l where l.upload_id = p_upload
  ),
  e as (
    -- I: Jam if filled, else hours/day — only when date, project and type are filled.
    select l.*, case when l.work_date is null or l.pk is null or l.tk is null then 0 else coalesce(l.hours_entered, (select hpd from s)) end as he
    from l
  ),
  w as (
    select e.*,
      -- J: the PIC's total that day.
      case when e.work_date is not null and e.ck is not null then sum(e.he) over (partition by e.work_date, e.ck) end as total,
      -- K: the PIC's other entries that day. COUNTIFS with an empty criteria cell matches nothing, so a row without
      -- project or type subtracts 0.
      case when e.work_date is not null and e.ck is not null then
        (count(*) over (partition by e.work_date, e.ck))::int
        - case when e.pk is null or e.tk is null then 0 else (count(*) over (partition by e.work_date, e.ck, e.pk, e.tk))::int end
      end as other,
      -- M: the PIC's first row that day (in sheet order).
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

-- MPP Mapping J:O: Plan Start / Plan Finish per project × work type from the MS Project export.
create function private.ph_plan(p_upload bigint)
returns table (project_slot int, type_slot int, rule_idx int, plan_start date, plan_finish date, plan_days int,
  mpp_task text, mpp_pct numeric, plan_status text)
language sql stable rows 160 set search_path = '' set jit = off as $$
  with t as (   -- a duplicated UID: the first row wins (MATCH)
    select distinct on (uid) uid, name, start_date, finish_date, pct_complete, dates_ok
    from public.ph_mpp_tasks where upload_id = p_upload order by uid, row_no
  ),
  x as (
    select m.project_slot, m.type_slot, m.uid1, m.uid2, m.uid3, m.manual_start, m.manual_finish,
      coalesce(array_position(array['task', 'paruh 1', 'paruh 2', 'rentang', 'manual', 'kosong'], private.ph_key(m.rule)), 6) as idx,
      t1.uid is not null as f1, t2.uid is not null as f2, t3.uid is not null as f3,
      t1.name as n1, t1.pct_complete as p1,
      t1.start_date as s1, t1.finish_date as e1, t1.dates_ok as ok1,
      t2.start_date as s2, t2.finish_date as e2, t2.dates_ok as ok2,
      t3.start_date as s3, t3.finish_date as e3, t3.dates_ok as ok3
    from public.ph_mpp_map m
    left join t t1 on t1.uid = m.uid1
    left join t t2 on t2.uid = m.uid2
    left join t t3 on t3.uid = m.uid3
    where m.upload_id = p_upload
  ),
  y as (
    select x.*,
      (x.uid1 is not null and not x.f1) or (x.uid2 is not null and not x.f2) or (x.uid3 is not null and not x.f3) as nf,
      (x.f1 and not x.ok1) or (x.f2 and not x.ok2) or (x.f3 and not x.ok3) as unreadable,
      ceil(((x.e1 - x.s1) + 1)::numeric / 2)::int as half
    from x
  ),
  z as (
    select y.*,
      case when idx = 6 then null when idx = 5 then manual_start when nf or unreadable or uid1 is null then null
           else case idx when 1 then s1 when 2 then s1 when 3 then s1 + half when 4 then least(s1, s2, s3) end end as ps,
      case when idx = 6 then null when idx = 5 then manual_finish when nf or unreadable or uid1 is null then null
           else case idx when 1 then e1 when 2 then s1 + half - 1 when 3 then e1 when 4 then greatest(e1, e2, e3) end end as pf
    from y
  )
  select z.project_slot::int, z.type_slot::int, z.idx::int, z.ps, z.pf,
    case when z.ps is not null and z.pf is not null then (z.pf - z.ps + 1)::int end,
    case when z.uid1 is null then null when not z.f1 then '—'
         else coalesce(z.n1, '') || case when z.idx = 4 and num_nonnulls(z.uid1, z.uid2, z.uid3) > 1
                                        then ' (+' || (num_nonnulls(z.uid1, z.uid2, z.uid3) - 1) || ' UID)' else '' end end,
    case when z.uid1 is null or z.idx >= 5 or not z.f1 then null else coalesce(z.p1, 0) end,
    case when z.idx = 6 then 'Kosong'
         when z.idx = 5 then case when z.manual_start is null or z.manual_finish is null then 'Manual — tanggal belum lengkap'
                                  when z.manual_finish < z.manual_start then 'Finish < Start' else 'OK (manual)' end
         when z.uid1 is null then 'UID 1 belum diisi'
         when z.nf then 'UID tidak ada di MPP Data'
         when z.unreadable then 'Tanggal MPP tidak terbaca'
         when z.pf < z.ps then 'Finish < Start'
         else 'OK' end
  from z order by z.project_slot, z.type_slot;
$$;

-- Project sheets C:AA, rows 10–17: one row per project × work type.
create function private.ph_calc_types(p_upload bigint, p_ref date)
returns table (project_slot int, type_slot int, project text, work_type text, allocated numeric, pic_last text, n_pics int,
  first_log date, last_log date, man_days numeric, actual numeric, remaining numeric, pct_used numeric, status text,
  quota_alert text, remark text, plan_start date, plan_finish date, plan_status text, plan_days int, mpp_task text, mpp_pct numeric,
  actual_start date, actual_finish date, status_start text, status_finish text, progress numeric, earned numeric,
  idx numeric, eac numeric, projection numeric, prog_vs_hours text, progress_entered boolean)
language sql stable rows 160 set search_path = '' set jit = off as $$
  with s as (select * from public.ph_settings where upload_id = p_upload),
  pics as (select slot, name, private.ph_key(name) as k from public.ph_pics where upload_id = p_upload),
  lg as (select * from private.ph_calc_log(p_upload)),
  agg as (
    select l.project_key, l.type_key,
      sum(l.hours_eff) as actual,
      min(l.work_date) as first_log, max(l.work_date) as last_log,
      bool_or(l.done or l.progress = 1) as is_done,                               -- Selesai? = Ya, or Progress 100%
      coalesce(max(l.progress), 0) as max_progress,
      bool_or(l.progress is not null or l.done) as entered,                       -- AA: progress filled in
      max(l.work_date) filter (where l.done) as d_ya,
      max(l.work_date) filter (where l.progress = 1) as d_100,
      (array_agg(l.pic_name order by l.row_no desc) filter (where l.pic_key is not null))[1] as pic_last,
      array_agg(distinct l.pic_key) filter (where l.pic_key is not null) as pic_keys
    from lg l where l.project_key is not null and l.type_key is not null
    group by l.project_key, l.type_key
  ),
  g as (
    select p.slot as ps, p.name as pn, t.slot as ts, t.name as tn, coalesce(a.hours, 0) as alloc, a.remark,
      coalesce(ag.actual, 0) as act, ag.first_log, ag.last_log, coalesce(ag.is_done, false) as is_done,
      coalesce(ag.max_progress, 0) as maxp, coalesce(ag.entered, false) as entered, ag.d_ya, ag.d_100, ag.pic_last,
      coalesce((select count(*) from pics where pics.k = any(ag.pic_keys)), 0)::int as n_pics,   -- E: Setup PICs who logged here
      pl.plan_start, pl.plan_finish, pl.plan_status, pl.plan_days, pl.mpp_task, pl.mpp_pct
    from public.ph_projects p
    cross join public.ph_work_types t
    left join public.ph_allocations a on a.upload_id = p_upload and a.project_slot = p.slot and a.type_slot = t.slot
    left join agg ag on ag.project_key = private.ph_key(p.name) and ag.type_key = private.ph_key(t.name)
    left join private.ph_plan(p_upload) pl on pl.project_slot = p.slot and pl.type_slot = t.slot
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

-- Ringkasan Project D:AL, rows 11–30: one row per project slot, with HEALTH and the Poin Alarm words.
create function private.ph_calc_projects(p_upload bigint, p_ref date)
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
      -- all 8 types (the workbook's Remark column skips FAT, row 16)
      string_agg(case when tc.remark is not null then tc.work_type || ': ' || tc.remark end, E'\n' order by tc.type_slot) as remarks,
      min(tc.plan_start) as plan_start, max(tc.plan_finish) as plan_finish
    from tc group by tc.project_slot
  ),
  x as (
    select p.slot, p.name, p.mgmt_note, a.*,
      exists (select 1 from lg where lg.project_key = private.ph_key(p.name) and (lg.progress is not null or lg.done)) as entered,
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
           when x.idx_ is null then 'Sebanding'      -- Excel: the index is "-" (text), and text >= a number is TRUE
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

-- Monitoring PIC B:J, rows 29–40: one row per PIC in Setup.
create function private.ph_calc_pics(p_upload bigint, p_ref date)
returns table (slot int, name text, total_hours numeric, share numeric, work_days int, bentrok_days int, multi_days int,
  jobs int, jobs_allocated numeric, alert text)
language sql stable rows 12 set search_path = '' set jit = off as $$
  with pics as (select slot, name, private.ph_key(name) as k from public.ph_pics where upload_id = p_upload),
  lg as (select * from private.ph_calc_log(p_upload)),
  tc as (select private.ph_key(pic_last) as k, allocated from private.ph_calc_types(p_upload, p_ref) where pic_last is not null),
  b as (
    select pics.slot, pics.name,
      coalesce((select sum(lg.hours_eff) from lg where lg.pic_key = pics.k), 0) as total,
      (select count(*) from lg where lg.pic_key = pics.k and lg.first_of_day)::int as days,
      coalesce((select sum(lg.bentrok_day) from lg where lg.pic_key = pics.k), 0)::int as bdays,
      coalesce((select sum(lg.multi_day) from lg where lg.pic_key = pics.k), 0)::int as mdays,
      (select count(*) from tc where tc.k = pics.k)::int as jobs,            -- all 8 types (the workbook's list skips FAT)
      coalesce((select sum(tc.allocated) from tc where tc.k = pics.k), 0) as jalloc
    from pics
  )
  select b.slot::int, b.name, b.total,
    case when (select sum(total) from b) = 0 then 0 else b.total / (select sum(total) from b) end,
    b.days, b.bdays, b.mdays, b.jobs, b.jalloc,
    case when b.total = 0 then '-' when b.bdays > 0 then 'BENTROK'
         when b.total > 1.25 * coalesce((select avg(total) from b where total > 0), 0) then 'Beban tinggi'
         else 'Normal' end
  from b order by b.slot;
$$;

-- Ringkasan row 31 and the KPI row above the table.
create or replace function private.ph_calc_portfolio(p_upload bigint, p_ref date) returns jsonb
language sql stable set search_path = '' set jit = off as $$
  with p as (select * from private.ph_calc_projects(p_upload, p_ref))
  select jsonb_build_object(
    'allocated', sum(allocated), 'actual', sum(actual),
    'pct_used', case when sum(allocated) = 0 then 0 else sum(actual) / sum(allocated) end,
    'progress', case when sum(allocated) = 0 then 0 else sum(progress * allocated) / sum(allocated) end,
    'earned', sum(earned),
    'idx', case when sum(actual_entered) = 0 then null else sum(earned_entered) / sum(actual_entered) end,
    'eac', case when count(*) filter (where eac is not null) < count(*) filter (where actual > 0) then null
                else coalesce(sum(eac), 0) + sum(case when actual = 0 then allocated else 0 end) end,
    'projection', case when count(*) filter (where eac is not null) < count(*) filter (where actual > 0) then null
                else coalesce(sum(eac), 0) + sum(case when actual = 0 then allocated else 0 end) - sum(allocated) end,
    'n_done', sum(n_done), 'n_types', 8 * count(*) filter (where active),
    'over_kritis', sum(over_kritis), 'late', sum(late), 'bentrok', sum(bentrok), 'alarms', sum(alarms),
    'active', count(*) filter (where active),
    'n_kritis', count(*) filter (where health = 'KRITIS'), 'n_waspada', count(*) filter (where health = 'WASPADA'),
    'n_on_track', count(*) filter (where health = 'ON TRACK'), 'n_not_started', count(*) filter (where health = 'Belum mulai'),
    'most_attention', coalesce((select x.name from p x where x.alarms > 0 order by x.alarms desc, x.slot limit 1), '-')
  ) from p;
$$;

-- The workbook's own Ringkasan results next to the database's, per project (the upload page's check table).
create or replace function private.ph_check(p_upload bigint) returns jsonb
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

-- The Weave project a workbook project belongs to: the remembered link, else "<code> - <name>" (Weave's Log Harian
-- export names projects that way, so those link by themselves).
create or replace function private.ph_link(p_name text) returns table (project_id uuid, project_code text, project_name text, company text)
language sql stable rows 1 set search_path = '' as $$
  select pr.id, pr.project_code, pr.name, pr.company from public.ph_project_links l join public.projects pr on pr.id = l.project_id
  where l.sheet_key = private.ph_key(p_name)
  union all
  select pr.id, pr.project_code, pr.name, pr.company from public.projects pr
  where not exists (select 1 from public.ph_project_links l where l.sheet_key = private.ph_key(p_name))
    and position(' - ' in p_name) > 0 and lower(pr.project_code) = lower(btrim(split_part(p_name, ' - ', 1)))
  limit 1;
$$;

-- What the readers get. p_mode 'tv' leaves out everything private: notes, remarks, the log, who uploaded.
create or replace function private.ph_build(p_upload bigint, p_ref date, p_mode text) returns jsonb
language plpgsql stable set search_path = '' set jit = off as $$
declare
  v_tv boolean := p_mode = 'tv';
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_week date := p_ref - (extract(isodow from p_ref)::int - 1);       -- Monday of the reference week
  v_month date := date_trunc('month', p_ref)::date;
  j jsonb;
begin
  if p_upload is null then
    return jsonb_build_object('generated_at', now(), 'timezone', 'Asia/Jakarta', 'today', v_today, 'ref_date', p_ref,
      'upload', null, 'settings', null, 'portfolio', null, 'work_types', '[]'::jsonb, 'projects', '[]'::jsonb,
      'pics', '[]'::jsonb, 'weeks', '[]'::jsonb, 'log', '[]'::jsonb);
  end if;

  with tc as materialized (select * from private.ph_calc_types(p_upload, p_ref)),
  pc as materialized (select * from private.ph_calc_projects(p_upload, p_ref)),
  lg as materialized (select * from private.ph_calc_log(p_upload)),
  pics as materialized (select * from private.ph_calc_pics(p_upload, p_ref)),
  weeks as (select (v_week - 7 * g)::date as w from generate_series(7, 0, -1) g)
  select jsonb_build_object(
    'generated_at', now(), 'timezone', 'Asia/Jakarta', 'today', v_today, 'ref_date', p_ref,
    'upload', (select jsonb_build_object('id', u.id, 'uploaded_at', u.uploaded_at, 'mpp_export_date', u.mpp_export_date,
                 'file_modified_at', u.file_modified_at)
               || case when v_tv then '{}'::jsonb else jsonb_build_object('file_name', u.file_name, 'counts', u.counts,
                    'uploaded_by', (select pr.full_name from public.profiles pr where pr.id = u.uploaded_by),
                    'check_ok', not jsonb_path_exists(u.check_result, '$[*] ? (@.ok == false)')) end
               from public.ph_uploads u where u.id = p_upload),
    'settings', (select jsonb_build_object('hours_per_day', s.hours_per_day, 'warn_pct', s.warn_pct, 'crit_pct', s.crit_pct,
                   'workdays_per_week', s.workdays_per_week, 'index_ok', s.index_ok, 'index_warn', s.index_warn,
                   'index_min_used', s.index_min_used, 'overrun_pct', s.overrun_pct, 'manual_ref_date', s.manual_ref_date)
                 from public.ph_settings s where s.upload_id = p_upload),
    'portfolio', private.ph_calc_portfolio(p_upload, p_ref),
    'work_types', (select coalesce(jsonb_agg(jsonb_build_object('slot', t.slot, 'name', t.name) order by t.slot), '[]'::jsonb)
                   from public.ph_work_types t where t.upload_id = p_upload),
    'weeks', (select jsonb_agg(w order by w) from weeks),
    'projects', (select coalesce(jsonb_agg(jsonb_build_object(
        'slot', pc.slot, 'name', pc.name, 'code', lk.project_code, 'client', nullif(lk.company, ''),
        'health', pc.health, 'alarms', pc.alarms, 'n_kritis_alarms', pc.n_kritis_alarms, 'n_waspada_alarms', pc.n_waspada_alarms,
        'alarm_list', to_jsonb(pc.alarm_list), 'allocated', pc.allocated, 'actual', pc.actual, 'pct_used', pc.pct_used,
        'progress', pc.progress, 'earned', pc.earned, 'idx', pc.idx, 'eac', pc.eac, 'projection', pc.projection,
        'n_done', pc.n_done, 'n_over', pc.n_over, 'n_kritis', pc.n_kritis, 'late', pc.late, 'bentrok', pc.bentrok,
        'prog_vs_hours', pc.prog_vs_hours, 'plan_start', pc.plan_start, 'plan_finish', pc.plan_finish,
        'pics', (select coalesce(jsonb_agg(x.pic_name order by x.first), '[]'::jsonb) from (
                   select lg.pic_name, min(lg.row_no) as first from lg
                   where lg.project_key = private.ph_key(pc.name) and lg.pic_key is not null group by lg.pic_name) x),
        'types', (select coalesce(jsonb_agg(jsonb_build_object(
            'slot', tc.type_slot, 'name', tc.work_type, 'allocated', tc.allocated, 'actual', tc.actual, 'remaining', tc.remaining,
            'pct_used', tc.pct_used, 'status', tc.status, 'quota_alert', tc.quota_alert, 'progress', tc.progress, 'earned', tc.earned,
            'idx', tc.idx, 'eac', tc.eac, 'projection', tc.projection, 'prog_vs_hours', tc.prog_vs_hours, 'pic_last', tc.pic_last,
            'n_pics', tc.n_pics, 'man_days', tc.man_days, 'first_log', tc.first_log, 'last_log', tc.last_log,
            'plan_start', tc.plan_start, 'plan_finish', tc.plan_finish, 'plan_status', tc.plan_status, 'mpp_task', tc.mpp_task,
            'mpp_pct', tc.mpp_pct, 'actual_start', tc.actual_start, 'actual_finish', tc.actual_finish,
            'status_start', tc.status_start, 'status_finish', tc.status_finish)
            || case when v_tv then '{}'::jsonb else jsonb_build_object('remark', tc.remark) end
          order by tc.type_slot), '[]'::jsonb) from tc where tc.project_slot = pc.slot))
        || case when v_tv then '{}'::jsonb else jsonb_build_object('remarks', pc.remarks, 'mgmt_note', pc.mgmt_note,
             'project_id', lk.project_id, 'project_name', lk.project_name, 'alarm_text', pc.alarm_text) end
        order by pc.slot), '[]'::jsonb)
      from pc left join lateral private.ph_link(pc.name) lk on true where pc.active),
    'pics', (select coalesce(jsonb_agg(jsonb_build_object(
        'slot', c.slot, 'name', c.name, 'total_hours', c.total_hours, 'share', c.share, 'work_days', c.work_days,
        'bentrok_days', c.bentrok_days, 'multi_days', c.multi_days, 'jobs', c.jobs, 'jobs_allocated', c.jobs_allocated, 'alert', c.alert,
        'hours_week', (select coalesce(sum(lg.hours_eff), 0) from lg where lg.pic_key = private.ph_key(c.name) and lg.work_date between v_week and v_week + 6),
        'hours_month', (select coalesce(sum(lg.hours_eff), 0) from lg where lg.pic_key = private.ph_key(c.name) and date_trunc('month', lg.work_date) = v_month),
        'bentrok_days_month', (select count(*) from lg where lg.pic_key = private.ph_key(c.name) and lg.bentrok_day = 1 and date_trunc('month', lg.work_date) = v_month),
        'weeks', (select jsonb_agg(jsonb_build_object('start', weeks.w,
                    'hours', (select coalesce(sum(lg.hours_eff), 0) from lg where lg.pic_key = private.ph_key(c.name) and lg.work_date >= weeks.w and lg.work_date < weeks.w + 7),
                    'bentrok_days', (select count(*) from lg where lg.pic_key = private.ph_key(c.name) and lg.bentrok_day = 1 and lg.work_date >= weeks.w and lg.work_date < weeks.w + 7))
                  order by weeks.w) from weeks)) order by c.slot), '[]'::jsonb)
      from pics c),
    'log', case when v_tv then null else (select coalesce(jsonb_agg(jsonb_build_object(
        'row_no', lg.row_no, 'date', lg.work_date, 'project', lg.project_name, 'work_type', lg.type_name, 'pic', lg.pic_name,
        'hours', lg.hours_eff, 'hours_entered', lg.hours_entered, 'progress', lg.progress, 'done', lg.done, 'note', lg.note,
        'flag', lg.flag) order by lg.row_no), '[]'::jsonb) from lg) end
  ) into j;
  return case when v_tv then j - 'log' else j end;
end $$;

revoke all on all functions in schema private from public, anon, authenticated;

-- ─── 5. What the app calls ──────────────────────────────────────────────────────
create or replace function public.ph_my_access() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('badge_known', private.ph_badge() is not null, 'can_upload', private.ph_can('upload'),
    'can_view', private.ph_can('view'), 'is_admin', public.is_admin());
$$;

create or replace function public.ph_upload(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' set jit = off as $$
declare
  v_id bigint;
  v_bad text;
  v_counts jsonb;
  v_check jsonb;
  v_ref date;
begin
  if not private.ph_can('upload') then
    raise exception 'Upload belum diizinkan untuk badge Anda.' using errcode = '42501';
  end if;
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'Data upload harus berupa objek JSON.' using errcode = '22023';
  end if;
  if octet_length(p::text) > 5000000 then
    raise exception 'Data upload terlalu besar (maks 5 MB).' using errcode = '22023';
  end if;
  if coalesce(p ->> 'version', '') <> '1' then
    raise exception 'Versi data upload tidak dikenal (%). Muat ulang halaman upload.', coalesce(p ->> 'version', 'kosong') using errcode = '22023';
  end if;
  if jsonb_typeof(p -> 'settings') is distinct from 'object' or jsonb_typeof(p -> 'log') is distinct from 'array'
     or jsonb_typeof(p -> 'mpp') is distinct from 'object' or jsonb_typeof(p -> 'mpp_map') is distinct from 'array' then
    raise exception 'Data upload tidak lengkap.' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p -> 'work_types', '[]')) <> 8 or exists (select 1 from jsonb_array_elements(p -> 'work_types') x where private.ph_key(x ->> 'name') is null) then
    raise exception 'Setup harus berisi 8 tipe pekerjaan.' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p -> 'projects', '[]')) <> 20 then
    raise exception 'Setup harus berisi 20 baris project.' using errcode = '22023';
  end if;
  if jsonb_array_length(p -> 'log') > 2000 or jsonb_array_length(coalesce(p #> '{mpp,tasks}', '[]')) > 3000 then
    raise exception 'Terlalu banyak baris (Log Harian maks 2.000, MPP Data maks 3.000).' using errcode = '22023';
  end if;
  if coalesce((p #>> '{settings,hours_per_day}')::numeric, 0) <= 0 then
    raise exception 'Setup C4 (Jam kerja per hari) harus lebih dari 0.' using errcode = '22023';
  end if;
  select string_agg(format('"%s" (baris %s)', l ->> 'project', l ->> 'row_no'), ', ') into v_bad
  from jsonb_array_elements(p -> 'log') l
  where private.ph_key(l ->> 'project') is not null
    and private.ph_key(l ->> 'project') not in (select private.ph_key(x ->> 'name') from jsonb_array_elements(p -> 'projects') x where private.ph_key(x ->> 'name') is not null);
  if v_bad is not null then
    raise exception 'Project di Log Harian tidak ada di Setup: %', v_bad using errcode = '22023';
  end if;
  select string_agg(format('"%s" (baris %s)', l ->> 'work_type', l ->> 'row_no'), ', ') into v_bad
  from jsonb_array_elements(p -> 'log') l
  where private.ph_key(l ->> 'work_type') is not null
    and private.ph_key(l ->> 'work_type') not in (select private.ph_key(x ->> 'name') from jsonb_array_elements(p -> 'work_types') x);
  if v_bad is not null then
    raise exception 'Tipe pekerjaan di Log Harian tidak ada di Setup: %', v_bad using errcode = '22023';
  end if;

  insert into public.ph_uploads (uploaded_by, file_name, file_modified_at, file_size, mpp_export_date, check_ref_date, warnings, workbook_check)
  values (auth.uid(), left(coalesce(nullif(p #>> '{file,name}', ''), 'workbook.xlsx'), 255), (p #>> '{file,modified_at}')::timestamptz,
          (p #>> '{file,size}')::bigint, (p #>> '{mpp,export_date}')::date, (p ->> 'check_ref_date')::date,
          coalesce(p -> 'warnings', '[]'::jsonb), coalesce(p -> 'workbook_check', '[]'::jsonb))
  returning id into v_id;

  insert into public.ph_settings (upload_id, hours_per_day, warn_pct, crit_pct, workdays_per_week, index_ok, index_warn,
    index_min_used, overrun_pct, manual_ref_date, progress_options)
  select v_id, (s ->> 'hours_per_day')::numeric, (s ->> 'warn_pct')::numeric, (s ->> 'crit_pct')::numeric,
    coalesce((s ->> 'workdays_per_week')::numeric, 5), (s ->> 'index_ok')::numeric, (s ->> 'index_warn')::numeric,
    (s ->> 'index_min_used')::numeric, (s ->> 'overrun_pct')::numeric, (s ->> 'manual_ref_date')::date,
    coalesce((select array_agg(x::numeric) from jsonb_array_elements_text(coalesce(s -> 'progress_options', '[]')) x), '{}')
  from (select p -> 'settings' as s) q;

  insert into public.ph_work_types (upload_id, slot, name)
  select v_id, (x ->> 'slot')::smallint, btrim(x ->> 'name') from jsonb_array_elements(p -> 'work_types') x;
  insert into public.ph_pics (upload_id, slot, name)
  select v_id, (x ->> 'slot')::smallint, btrim(x ->> 'name') from jsonb_array_elements(coalesce(p -> 'pics', '[]')) x
  where private.ph_key(x ->> 'name') is not null;
  insert into public.ph_projects (upload_id, slot, name, mgmt_note)
  select v_id, (x ->> 'slot')::smallint, coalesce(btrim(x ->> 'name'), ''), nullif(btrim(x ->> 'mgmt_note'), '')
  from jsonb_array_elements(p -> 'projects') x;
  insert into public.ph_allocations (upload_id, project_slot, type_slot, hours, remark)
  select v_id, (x ->> 'project_slot')::smallint, (x ->> 'type_slot')::smallint, coalesce((x ->> 'hours')::numeric, 0), nullif(btrim(x ->> 'remark'), '')
  from jsonb_array_elements(coalesce(p -> 'allocations', '[]')) x;
  insert into public.ph_log (upload_id, row_no, work_date, project, work_type, pic, hours_entered, progress, done, note)
  select v_id, (x ->> 'row_no')::int, (x ->> 'work_date')::date, x ->> 'project', x ->> 'work_type', x ->> 'pic',
    (x ->> 'hours')::numeric, (x ->> 'progress')::numeric, coalesce((x ->> 'done')::boolean, false), nullif(btrim(x ->> 'note'), '')
  from jsonb_array_elements(p -> 'log') x;
  insert into public.ph_mpp_tasks (upload_id, row_no, uid, wbs, name, start_date, finish_date, pct_complete, dates_ok)
  select v_id, (x ->> 'row_no')::int, (x ->> 'uid')::bigint, x ->> 'wbs', x ->> 'name', (x ->> 'start')::date, (x ->> 'finish')::date,
    (x ->> 'pct')::numeric, coalesce((x ->> 'dates_ok')::boolean, (x ->> 'start') is not null and (x ->> 'finish') is not null)
  from jsonb_array_elements(coalesce(p #> '{mpp,tasks}', '[]')) x;
  insert into public.ph_mpp_map (upload_id, project_slot, type_slot, rule, uid1, uid2, uid3, manual_start, manual_finish)
  select v_id, (x ->> 'project_slot')::smallint, (x ->> 'type_slot')::smallint, nullif(btrim(x ->> 'rule'), ''),
    (x ->> 'uid1')::bigint, (x ->> 'uid2')::bigint, (x ->> 'uid3')::bigint, (x ->> 'manual_start')::date, (x ->> 'manual_finish')::date
  from jsonb_array_elements(p -> 'mpp_map') x;

  update public.ph_uploads set is_current = false where is_current and id <> v_id;
  update public.ph_uploads set is_current = true where id = v_id;
  delete from public.ph_uploads where not is_current and id not in (select id from public.ph_uploads order by id desc limit 10);

  v_ref := private.ph_ref_date(v_id);
  select jsonb_build_object(
    'log_rows', (select count(*) from public.ph_log where upload_id = v_id),
    'projects', (select count(*) from public.ph_projects where upload_id = v_id),
    'active_projects', (select count(*) from private.ph_calc_projects(v_id, v_ref) where active),
    'pics', (select count(*) from public.ph_pics where upload_id = v_id),
    'mpp_tasks', (select count(*) from public.ph_mpp_tasks where upload_id = v_id),
    'mapping_rows', (select count(*) from private.ph_plan(v_id) pl join private.ph_calc_projects(v_id, v_ref) pc on pc.slot = pl.project_slot
                     where pc.active and pl.rule_idx <> 6),
    'mapping_ok', (select count(*) from private.ph_plan(v_id) pl join private.ph_calc_projects(v_id, v_ref) pc on pc.slot = pl.project_slot
                   where pc.active and pl.rule_idx <> 6 and pl.plan_status in ('OK', 'OK (manual)'))
  ) into v_counts;
  v_check := private.ph_check(v_id);
  update public.ph_uploads set counts = v_counts, check_result = v_check where id = v_id;

  return jsonb_build_object('upload_id', v_id, 'counts', v_counts, 'check', v_check,
    'check_ok', not jsonb_path_exists(v_check, '$[*] ? (@.ok == false)'));
end $$;

create or replace function public.ph_set_current(p_upload bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not private.ph_can('upload') then
    raise exception 'Upload belum diizinkan untuk badge Anda.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.ph_uploads where id = p_upload) then
    raise exception 'Upload % tidak ada (hanya 10 upload terakhir yang disimpan).', p_upload using errcode = 'P0002';
  end if;
  update public.ph_uploads set is_current = false where is_current and id <> p_upload;
  update public.ph_uploads set is_current = true where id = p_upload;
  return jsonb_build_object('upload_id', p_upload);
end $$;

create or replace function public.ph_upload_page() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.ph_can('upload') then
    raise exception 'Upload belum diizinkan untuk badge Anda.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'history', (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'uploaded_at', u.uploaded_at, 'uploaded_by', pr.full_name,
        'file_name', u.file_name, 'file_modified_at', u.file_modified_at, 'mpp_export_date', u.mpp_export_date, 'counts', u.counts,
        'is_current', u.is_current, 'check_ok', not jsonb_path_exists(u.check_result, '$[*] ? (@.ok == false)')) order by u.id desc), '[]'::jsonb)
      from public.ph_uploads u left join public.profiles pr on pr.id = u.uploaded_by),
    'links', (select coalesce(jsonb_agg(jsonb_build_object('sheet_name', l.sheet_name, 'project_id', l.project_id,
        'project_code', pr.project_code, 'project_name', pr.name, 'company', pr.company) order by l.sheet_name), '[]'::jsonb)
      from public.ph_project_links l join public.projects pr on pr.id = l.project_id),
    'current', (select jsonb_build_object('id', u.id, 'check', u.check_result) from public.ph_uploads u where u.is_current)
  );
end $$;

create or replace function public.ph_link_project(p_sheet_name text, p_project uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.ph_can('upload') then
    raise exception 'Upload belum diizinkan untuk badge Anda.' using errcode = '42501';
  end if;
  if private.ph_key(p_sheet_name) is null then
    raise exception 'Nama project kosong.' using errcode = '22023';
  end if;
  if p_project is null then
    delete from public.ph_project_links where sheet_key = private.ph_key(p_sheet_name);
    return;
  end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Project Weave tidak ditemukan.' using errcode = '22023';
  end if;
  insert into public.ph_project_links (sheet_key, sheet_name, project_id, linked_by)
  values (private.ph_key(p_sheet_name), btrim(p_sheet_name), p_project, auth.uid())
  on conflict (sheet_key) do update set sheet_name = excluded.sheet_name, project_id = excluded.project_id,
    linked_by = excluded.linked_by, linked_at = now();
end $$;

-- p: {"as_of": "YYYY-MM-DD"} (optional). The other filters are applied in the browser: one upload is small.
create or replace function public.ph_explorer(p jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_upload bigint := private.ph_current();
  v_ref date;
begin
  if not private.ph_can('view') then
    raise exception 'Project Hours belum dibuka untuk badge Anda.' using errcode = '42501';
  end if;
  v_ref := coalesce(nullif(p ->> 'as_of', '')::date, private.ph_ref_date(v_upload));
  if v_ref < date '2020-01-01' or v_ref > date '2100-01-01' then
    raise exception 'Tanggal acuan tidak masuk akal.' using errcode = '22023';
  end if;
  return private.ph_build(v_upload, v_ref, 'explorer');
end $$;

create or replace function public.ph_dashboard_tv() returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.ph_build(private.ph_current(), private.ph_ref_date(private.ph_current()), 'tv');
$$;

create or replace function public.ph_access_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Hanya admin Weave.' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('badge_number', a.badge_number, 'can_upload', a.can_upload, 'can_view', a.can_view,
      'note', a.note, 'updated_at', a.updated_at,
      'people', coalesce((select jsonb_agg(pr.full_name order by pr.full_name) from public.profile_badges b
                          join public.profiles pr on pr.id = b.profile_id
                          where private.ph_badge_key(b.badge_number) = private.ph_badge_key(a.badge_number)), '[]'::jsonb))
    order by length(a.badge_number), a.badge_number), '[]'::jsonb) from public.ph_access a);
end $$;

create or replace function public.ph_access_set(p_badge text, p_can_upload boolean, p_can_view boolean, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Hanya admin Weave.' using errcode = '42501';
  end if;
  if private.ph_badge_key(p_badge) is null then
    raise exception 'Nomor badge kosong.' using errcode = '22023';
  end if;
  insert into public.ph_access (badge_number, can_upload, can_view, note, updated_at, updated_by)
  values (private.ph_badge_key(p_badge), coalesce(p_can_upload, false), coalesce(p_can_view, false), coalesce(btrim(p_note), ''), now(), auth.uid())
  on conflict (badge_number) do update set can_upload = excluded.can_upload, can_view = excluded.can_view, note = excluded.note,
    updated_at = now(), updated_by = excluded.updated_by;
end $$;

create or replace function public.ph_access_remove(p_badge text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Hanya admin Weave.' using errcode = '42501';
  end if;
  delete from public.ph_access where private.ph_badge_key(badge_number) = private.ph_badge_key(p_badge);
end $$;

revoke all on function public.ph_my_access(), public.ph_upload(jsonb), public.ph_set_current(bigint), public.ph_upload_page(),
  public.ph_link_project(text, uuid), public.ph_explorer(jsonb), public.ph_dashboard_tv(), public.ph_access_list(),
  public.ph_access_set(text, boolean, boolean, text), public.ph_access_remove(text) from public, anon, authenticated;
grant execute on function public.ph_my_access(), public.ph_upload(jsonb), public.ph_set_current(bigint), public.ph_upload_page(),
  public.ph_link_project(text, uuid), public.ph_explorer(jsonb), public.ph_access_list(),
  public.ph_access_set(text, boolean, boolean, text), public.ph_access_remove(text) to authenticated;
grant execute on function public.ph_dashboard_tv() to anon, authenticated, service_role;

notify pgrst, 'reload schema';
