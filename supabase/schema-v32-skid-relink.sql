-- Migration v32: Seamless Skid Sub-project Relinking & Automatic Split (e.g. Montreal #1 & #2).
-- Run once in the Weave Supabase project's SQL Editor, AFTER v30 (and v31). Safe to run again.
--
-- Why this exists:
--   v30 added public.projects.parent_project_id and public.ph_create_subproject(), but:
--   1. When a parent project already had multiple numbered Project Hours workbook sheets linked to it
--      (e.g. "Montreal #1" and "Montreal #2" both linked to 2260301), both sheets kept inheriting the
--      same combined 4,000 h plan (double-counting 8,000 h on the TV and /proyek).
--   2. ph_create_subproject() created child rows without automatically relinking matching #N rows in
--      public.ph_project_links or seeding their separate per-skid plans.
--
-- What this migration does:
--   1. Upgrades public.ph_create_subproject() to:
--      - copy parent assignments and initial Automation task progress (when child is newly created),
--      - automatically relink any public.ph_project_links row on the parent whose sheet_name has #N
--        (e.g. "Montreal #1" -> 2260301-1, "Montreal #2" -> 2260301-2),
--      - clear stale parent ph_mpp_maps when the parent has no remaining workbook links,
--      - run private.ph_seed_plans(private.ph_current()) so each skid immediately gets its own plan
--        from its workbook slot and copies PIC assignments from the parent plan.
--   2. Runs an idempotent backfill that detects any parent project currently linked to 2+ numbered
--      workbook sheets (#1, #2, ...) and immediately creates its skid sub-projects, relinks each sheet,
--      and seeds each skid's separate plan so Weave Admin, /proyek, and the TV diversify right away.

-- ─── 1. Helper: copy Automation progress & plan PICs from parent to a newly split skid ─────────
create or replace function private.ph_sync_skid_from_parent(p_parent uuid, p_child uuid, p_copy_progress boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.seed_automation_tasks(p_child);

  if p_copy_progress then
    update public.project_tasks c
       set progress = p.progress,
           updated_at = now()
      from public.project_tasks p
     where p.project_id = p_parent
       and p.discipline = 'electrical_automation'
       and p.parent_id is null
       and p.archived_at is null
       and p.progress > 0
       and c.project_id = p_child
       and c.discipline = 'electrical_automation'
       and c.parent_id is null
       and c.archived_at is null
       and c.progress = 0
       and private.ph_key(c.name) = private.ph_key(p.name);
  end if;

  -- If the child already has a seeded plan with no PICs assigned yet, inherit the parent plan's PICs per work type.
  if exists (select 1 from public.ph_plan_projects pp where pp.project_id = p_child)
     and not exists (
       select 1
         from public.ph_plan_people pe
         join public.ph_plan_tasks ct on ct.task_id = pe.task_id
        where ct.project_id = p_child
     ) then
    insert into public.ph_plan_people (task_id, profile_id, share)
    select ct.task_id, pp.profile_id, pp.share
      from public.ph_plan_tasks pt
      join public.ph_plan_people pp on pp.task_id = pt.task_id
      join public.ph_plan_tasks ct on ct.project_id = p_child and ct.type_slot = pt.type_slot
     where pt.project_id = p_parent
    on conflict (task_id, profile_id) do nothing;
  end if;
end $$;

-- ─── 2. Upgrade ph_create_subproject with automatic workbook relinking & plan seeding ──────────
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
  v_child_id uuid;
  v_child_code text;
  v_child_name text;
  v_child_company text;
  v_child_parent uuid;
  v_created boolean := false;
  v_num text;
  v_relinked int := 0;
begin
  if not (private.ph_can('plan') or public.is_admin()) then
    raise exception 'Hanya planner atau admin yang bisa membuat sub-proyek.' using errcode = '42501';
  end if;
  if v_code is null or v_name is null then
    raise exception 'Kode dan nama sub-proyek wajib diisi.' using errcode = '22023';
  end if;

  select id, project_code, name, company, parent_project_id, is_active, created_by
    into par
    from public.projects
   where id = p_parent;
  if not found then
    raise exception 'Proyek induk Weave tidak ditemukan.' using errcode = 'P0002';
  end if;
  if par.parent_project_id is not null then
    raise exception 'Sub-proyek tidak bisa dijadikan proyek induk.' using errcode = '22023';
  end if;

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
    v_child_id := existing.id;
    v_child_code := existing.project_code;
    v_child_name := existing.name;
    v_child_company := existing.company;
    v_child_parent := existing.parent_project_id;
    v_created := false;
  else
    insert into public.projects (project_code, name, company, description, created_by, is_active, parent_project_id)
    values (v_code, v_name, par.company, '', coalesce(auth.uid(), par.created_by), coalesce(par.is_active, true), par.id)
    returning id, project_code, name, company, parent_project_id
      into created;

    insert into public.project_assignments (project_id, assigned_to)
    select created.id, a.assigned_to
      from public.project_assignments a
     where a.project_id = par.id
    on conflict (project_id, assigned_to) do nothing;

    if not exists (select 1 from public.project_assignments where project_id = created.id) then
      insert into public.project_assignments (project_id, assigned_to) values (created.id, null)
      on conflict do nothing;
    end if;

    v_child_id := created.id;
    v_child_code := created.project_code;
    v_child_name := created.name;
    v_child_company := created.company;
    v_child_parent := created.parent_project_id;
    v_created := true;
  end if;

  -- Relink any matching #N Project Hours workbook sheet currently pointed at the parent project.
  v_num := coalesce(
    (regexp_match(v_child_name, '#\s*([0-9]+)'))[1],
    (regexp_match(v_child_code, '[-_]([0-9]+)$'))[1]
  );
  if v_num is not null then
    update public.ph_project_links
       set project_id = v_child_id,
           linked_by = coalesce(auth.uid(), linked_by),
           linked_at = now()
     where project_id = par.id
       and sheet_name ~* ('#\s*' || v_num || '(?![0-9])');
    get diagnostics v_relinked = row_count;
  end if;

  if v_relinked > 0 then
    if not exists (select 1 from public.ph_project_links l where l.project_id = par.id) then
      delete from public.ph_mpp_maps where project_id = par.id;
    end if;
    perform private.ph_seed_plans(private.ph_current());
  end if;

  perform private.ph_sync_skid_from_parent(par.id, v_child_id, v_created);

  return jsonb_build_object(
    'id', v_child_id,
    'code', v_child_code,
    'name', v_child_name,
    'company', v_child_company,
    'parent_project_id', v_child_parent,
    'created', v_created,
    'relinked', v_relinked
  );
end $$;

revoke all on function public.ph_create_subproject(uuid, text, text) from public, anon;
grant execute on function public.ph_create_subproject(uuid, text, text) to authenticated;

-- ─── 3. Idempotent backfill: split parents that already have 2+ numbered #N workbook links ──────
do $$
declare
  rec record;
  v_base text;
  v_code text;
  v_name text;
  v_child_id uuid;
  v_created boolean;
  v_any_relinked boolean := false;
  v_split_parents uuid[] := '{}'::uuid[];
  v_pairs jsonb := '[]'::jsonb;
  v_pair jsonb;
begin
  for rec in
    with numbered as (
      select l.sheet_key,
             l.sheet_name,
             p.id as parent_id,
             p.project_code as parent_code,
             p.name as parent_name,
             p.company as parent_company,
             p.is_active as parent_active,
             p.created_by as parent_created_by,
             (regexp_match(l.sheet_name, '#\s*([0-9]+)'))[1] as skid_num
        from public.ph_project_links l
        join public.projects p on p.id = l.project_id
       where p.parent_project_id is null
         and l.sheet_name ~ '#\s*[0-9]+'
    ),
    multi as (
      select parent_id
        from numbered
       group by parent_id
      having count(distinct skid_num) >= 2
    )
    select n.*
      from numbered n
      join multi m on m.parent_id = n.parent_id
     order by n.parent_code, n.skid_num::int, n.sheet_name
  loop
    v_base := coalesce(nullif(btrim(regexp_replace(rec.parent_name, '\s*#\s*[0-9]+.*$', '', 'i')), ''), rec.parent_name);
    v_code := left(rec.parent_code || '-' || rec.skid_num, 60);
    v_name := left(v_base || ' #' || rec.skid_num, 200);
    v_created := false;

    select id into v_child_id
      from public.projects
     where lower(project_code) = lower(v_code)
     limit 1;

    if v_child_id is null then
      insert into public.projects (project_code, name, company, description, created_by, is_active, parent_project_id)
      values (v_code, v_name, rec.parent_company, '', rec.parent_created_by, coalesce(rec.parent_active, true), rec.parent_id)
      returning id into v_child_id;
      v_created := true;

      insert into public.project_assignments (project_id, assigned_to)
      select v_child_id, a.assigned_to
        from public.project_assignments a
       where a.project_id = rec.parent_id
      on conflict (project_id, assigned_to) do nothing;

      if not exists (select 1 from public.project_assignments where project_id = v_child_id) then
        insert into public.project_assignments (project_id, assigned_to) values (v_child_id, null)
        on conflict do nothing;
      end if;
    else
      update public.projects
         set parent_project_id = rec.parent_id
       where id = v_child_id
         and parent_project_id is null
         and id <> rec.parent_id
         and not exists (select 1 from public.projects c where c.parent_project_id = v_child_id);
    end if;

    update public.ph_project_links
       set project_id = v_child_id,
           linked_at = now()
     where sheet_key = rec.sheet_key;

    v_any_relinked := true;
    if not (rec.parent_id = any(v_split_parents)) then
      v_split_parents := array_append(v_split_parents, rec.parent_id);
    end if;
    v_pairs := v_pairs || jsonb_build_object('parent', rec.parent_id, 'child', v_child_id, 'created', v_created);
  end loop;

  if v_any_relinked then
    delete from public.ph_mpp_maps m
     where m.project_id = any(v_split_parents)
       and not exists (select 1 from public.ph_project_links l where l.project_id = m.project_id);

    perform private.ph_seed_plans(private.ph_current());

    for v_pair in select * from jsonb_array_elements(v_pairs) loop
      perform private.ph_sync_skid_from_parent(
        (v_pair ->> 'parent')::uuid,
        (v_pair ->> 'child')::uuid,
        (v_pair ->> 'created')::boolean
      );
    end loop;
  end if;
end $$;

notify pgrst, 'reload schema';
