-- Migration v21: Rencana batch 2 (REWORK-PLAN.md phase I2, GANTT_RESEARCH.md §8 #10–#16).
-- Run once in the Weave Supabase project's SQL Editor, AFTER v20 (and after #36's schema-v13-holidays.sql). Safe to run again.
--
-- What it does:
--   1. The company calendar: Weave's public.holidays (copied from the attendance system by /api/attendance-sync, #36)
--      now count as days off for Project Hours, next to ph_calendar_holidays (v12, never filled). Cuti bersama count as
--      days off unless the admin setting 'cuti_bersama_workday' is 'true', as in Weave's own calendar.
--      private.ph_workdays (plan durations) and public.ph_calendar (the Gantt's calendar, the load panel) read both.
--   2. Health signals, set by planners (spec §13.4): ph_plan_signal_set / ph_plan_signal_clear. The table exists since
--      v12 and ph_plan_get already returns the open ones; nothing could write them until now.
--   3. public.ph_curve(project) — the S-curve's logged and earned hours per week for one project (Automation work types,
--      Automation people, the split rule of v13/v19). The planned line is drawn by the page from the plan it shows.

-- ─── 1. Holidays ────────────────────────────────────────────────────────────────
-- Normally made by #36 (schema-v13-holidays.sql); repeated here, identical, so v21 also runs where that one did not.
create table if not exists public.holidays (
  day date primary key,
  name text not null,
  cuti_bersama boolean not null default false,
  synced_at timestamptz not null default now()
);
alter table public.holidays enable row level security;
revoke all on public.holidays from public, anon, authenticated;
grant select on public.holidays to authenticated;
grant select, insert, update, delete on public.holidays to service_role;
drop policy if exists "signed-in users read holidays" on public.holidays;
create policy "signed-in users read holidays" on public.holidays for select to authenticated using (true);
insert into public.admin_settings (key, value) values ('cuti_bersama_workday', 'false') on conflict (key) do nothing;

-- Is p_day a day off for everyone? A Project Hours holiday, or a Weave holiday (cuti bersama only while the admin setting
-- does not make them workdays).
create or replace function private.ph_is_holiday(p_day date) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.ph_calendar_holidays h where h.day = p_day)
      or exists (select 1 from public.holidays h where h.day = p_day
                 and not (h.cuti_bersama and coalesce((select s.value from public.admin_settings s
                                                       where s.key = 'cuti_bersama_workday'), 'false') = 'true'));
$$;

-- Working days from p_from to p_to (both included): ISO weekday ≤ workdays/week (Setup C9), not a day off.
create or replace function private.ph_workdays(p_from date, p_to date, p_wd numeric) returns int
language sql stable set search_path = '' as $$
  select count(*)::int from generate_series(p_from, p_to, interval '1 day') g(d)
  where extract(isodow from g.d) <= coalesce(p_wd, 5) and not private.ph_is_holiday(g.d::date);
$$;

-- The days off between two dates, for the Gantt's calendar and the load panel.
create or replace function public.ph_calendar(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (private.ph_can('view') or public.is_admin()) then
    raise exception 'Project Hours belum dibuka untuk badge Anda.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'holidays', (select coalesce(jsonb_agg(jsonb_build_object('day', x.day, 'name', x.name, 'cuti_bersama', x.cb) order by x.day), '[]'::jsonb)
      from (select u.day, string_agg(distinct nullif(u.name, ''), ' · ') as name, bool_or(u.cb) as cb
            from (select h.day, h.name, false as cb from public.ph_calendar_holidays h where h.day between p_from and p_to
                  union all
                  select h.day, h.name, h.cuti_bersama from public.holidays h where h.day between p_from and p_to) u
            group by u.day) x
      where private.ph_is_holiday(x.day)),
    'cuti_bersama_workday', coalesce((select s.value from public.admin_settings s where s.key = 'cuti_bersama_workday'), 'false') = 'true');
end $$;

