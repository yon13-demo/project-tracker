-- Migration v28: the weekly status from MS Project (owner 9 Dec 2026: "the progress in the MPP … is final from the weekly
-- meeting"). Run once in the Weave Supabase project's SQL Editor, AFTER v27. Safe to run again.
--
-- Each time a planner brings the PM's file in on /proyek/mpp, the % complete and the actual start / finish of the 8 work
-- types are kept as that week's status, one row per project and week (a second file in the same week replaces it).
-- Log Harian stays the official progress (owner: "show both"); the meeting's % is shown next to it:
--   every type in ph_explorer (/proyek, Rencana) and ph_dashboard_tv gets
--     mpp_pct        the latest status's % (0..1), replacing the workbook's old "MPP %" when there is a status
--     mpp_pct_date   its status date;  mpp_pct_prev  the week before's %  (null when there is none)
--     mpp_actual_start, mpp_actual_finish   from MS Project
--   ph_mpp_status_set(p_project, p_status_date, p_types, p_file_name, p_import)   planners
--   ph_mpp_status_list(p_project)                                                  viewers: the last 12 weeks

create table if not exists public.ph_mpp_status (
  project_id uuid not null references public.projects(id) on delete cascade,
  week date not null,                                   -- Monday of the status date
  status_date date not null,
  types jsonb not null check (jsonb_typeof(types) = 'array'),   -- [{slot, pct 0..1, actual_start, actual_finish, tasks}]
  file_name text,
  import_id bigint,
  saved_by uuid references public.profiles(id) on delete set null,
  saved_at timestamptz not null default now(),
  primary key (project_id, week)
);
alter table public.ph_mpp_status enable row level security;
revoke all on public.ph_mpp_status from public, anon, authenticated;

create or replace function public.ph_mpp_status_list(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (private.ph_can('view') or public.is_admin()) then
    raise exception 'Project Hours belum dibuka untuk akun Anda.' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('week', s.week, 'status_date', s.status_date, 'types', s.types, 'file_name', s.file_name,
            'saved_at', s.saved_at, 'saved_by', (select pr.full_name from public.profiles pr where pr.id = s.saved_by)) order by s.week desc), '[]'::jsonb)
          from (select * from public.ph_mpp_status where project_id = p_project order by week desc limit 12) s);
end $$;

create or replace function public.ph_mpp_status_set(p_project uuid, p_status_date date, p_types jsonb, p_file_name text default null, p_import bigint default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare e jsonb; v_types jsonb := '[]'::jsonb; v_pct numeric;
begin
  if not private.ph_can('plan') then
    raise exception 'Hanya planner yang bisa menyimpan progress MS Project.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Project Weave tidak ditemukan.' using errcode = 'P0002';
  end if;
  if p_status_date is null or p_status_date < date '2020-01-01' or p_status_date > (now() at time zone 'Asia/Jakarta')::date + 31 then
    raise exception 'Tanggal status tidak masuk akal.' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_types, 'null'::jsonb)) <> 'array' then
    raise exception 'Progress per tipe harus berupa daftar.' using errcode = '22023';
  end if;
  for e in select x from jsonb_array_elements(p_types) x loop
    if coalesce(e ->> 'slot', '') !~ '^[1-8]$' then
      raise exception 'Tipe harus 1–8.' using errcode = '22023';
    end if;
    if jsonb_typeof(e -> 'pct') <> 'number' then
      raise exception 'Progress tipe % harus angka.', e ->> 'slot' using errcode = '22023';
    end if;
    v_pct := round((e ->> 'pct')::numeric, 4);
    if v_pct < 0 or v_pct > 1 then
      raise exception 'Progress tipe % harus 0–100%%.', e ->> 'slot' using errcode = '22023';
    end if;
    v_types := v_types || jsonb_build_array(jsonb_build_object('slot', (e ->> 'slot')::int, 'pct', trim_scale(v_pct),
      'actual_start', (nullif(e ->> 'actual_start', ''))::date, 'actual_finish', (nullif(e ->> 'actual_finish', ''))::date,
      'tasks', coalesce((e ->> 'tasks')::int, 0)));
  end loop;
  insert into public.ph_mpp_status (project_id, week, status_date, types, file_name, import_id, saved_by, saved_at)
  values (p_project, p_status_date - (extract(isodow from p_status_date)::int - 1), p_status_date, v_types,
    left(nullif(btrim(coalesce(p_file_name, '')), ''), 200), p_import, auth.uid(), now())
  on conflict (project_id, week) do update set status_date = excluded.status_date, types = excluded.types, file_name = excluded.file_name,
    import_id = excluded.import_id, saved_by = excluded.saved_by, saved_at = excluded.saved_at;
  return public.ph_mpp_status_list(p_project);
