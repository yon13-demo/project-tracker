-- 021 — Sync active top-level projects from Weave (project-tracker) into
--       public.projects, and include the day's project in weave_attendance_day().
--
-- Run in the ABSENSI Supabase SQL Editor (NOT Weave's).
-- Requires 006_projects.sql and weave-attendance-access.sql (weave_private.access).
-- Safe to run more than once.

-- ============================================================ PART A ====
-- Link column on public.projects.
-- weave_id IS NULL  -> local Absensi (Workshop-only) project; sync never touches it.
-- weave_id NOT NULL -> managed by Weave (master).

alter table public.projects
  add column if not exists weave_id uuid,
  add column if not exists synced_at timestamptz;

create unique index if not exists projects_weave_id_uq
  on public.projects (weave_id)
  where weave_id is not null;

-- ============================================================ PART B ====
-- public.weave_sync_projects(p_projects, p_full, p_code)
--
-- Payload element shape:
--   { "id": "<weave uuid>", "code": "PRJ-2026-001", "name": "Revamping",
--     "company": "Client", "active": true }
--
-- Matching order (prevents duplicate projects & preserves existing day_projects):
--   1. Existing row with weave_id = item.id
--   2. Unlinked row (weave_id IS NULL) with same number (case-insensitive)
--   3. Unlinked row (weave_id IS NULL) with same (name, client) (case-insensitive)
--   4. Insert new row
--
-- Never hard-deletes rows (day_projects has ON DELETE RESTRICT).
-- When p_full = true (and payload is non-empty), any previously synced Weave row
-- missing from the payload (e.g., deleted or turned into a skid) is marked closed.

create or replace function public.weave_sync_projects(
  p_projects jsonb,
  p_full     boolean default false,
  p_code     text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_elem      jsonb;
  v_wid       uuid;
  v_code      text;
  v_name      text;
  v_client    text;
  v_active    boolean;
  v_status    text;
  v_target_id bigint;
  v_seen      uuid[] := '{}';
  v_inserted  int := 0;
  v_updated   int := 0;
  v_adopted   int := 0;
  v_closed    int := 0;
  v_skipped   int := 0;
  v_conflicts jsonb := '[]'::jsonb;
begin
  if p_code is null or not exists (
    select 1 from weave_private.access a
    where a.code_hash = encode(sha256(convert_to(p_code, 'UTF8')), 'hex')
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_projects is null or jsonb_typeof(p_projects) <> 'array' then
    raise exception 'p_projects must be a JSON array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_projects) > 500 then
    raise exception 'too many projects (max 500)' using errcode = '22023';
  end if;

  for v_elem in select value from jsonb_array_elements(p_projects)
  loop
    begin
      v_wid := nullif(btrim(coalesce(v_elem ->> 'id', '')), '')::uuid;
    exception when invalid_text_representation then
      v_skipped := v_skipped + 1;
      continue;
    end;

    v_name   := left(regexp_replace(btrim(coalesce(v_elem ->> 'name', '')), '\s+', ' ', 'g'), 120);
    v_code   := nullif(left(regexp_replace(btrim(coalesce(v_elem ->> 'code', '')), '\s+', ' ', 'g'), 40), '');
    v_client := nullif(left(regexp_replace(btrim(coalesce(v_elem ->> 'company', '')), '\s+', ' ', 'g'), 80), '');
    v_active := case when jsonb_typeof(v_elem -> 'active') = 'boolean'
                     then (v_elem ->> 'active')::boolean
                     else true end;
    v_status := case when v_active then 'running' else 'closed' end;

    if v_wid is null or length(v_name) < 2 then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_seen := array_append(v_seen, v_wid);
    v_target_id := null;

    -- 1. Already linked by weave_id
    select j.id into v_target_id
    from public.projects j
    where j.weave_id = v_wid
    limit 1;

    -- 2. Adopt existing unlinked Absensi project by project number
    if v_target_id is null and v_code is not null then
      select j.id into v_target_id
      from public.projects j
      where j.weave_id is null
        and j.number is not null
        and lower(btrim(j.number)) = lower(v_code)
      limit 1;
      if v_target_id is not null then
        v_adopted := v_adopted + 1;
      end if;
    end if;

    -- 3. Adopt existing unlinked Absensi project by exact (name, client)
    if v_target_id is null then
      select j.id into v_target_id
      from public.projects j
      where j.weave_id is null
        and lower(btrim(j.name)) = lower(v_name)
        and lower(coalesce(btrim(j.client), '')) = lower(coalesce(v_client, ''))
      limit 1;
      if v_target_id is not null then
        v_adopted := v_adopted + 1;
      end if;
    end if;

    begin
      if v_target_id is not null then
        update public.projects
           set weave_id  = v_wid,
               number    = v_code,
               name      = v_name,
               client    = v_client,
               status    = v_status,
               closed_by = case when v_active then null else coalesce(closed_by, 'Weave') end,
               closed_at = case when v_active then null else coalesce(closed_at, now()) end,
               synced_at = now()
         where id = v_target_id;
        v_updated := v_updated + 1;
      else
        insert into public.projects
          (weave_id, number, name, client, status, created_by, closed_by, closed_at, synced_at)
        values (
          v_wid, v_code, v_name, v_client, v_status, 'Weave',
          case when v_active then null else 'Weave' end,
          case when v_active then null else now() end,
          now()
        );
        v_inserted := v_inserted + 1;
      end if;
    exception when unique_violation then
      v_conflicts := v_conflicts || jsonb_build_object(
        'id', v_wid, 'code', v_code, 'name', v_name, 'reason', sqlerrm
      );
    end;
  end loop;

  -- Close synced Weave projects that disappeared from a non-empty full snapshot
  -- (e.g., deleted in Weave or moved under a parent as a child skid).
  -- Guard: never mass-close on an empty payload.
  if p_full and coalesce(array_length(v_seen, 1), 0) > 0 then
    update public.projects
       set status    = 'closed',
           closed_by = 'Weave',
           closed_at = coalesce(closed_at, now()),
           synced_at = now()
     where weave_id is not null
       and status = 'running'
       and not (weave_id = any(v_seen));
    get diagnostics v_closed = row_count;
  end if;

  return jsonb_build_object(
    'inserted',  v_inserted,
    'updated',   v_updated,
    'adopted',   v_adopted,
    'closed',    v_closed,
    'skipped',   v_skipped,
    'conflicts', v_conflicts
  );
end;
$$;

revoke all on function public.weave_sync_projects(jsonb, boolean, text) from public, anon, authenticated;
grant execute on function public.weave_sync_projects(jsonb, boolean, text) to anon, service_role;

-- ============================================================ PART C ====
-- Extend public.weave_attendance_day(email, date, code) to also return the
-- person's project for that date (from day_projects, falling back to a Site
-- Project punch's project_name). Backward-compatible: adds one "project" key.

create or replace function public.weave_attendance_day(p_email text, p_date date, p_code text) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_email      text := lower(trim(coalesce(p_email, '')));
  v_badge      text;
  v_department text;
  v_project    jsonb;
  v_typed      text;
begin
  if p_code is null or not exists (
    select 1 from weave_private.access a
    where a.code_hash = encode(sha256(convert_to(p_code, 'UTF8')), 'hex')
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_email = '' or p_date is null then
    return jsonb_build_object('matched', false);
  end if;

  -- Main or work email (active employee first), then the alias table.
  select e.badge_number, e.department into v_badge, v_department
  from public.employees e
  where lower(trim(e.email)) = v_email or lower(trim(e.work_email)) = v_email
  order by e.active desc nulls last
  limit 1;

  if v_badge is null then
    select ee.badge_number into v_badge
    from public.employee_emails ee
    where lower(trim(ee.email)) = v_email
    limit 1;
    select e.department into v_department from public.employees e where e.badge_number = v_badge limit 1;
  end if;

  if v_badge is null then
    return jsonb_build_object('matched', false);
  end if;

  -- Project recorded for the day (Site Project clock-in or /riwayat pick).
  select case
           when j.id is not null then jsonb_build_object(
             'weave_id', j.weave_id,
             'code', j.number,
             'name', j.name,
             'typed', false
           )
           when nullif(btrim(dp.other_name), '') is not null then jsonb_build_object(
             'weave_id', null,
             'code', null,
             'name', btrim(dp.other_name),
             'typed', true
           )
         end
    into v_project
  from public.day_projects dp
  left join public.projects j on j.id = dp.project_id
  where dp.badge_number = v_badge and dp.work_date = p_date
  limit 1;

  -- Fallback for older punches that carry project_name without a day_projects row.
  if v_project is null then
    select regexp_replace(btrim(p.project_name), '\s+', ' ', 'g') into v_typed
    from public.punches p
    where p.badge_number = v_badge
      and p.voided_at is null
      and length(btrim(coalesce(p.project_name, ''))) >= 2
      and (p.punched_at at time zone coalesce(nullif(p.tz, ''), 'Asia/Jakarta'))::date = p_date
    order by p.punched_at
    limit 1;

    if v_typed is not null then
      select jsonb_build_object(
               'weave_id', j.weave_id,
               'code', j.number,
               'name', j.name,
               'typed', false
             )
        into v_project
      from public.projects j
      where lower(v_typed) = lower(btrim(j.name))
         or (j.number is not null and btrim(j.number) <> '' and (
              lower(v_typed) = lower(btrim(j.number))
           or lower(v_typed) = lower(btrim(j.number) || ' ' || btrim(j.name))
         ))
      order by (j.status = 'running') desc, j.id
      limit 1;

      if v_project is null then
        v_project := jsonb_build_object('weave_id', null, 'code', null, 'name', v_typed, 'typed', true);
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'matched', true,
    'department', v_department,
    'badge', v_badge,
    'project', v_project,
    'hours', coalesce((
      select jsonb_agg(jsonb_build_object(
        'first_in', h.first_in, 'last_out', h.last_out,
        'regular_hours', h.regular_hours, 'overtime_hours', h.overtime_hours, 'tz', h.tz))
      from public.daily_hours h
      where h.badge_number = v_badge and h.work_date = p_date), '[]'::jsonb),
    'leaves', coalesce((
      select jsonb_agg(jsonb_build_object(
        'leave_type', l.leave_type, 'status', l.status, 'worked', l.worked, 'is_rest_day', l.is_rest_day))
      from public.leave_days l
      where l.badge_number = v_badge and l.day = p_date), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.weave_attendance_day(text, date, text) from public, anon, authenticated;
grant execute on function public.weave_attendance_day(text, date, text) to anon, service_role;

notify pgrst, 'reload schema';

-- ============================================================ PART D ====
-- Self-test (runs last, inside the SQL editor's single transaction).

set local role anon;

do $$
begin
  perform public.weave_sync_projects('[]'::jsonb, false, 'wrong-code');
  raise exception 'FAIL: weave_sync_projects accepted a wrong code';
exception when insufficient_privilege then
  null; -- expected 42501
end $$;

do $$
begin
  perform 1 from public.projects limit 1;
  raise exception 'FAIL: anon could read public.projects directly';
exception when insufficient_privilege then
  null; -- expected 42501
end $$;

-- List every function anon can execute in public (should be only TV + Weave functions).
select p.proname, pg_get_function_identity_arguments(p.oid) as args
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and has_function_privilege('anon', p.oid, 'execute')
order by 1, 2;

reset role;