-- ─── 2. Health signals ──────────────────────────────────────────────────────────
-- Set (or re-word) an open signal of one kind on a planned work type. One open signal per kind and type (v12 index).
create or replace function public.ph_plan_signal_set(p_task uuid, p_kind text, p_note text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_project uuid;
begin
  if not private.ph_can('plan') then
    raise exception 'Hanya planner yang bisa memberi sinyal.' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('blocker', 'menunggu_klien', 'keputusan', 'material', 'sdm') then
    raise exception 'Jenis sinyal tidak dikenal: %.', coalesce(p_kind, '') using errcode = '22023';
  end if;
  select p.project_id into v_project from public.ph_plan_tasks p where p.task_id = p_task;
  if v_project is null then
    raise exception 'Tipe ini belum punya plan Weave.' using errcode = 'P0002';
  end if;
  update public.ph_plan_signals set note = left(btrim(coalesce(p_note, '')), 500), set_by = auth.uid(), set_at = now()
  where task_id = p_task and kind = p_kind and cleared_at is null;
  if not found then
    insert into public.ph_plan_signals (task_id, kind, note, set_by) values (p_task, p_kind, left(btrim(coalesce(p_note, '')), 500), auth.uid());
  end if;
  return public.ph_plan_get(v_project);
end $$;

-- Clear an open signal (it stays in the table with who cleared it and when).
create or replace function public.ph_plan_signal_clear(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_project uuid;
begin
  if not private.ph_can('plan') then
    raise exception 'Hanya planner yang bisa memberi sinyal.' using errcode = '42501';
  end if;
  update public.ph_plan_signals s set cleared_by = auth.uid(), cleared_at = now()
  from public.ph_plan_tasks p
  where s.id = p_id and s.cleared_at is null and p.task_id = s.task_id
  returning p.project_id into v_project;
  if v_project is null then
    raise exception 'Sinyal ini tidak ada atau sudah dihapus.' using errcode = 'P0002';
  end if;
  return public.ph_plan_get(v_project);
end $$;

-- ─── 3. The S-curve ─────────────────────────────────────────────────────────────
-- Per week (Monday) from the first log or plan start to this week, cumulative: logged hours (Automation people on the
-- Automation work types, a sub-task counting for its top-level type) and earned hours (each type's allocated hours ×
-- its approved progress at the end of that week). At most 156 weeks, the latest ones.
create or replace function public.ph_curve(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = '' set jit = off as $$
declare
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_out jsonb;
begin
  if not (private.ph_can('view') or public.is_admin()) then
    raise exception 'Project Hours belum dibuka untuk akun Anda.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Project Weave tidak ditemukan.' using errcode = 'P0002';
  end if;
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
    'weeks', coalesce((select jsonb_agg(jsonb_build_object('week', w.w,
        'logged', (select round(coalesce(sum(h.hours), 0), 1) from hrs h where h.log_date <= w.w + 6),
        'earned', (select round(coalesce(sum(ty.alloc * coalesce(
                      (select u.to_progress from public.task_progress_updates u
                       where u.task_id = ty.id and u.status = 'approved' and u.log_date <= w.w + 6
                       order by u.log_date desc, u.to_progress desc limit 1),
                      -- a type with no approved step at all (progress set before v7): its value counts from this week
                      case when w.w + 6 >= v_today and not exists (select 1 from public.task_progress_updates u2
                        where u2.task_id = ty.id and u2.status = 'approved') then ty.progress end, 0)), 0), 1)
                   from types ty))
      order by w.w) from wk w where w.w <= v_today), '[]'::jsonb))
  into v_out;
  return v_out;
end $$;

revoke all on all functions in schema private from public, anon, authenticated;
revoke all on function public.ph_plan_signal_set(uuid, text, text), public.ph_plan_signal_clear(bigint), public.ph_curve(uuid),
  public.ph_calendar(date, date) from public, anon;
grant execute on function public.ph_plan_signal_set(uuid, text, text), public.ph_plan_signal_clear(bigint), public.ph_curve(uuid),
  public.ph_calendar(date, date) to authenticated;

notify pgrst, 'reload schema';
