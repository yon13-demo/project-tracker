-- Migration v10: the Automation division's standard task list.
-- Run once in the Weave Supabase SQL Editor, AFTER v7, v8 and v9. Safe to run again.
--
-- Every project gets the same 8 Electrical & Automation tasks (the work types of the Automation
-- hour-tracker workbook, sheet Setup). New projects get them automatically.
-- Other Electrical & Automation tasks are archived (kept, but no longer offered). Process and
-- Mechanical task lists are not touched.
-- Project 2260301's detailed tree is rolled up into the 8 before it is archived, so its approved
-- progress carries over (rounded to the nearest step).

-- ─── The 8 tasks ────────────────────────────────────────────────────────────────
create or replace function public.automation_task_names() returns text[]
language sql immutable set search_path = '' as $$
  select array['Panel Arrangement & Wiring Diagram', 'IO List & Load List', 'Item List & Automation Configuration',
               'Function Analysis', 'PLC Programming', 'HMI Programming', 'FAT', 'Test and Commissioning']
$$;
revoke execute on function public.automation_task_names() from public, anon;

-- Adds the 8 tasks a project does not have yet (a live, top-level Automation task with that name).
create or replace function public.seed_automation_tasks(p_project uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  insert into public.project_tasks (project_id, parent_id, discipline, wbs, name, sort_order)
  select p_project, null, 'electrical_automation', i::text, x.name, i
  from unnest(public.automation_task_names()) with ordinality x(name, i)
  where not exists (select 1 from public.project_tasks t
                    where t.project_id = p_project and t.discipline = 'electrical_automation'
                      and t.parent_id is null and t.archived_at is null and t.name = x.name);
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.seed_automation_tasks(uuid) from public, anon, authenticated;

create or replace function public.projects_seed_automation_tasks() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.seed_automation_tasks(new.id);
  return new;
end $$;
revoke execute on function public.projects_seed_automation_tasks() from public, anon, authenticated;
drop trigger if exists projects_seed_automation_tasks on public.projects;
create trigger projects_seed_automation_tasks after insert on public.projects
  for each row execute function public.projects_seed_automation_tasks();

-- ─── Switch every project over ──────────────────────────────────────────────────
do $$
declare p record;
begin
  for p in select id, project_code from public.projects loop
    perform public.seed_automation_tasks(p.id);

    -- 2260301: carry the old tree's approved progress over (only while the old tree is still live).
    if p.project_code = '2260301' then
      with recursive old as (
        select t.id, t.parent_id, t.wbs, coalesce(t.weight, 1) as w, t.progress
        from public.project_tasks t
        where t.project_id = p.id and t.discipline = 'electrical_automation' and t.archived_at is null
          and not (t.parent_id is null and t.name = any (public.automation_task_names()))
      ),
      -- each old node of interest ("anchor") and the share every leaf below it has in its progress
      share as (
        select o.id as anchor, o.id, 1.0::numeric as s from old o
        union all
        select sh.anchor, c.id, sh.s * c.w / (select sum(x.w) from old x where x.parent_id = c.parent_id)
        from share sh join old c on c.parent_id = sh.id
      ),
      node as (
        select o.wbs, o.w, sum(sh.s * l.progress) as progress
        from old o join share sh on sh.anchor = o.id join old l on l.id = sh.id
        where not exists (select 1 from old k where k.parent_id = l.id)
        group by o.id, o.wbs, o.w
      ),
      -- new task ← old WBS numbers (weighted by the old weights)
      map(name, wbs) as (values
        ('Panel Arrangement & Wiring Diagram', '1'), ('Panel Arrangement & Wiring Diagram', '2'),
        ('IO List & Load List', '3'), ('IO List & Load List', '5'),
        ('Item List & Automation Configuration', '4'), ('Item List & Automation Configuration', '6'),
        ('Function Analysis', '7'),
        ('PLC Programming', '8.1'),
        ('HMI Programming', '8.2')
      ),
      rolled as (
        select m.name, sum(n.progress * n.w) / sum(n.w) as progress
        from map m join node n on n.wbs = m.wbs
        group by m.name
      )
      update public.project_tasks t
      set progress = (select s from unnest(array[0, 0.2, 0.5, 0.8, 1]::numeric[]) s order by abs(s - r.progress), s limit 1),
          updated_at = now()
      from rolled r
      where t.project_id = p.id and t.discipline = 'electrical_automation' and t.parent_id is null
        and t.archived_at is null and t.name = r.name;
    end if;

    -- Archive every other Automation task of the project (children of archived tasks stay with them).
    update public.project_tasks t set archived_at = now(), updated_at = now()
    where t.project_id = p.id and t.discipline = 'electrical_automation' and t.archived_at is null
      and not (t.parent_id is null and t.name = any (public.automation_task_names()));
  end loop;
end $$;

-- Pending progress proposals on archived tasks can no longer be acted on: mark them superseded.
update public.task_progress_updates u set status = 'superseded'
from public.project_tasks t
where t.id = u.task_id and t.archived_at is not null and u.status = 'pending';

-- ─── TV dashboard: only projects with something to show ─────────────────────────
-- Every project now has tasks, so the progress cards keep projects with hours this month or any approved progress.
create or replace function public.weave_dashboard(p_date date default null) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_base jsonb := public.weave_dashboard_base(p_date);
  d date := (v_base->>'date')::date;
  m_start date := date_trunc('month', d)::date;
  v_projects jsonb;
begin
  select coalesce(jsonb_agg(x.row order by x.hours desc, x.code), '[]'::jsonb) into v_projects
  from (
    select y.code, y.hours, y.row
    from (
      select p.project_code as code,
             coalesce((select sum(w.hours) from public.work_logs w
                       where w.project_id = p.id and not w.is_leave and w.hours > 0 and w.log_date between m_start and d), 0) as hours,
             jsonb_build_object('code', p.project_code, 'name', p.name) || public.project_progress(p.id)
               || jsonb_build_object('hours_month', round(coalesce((select sum(w.hours) from public.work_logs w
                       where w.project_id = p.id and not w.is_leave and w.hours > 0 and w.log_date between m_start and d), 0), 1)) as row,
             exists (select 1 from public.project_tasks t where t.project_id = p.id and t.archived_at is null and t.progress > 0) as has_progress
      from public.projects p
      where p.is_active and exists (select 1 from public.project_tasks t where t.project_id = p.id and t.archived_at is null)
    ) y
    where y.hours > 0 or y.has_progress
    order by y.hours desc, y.code
    limit 6
  ) x;
  return v_base || jsonb_build_object('project_progress', v_projects);
end;
$$;
revoke execute on function public.weave_dashboard(date) from public;
grant execute on function public.weave_dashboard(date) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
