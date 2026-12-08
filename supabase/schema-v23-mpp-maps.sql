-- Migration v23: MS Project ↔ Weave on one page (/proyek/mpp) — what Weave remembers about a file's mapping.
-- Run once in the Weave Supabase project's SQL Editor, AFTER v22. Safe to run again.
--
-- The PM's file keeps its task names (MSPROJECT-CONVENTIONS rule 2), so Weave maps the 8 work types by name or by Text1
-- "Weave Tipe" without asking. What it cannot know by itself is kept here, per Weave project, and used for the next file:
--   root_name  which project of the file this is (a level-1 name without the project number, e.g. "Loreal CAN …")
--   picks      the tasks a planner chose for a type, by MS Project UID: {"7": [996], "8": [538]} (UIDs do not change when
--              the PM saves the next revision)
-- Read by Project Hours viewers; written by planners.

create table if not exists public.ph_mpp_maps (
  project_id uuid primary key references public.projects(id) on delete cascade,
  root_name text not null default '',
  picks jsonb not null default '{}'::jsonb check (jsonb_typeof(picks) = 'object'),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.ph_mpp_maps enable row level security;
revoke all on public.ph_mpp_maps from public, anon, authenticated;

create or replace function public.ph_mpp_maps() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (private.ph_can('view') or public.is_admin()) then
    raise exception 'Project Hours belum dibuka untuk akun Anda.' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('project_id', m.project_id, 'code', p.project_code, 'root_name', m.root_name,
            'picks', m.picks, 'updated_at', m.updated_at) order by p.project_code), '[]'::jsonb)
          from public.ph_mpp_maps m join public.projects p on p.id = m.project_id);
end $$;

-- Remember a project's match and picks. picks: {"slot": [uid, …]} with slots 1–8 and whole-number UIDs; an empty list
-- forgets a pick.
create or replace function public.ph_mpp_map_set(p_project uuid, p_root_name text, p_picks jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_picks jsonb := '{}'::jsonb; k text; v jsonb;
begin
  if not private.ph_can('plan') then
    raise exception 'Hanya planner yang bisa menyimpan pemetaan MS Project.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Project Weave tidak ditemukan.' using errcode = 'P0002';
  end if;
  if p_picks is not null and jsonb_typeof(p_picks) <> 'object' then
    raise exception 'Pilihan task harus berupa objek {tipe: [UID]}.' using errcode = '22023';
  end if;
  for k, v in select * from jsonb_each(coalesce(p_picks, '{}'::jsonb)) loop
    if k !~ '^[1-8]$' or jsonb_typeof(v) <> 'array'
       or exists (select 1 from jsonb_array_elements(v) x where jsonb_typeof(x) <> 'number' or (x::text)::numeric <> trunc((x::text)::numeric)) then
      raise exception 'Pilihan task tidak valid untuk tipe %.', k using errcode = '22023';
    end if;
    if jsonb_array_length(v) > 0 then v_picks := v_picks || jsonb_build_object(k, v); end if;
  end loop;
  insert into public.ph_mpp_maps (project_id, root_name, picks, updated_by, updated_at)
  values (p_project, left(btrim(coalesce(p_root_name, '')), 300), v_picks, auth.uid(), now())
  on conflict (project_id) do update set root_name = excluded.root_name, picks = excluded.picks,
    updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  return public.ph_mpp_maps();
end $$;

revoke all on function public.ph_mpp_maps(), public.ph_mpp_map_set(uuid, text, jsonb) from public, anon;
grant execute on function public.ph_mpp_maps(), public.ph_mpp_map_set(uuid, text, jsonb) to authenticated;

notify pgrst, 'reload schema';
