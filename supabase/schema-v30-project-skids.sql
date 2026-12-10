-- Migration v30: Sub-projects / Skids (e.g., Montreal 2260301 -> 2260301-1 #1 Skid & 2260301-2 #2 Skid).
-- Run once in the Weave Supabase project's SQL Editor, AFTER v29. Safe to run again.
--
-- Keeps every skid as its own public.projects row (so work_logs, the 8 Automation tasks, ph_plans,
-- ph_mpp_status, /proyek, and the TV track each skid independently with zero double-counting), while
-- parent_project_id links them under the parent project for seamless display in Weave's project picker,
-- Admin list, and 1-click split during /proyek/mpp XML import.

alter table public.projects
  add column if not exists parent_project_id uuid references public.projects(id) on delete set null;

do $$
begin
  alter table public.projects
    add constraint projects_parent_not_self
    check (parent_project_id is null or parent_project_id <> id);
exception when duplicate_object then
  null;
end $$;

create index if not exists projects_parent_project_idx
  on public.projects (parent_project_id)
  where parent_project_id is not null;

-- Create (or link) a child sub-project / skid under an existing Weave parent project.
-- Inherits company, copies active project_assignments from the parent, and automatically receives the
-- 8 standard Automation project_tasks via schema-v10's after-insert trigger.
create or replace function public.ph_create_subproject(p_parent uuid, p_code text, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  par record;
  v_code text := left(nullif(btrim(coalesce(p_code, '')), ''), 60);
  v_name text := left(nullif(btrim(coalesce(p_name, '')), ''), 200);
  existing record;
  created record;
begin
  if not (private.ph_can('plan') or public.is_admin()) then
    raise exception 'Hanya planner atau admin yang bisa membuat sub-proyek.' using errcode = '42501';
  end if;
  if v_code is null or v_name is null then
    raise exception 'Kode dan nama sub-proyek wajib diisi.' using errcode = '22023';
  end if;

  select id, project_code, name, company, parent_project_id, is_active
    into par
    from public.projects
   where id = p_parent;
  if not found then
    raise exception 'Proyek induk Weave tidak ditemukan.' using errcode = 'P0002';
  end if;
  if par.parent_project_id is not null then
    raise exception 'Sub-proyek tidak bisa dijadikan proyek induk.' using errcode = '22023';
  end if;

  -- Idempotent: if a project with this code already exists, attach it to the parent (when unattached) and return it.
  select id, project_code, name, company, parent_project_id, is_active
    into existing
    from public.projects
   where lower(project_code) = lower(v_code)
   limit 1;
  if found then
    if existing.id = par.id then
      raise exception 'Kode sub-proyek tidak boleh sama dengan kode proyek induk.' using errcode = '22023';
    end if;
    if existing.parent_project_id is null
       and not exists (select 1 from public.projects c where c.parent_project_id = existing.id) then
      update public.projects set parent_project_id = par.id where id = existing.id;
      existing.parent_project_id := par.id;
    end if;
    return jsonb_build_object(
      'id', existing.id,
      'code', existing.project_code,
      'name', existing.name,
      'company', existing.company,
      'parent_project_id', existing.parent_project_id,
      'created', false
    );
  end if;

  insert into public.projects (project_code, name, company, description, created_by, is_active, parent_project_id)
  values (v_code, v_name, par.company, '', auth.uid(), coalesce(par.is_active, true), par.id)
  returning id, project_code, name, company, parent_project_id
    into created;

  -- Copy assignments from parent so engineers assigned to the parent see the skid immediately.
  insert into public.project_assignments (project_id, assigned_to)
  select created.id, a.assigned_to
    from public.project_assignments a
   where a.project_id = par.id
  on conflict (project_id, assigned_to) do nothing;

  if not exists (select 1 from public.project_assignments where project_id = created.id) then
    insert into public.project_assignments (project_id, assigned_to) values (created.id, null)
    on conflict do nothing;
  end if;

  return jsonb_build_object(
    'id', created.id,
    'code', created.project_code,
    'name', created.name,
    'company', created.company,
    'parent_project_id', created.parent_project_id,
    'created', true
  );
end $$;

revoke all on function public.ph_create_subproject(uuid, text, text) from public, anon;
grant execute on function public.ph_create_subproject(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';