end $$;

-- The dashboard data with the latest MS Project status on every type of a project that has one. A row finds its Weave
-- project by project_id (explorer) or by its code (the TV's answer carries no ids).
create or replace function private.ph_with_mpp_status(j jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare p jsonb; t jsonb; out jsonb := '[]'::jsonb; types jsonb; v_pid uuid; cur record; prev record; x jsonb; px jsonb;
begin
  if j is null or jsonb_typeof(j -> 'projects') <> 'array' then return j; end if;
  for p in select e from jsonb_array_elements(j -> 'projects') e loop
    v_pid := coalesce(nullif(p ->> 'project_id', '')::uuid, (select pr.id from public.projects pr where pr.project_code = p ->> 'code' limit 1));
    select * into cur from public.ph_mpp_status s where s.project_id = v_pid order by s.week desc limit 1;
    if v_pid is null or cur.project_id is null then out := out || jsonb_build_array(p); continue; end if;
    select * into prev from public.ph_mpp_status s where s.project_id = v_pid and s.week < cur.week order by s.week desc limit 1;
    types := '[]'::jsonb;
    for t in select e from jsonb_array_elements(coalesce(p -> 'types', '[]'::jsonb)) e loop
      select e into x from jsonb_array_elements(cur.types) e where (e ->> 'slot')::int = (t ->> 'slot')::int;
      px := null;
      if prev.project_id is not null then select e into px from jsonb_array_elements(prev.types) e where (e ->> 'slot')::int = (t ->> 'slot')::int; end if;
      types := types || jsonb_build_array(case when x is null then t else t || jsonb_build_object(
        'mpp_pct', (x ->> 'pct')::numeric, 'mpp_pct_date', cur.status_date, 'mpp_pct_prev', (px ->> 'pct')::numeric,
        'mpp_actual_start', x ->> 'actual_start', 'mpp_actual_finish', x ->> 'actual_finish') end);
    end loop;
    out := out || jsonb_build_array(p || jsonb_build_object('types', types, 'mpp_status_date', cur.status_date));
  end loop;
  return jsonb_set(j, '{projects}', out);
end $$;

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
  return private.ph_with_demos(private.ph_with_mpp_status(private.ph_build(v_upload, v_ref, 'explorer')));
end $$;

-- v17's ph_dashboard_tv, with the MS Project status (figures only: no names, no ids)
create or replace function public.ph_dashboard_tv() returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.ph_with_mpp_status(private.ph_build(private.ph_current(), private.ph_ref_date(private.ph_current()), 'tv'))
    || jsonb_build_object('updates', private.ph_tv_updates(private.ph_current()),
                          'team', coalesce(private.ph_tv_team(private.ph_current()), '[]'::jsonb),
                          'load', coalesce(private.ph_tv_load(private.ph_current(), private.ph_ref_date(private.ph_current())), '[]'::jsonb));
$$;

revoke all on function private.ph_with_mpp_status(jsonb) from public, anon, authenticated;
revoke all on function public.ph_mpp_status_list(uuid), public.ph_mpp_status_set(uuid, date, jsonb, text, bigint) from public, anon;
grant execute on function public.ph_mpp_status_list(uuid), public.ph_mpp_status_set(uuid, date, jsonb, text, bigint) to authenticated;
revoke all on function public.ph_dashboard_tv() from public, anon, authenticated;
grant execute on function public.ph_dashboard_tv() to anon, authenticated, service_role;

notify pgrst, 'reload schema';
