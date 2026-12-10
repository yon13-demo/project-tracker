-- Migration v34: Admin reset/delete controls for force-modified opening hours & progress overrides,
-- plus same-day tie-breaker fix in set_task_progress / ph_project / ph_curve so lowering progress
-- on the same day (e.g. 100% -> 0%) takes effect immediately everywhere.
-- Run once in the Weave Supabase project's SQL Editor, AFTER v33 (and v33b). Safe to run again.

-- ─── 1. Upgrade set_task_progress: replace same-day 'Diatur admin' row instead of leaving stale higher % ─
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
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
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

  -- Remove any earlier same-day 'Diatur admin' entry so reverting 100% -> 0% on the same day never leaves a ghost 100%.
  delete from public.task_progress_updates
    where task_id = p_task and log_date = v_today and status = 'approved' and note = 'Diatur admin';

  insert into public.task_progress_updates (task_id, user_id, log_date, from_progress, to_progress, status, reviewed_by, reviewed_at, note)
  values (p_task, auth.uid(), v_today, v_from, p_progress, 'approved', auth.uid(), now(), 'Diatur admin');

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

-- ─── 2. Single-task admin override reset (delete 'Diatur admin' updates, restore employee progress, zero opening_hours) ─
create or replace function public.reset_task_admin_overrides(
  p_task uuid,
  p_reset_progress boolean default true,
  p_reset_hours boolean default true
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task record;
  v_deleted int := 0;
  v_new_prog numeric;
  v_new_oh numeric;
begin
  if not public.is_admin() then raise exception 'admins only' using errcode = '42501'; end if;

  select t.id, t.project_id, t.progress, coalesce(t.opening_hours, 0) as opening_hours
    into v_task
    from public.project_tasks t
    where t.id = p_task;
  if not found then raise exception 'task not found' using errcode = 'P0002'; end if;

  v_new_prog := v_task.progress;
  v_new_oh := case when coalesce(p_reset_hours, true) then 0 else v_task.opening_hours end;

  if coalesce(p_reset_progress, true) then
    delete from public.task_progress_updates
      where task_id = p_task and note = 'Diatur admin';
    get diagnostics v_deleted = row_count;

    select coalesce((
      select u.to_progress
        from public.task_progress_updates u
       where u.task_id = p_task and u.status = 'approved'
       order by u.log_date desc, u.created_at desc, u.to_progress desc
       limit 1
    ), 0) into v_new_prog;
  end if;

  update public.project_tasks
     set progress = v_new_prog,
         opening_hours = v_new_oh,
         updated_at = now()
   where id = p_task;

  insert into public.admin_logs (admin_id, action, details)
  values (auth.uid(), 'RESET_TASK_ADMIN_OVERRIDES', jsonb_build_object(
    'task_id', p_task, 'project_id', v_task.project_id,
    'reset_progress', coalesce(p_reset_progress, true),
    'reset_hours', coalesce(p_reset_hours, true),
    'progress_from', v_task.progress, 'progress_to', v_new_prog,
    'opening_hours_from', v_task.opening_hours, 'opening_hours_to', v_new_oh,
    'deleted_updates', v_deleted
  ));

  return jsonb_build_object(
    'task_id', p_task,
    'progress', v_new_prog,
    'opening_hours', v_new_oh,
    'deleted_updates', v_deleted
  );
end;
$$;

-- ─── 3. Project/discipline 1-click clear of opening_hours only ───────────────────
create or replace function public.reset_project_opening_hours(
  p_project uuid,
  p_discipline text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_disc text := nullif(btrim(coalesce(p_discipline, '')), '');
  v_total numeric := 0;
  v_cleared int := 0;
begin
  if not public.is_admin() then raise exception 'admins only' using errcode = '42501'; end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'project not found' using errcode = 'P0002';
  end if;

  select coalesce(sum(t.opening_hours), 0), count(*)
    into v_total, v_cleared
    from public.project_tasks t
   where t.project_id = p_project
     and t.archived_at is null
     and t.opening_hours > 0
     and (v_disc is null or t.discipline = v_disc);

  if v_cleared > 0 then
    update public.project_tasks
       set opening_hours = 0, updated_at = now()
     where project_id = p_project
       and archived_at is null
       and opening_hours > 0
       and (v_disc is null or discipline = v_disc);

    insert into public.admin_logs (admin_id, action, details)
    values (auth.uid(), 'RESET_PROJECT_OPENING_HOURS', jsonb_build_object(
      'project_id', p_project, 'discipline', v_disc,
      'cleared', v_cleared, 'total_cleared_hours', v_total
    ));
  end if;

  return jsonb_build_object('cleared', v_cleared, 'total_cleared_hours', v_total);
end;
$$;

-- ─── 4. Project/discipline 1-click reset of ALL admin overrides (progress + opening_hours) ─
create or replace function public.reset_project_admin_overrides(
  p_project uuid,
  p_discipline text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_disc text := nullif(btrim(coalesce(p_discipline, '')), '');
  v_rec record;
  v_deleted_total int := 0;
  v_deleted int := 0;
  v_tasks_reset int := 0;
  v_cleared_hours numeric := 0;
  v_restored numeric;
begin
  if not public.is_admin() then raise exception 'admins only' using errcode = '42501'; end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'project not found' using errcode = 'P0002';
  end if;

  for v_rec in
    select t.id, t.progress, coalesce(t.opening_hours, 0) as opening_hours,
      exists (select 1 from public.task_progress_updates u where u.task_id = t.id and u.note = 'Diatur admin') as has_admin_prog
    from public.project_tasks t
    where t.project_id = p_project
      and t.archived_at is null
      and (v_disc is null or t.discipline = v_disc)
  loop
    if not v_rec.has_admin_prog and v_rec.opening_hours <= 0 then
      continue;
    end if;

    v_restored := v_rec.progress;
    if v_rec.has_admin_prog then
      delete from public.task_progress_updates
        where task_id = v_rec.id and note = 'Diatur admin';
      get diagnostics v_deleted = row_count;
      v_deleted_total := v_deleted_total + v_deleted;

      select coalesce((
        select u.to_progress
          from public.task_progress_updates u
         where u.task_id = v_rec.id and u.status = 'approved'
         order by u.log_date desc, u.created_at desc, u.to_progress desc
         limit 1
      ), 0) into v_restored;
    end if;

    v_cleared_hours := v_cleared_hours + v_rec.opening_hours;

    update public.project_tasks
       set progress = v_restored,
           opening_hours = 0,
           updated_at = now()
     where id = v_rec.id;

    v_tasks_reset := v_tasks_reset + 1;
  end loop;

  if v_tasks_reset > 0 or v_deleted_total > 0 then
    insert into public.admin_logs (admin_id, action, details)
    values (auth.uid(), 'RESET_PROJECT_ADMIN_OVERRIDES', jsonb_build_object(
      'project_id', p_project, 'discipline', v_disc,
      'tasks_reset', v_tasks_reset, 'deleted_updates', v_deleted_total,
      'cleared_hours', v_cleared_hours
    ));
  end if;

  return jsonb_build_object(
    'tasks_reset', v_tasks_reset,
    'deleted_updates', v_deleted_total,
    'cleared_hours', v_cleared_hours
  );
end;
$$;

-- ─── 5. Tie-breaker fix in ph_project & ph_curve: latest created_at wins on same log_date ─
create or replace function public.ph_project(p_code text, p_discipline text default 'electrical_automation') returns jsonb
language plpgsql stable security definer set search_path = '' set jit = off as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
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
    select b.taken_at, b.tasks from public.ph_plan_baselines b where b.project_id = v_pid and b.discipline = v_disc and b.is_current
  ),
  raw_tasks as materialized (
    select t.id, t.parent_id, t.discipline, t.wbs, t.name, t.sort_order, coalesce(t.weight, 1) as weight,
      coalesce((select u.to_progress from public.task_progress_updates u
                where u.task_id = t.id and u.status = 'approved' and u.log_date <= v_today
                order by u.log_date desc, u.created_at desc, u.to_progress desc limit 1), t.progress) as self_progress,
      t.planned_start, t.planned_end, t.budget_hours, coalesce(t.opening_hours, 0) as opening_hours,
      not exists (select 1 from public.project_tasks c where c.parent_id = t.id and c.archived_at is null) as is_leaf
    from public.project_tasks t
    where t.project_id = v_pid and t.archived_at is null
  ),
  leaf_root as materialized (
    select rt.id, rt.self_progress, rt.weight,
      coalesce(p3.id, p2.id, p1.id, rt.id) as root_id
    from raw_tasks rt
    left join raw_tasks p1 on p1.id = rt.parent_id
    left join raw_tasks p2 on p2.id = p1.parent_id
    left join raw_tasks p3 on p3.id = p2.parent_id
    where rt.is_leaf
  ),
  root_prog as materialized (
    select lr.root_id,
      coalesce(sum(lr.self_progress * lr.weight) / nullif(sum(lr.weight), 0), 0) as rolled_progress
    from leaf_root lr
    group by lr.root_id
  ),
  task_rows as (
    select t.id, t.parent_id, t.discipline, t.wbs, t.name, t.sort_order,
      case when not t.is_leaf and t.parent_id is null and rp.root_id is not null then rp.rolled_progress
           else t.self_progress end as progress,
      case when pt.discipline = v_disc then pt.type_slot end as type_slot,
      case when pt.discipline = v_disc then pt.mode end as mode,
      case when pt.discipline = v_disc then pt.constraint_type end as constraint_type,
      case when pt.discipline = v_disc then pt.constraint_date end as constraint_date,
      coalesce(case when pt.discipline = v_disc then pt.start_date end, t.planned_start) as plan_start,
      coalesce(case when pt.discipline = v_disc then pt.finish_date end, t.planned_end) as plan_finish,
      coalesce(case when pt.discipline = v_disc then pt.allocated_hours end, t.budget_hours) as allocated,
      (select (be ->> 'start')::date from base, jsonb_array_elements(base.tasks) be where (be ->> 'task_id')::uuid = t.id limit 1) as base_start,
      (select (be ->> 'finish')::date from base, jsonb_array_elements(base.tasks) be where (be ->> 'task_id')::uuid = t.id limit 1) as base_finish,
      (select (be ->> 'hours')::numeric from base, jsonb_array_elements(base.tasks) be where (be ->> 'task_id')::uuid = t.id limit 1) as base_hours,
      t.opening_hours,
      (select coalesce(sum(h.hours), 0) from hrs h where h.task_id = t.id) + t.opening_hours as hours,
      (select min(h.log_date) from hrs h where h.task_id = t.id and h.hours > 0) as first_log,
      (select max(h.log_date) from hrs h where h.task_id = t.id and h.hours > 0) as last_log,
      (select max(u.to_progress) from public.task_progress_updates u where u.task_id = t.id and u.status = 'pending') as pending,
      (select coalesce(jsonb_agg(pr.full_name order by pr.full_name), '[]'::jsonb)
         from public.ph_plan_people pp join public.profiles pr on pr.id = pp.profile_id where pp.task_id = t.id) as pics,
      (select pr.full_name from hrs h join public.profiles pr on pr.id = h.user_id
         where h.task_id = t.id and h.hours > 0 order by h.log_date desc, pr.full_name limit 1) as last_pic,
      (select coalesce(jsonb_agg(s.kind order by s.kind), '[]'::jsonb)
         from public.ph_plan_signals s where s.task_id = t.id and s.cleared_at is null) as signals
    from raw_tasks t
    left join root_prog rp on rp.root_id = t.id
    left join public.ph_plan_tasks pt on pt.task_id = t.id
  )
  select jsonb_build_object(
    'discipline', private.ph_discipline_meta(v_disc),
    'today', v_today,
    'project', (select jsonb_build_object('id', p.id, 'code', p.project_code, 'name', p.name, 'client', p.company,
                  'description', p.description, 'active', p.is_active) from public.projects p where p.id = v_pid),
    'plan', (select jsonb_build_object('version', pp.version, 'seeded_at', pp.seeded_at, 'updated_at', pp.updated_at,
                  'proposal_upload', pp.proposal_upload, 'baseline_at', (select taken_at from base))
             from public.ph_plan_projects pp where pp.project_id = v_pid and pp.discipline = v_disc),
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
                order by l.id) from public.ph_plan_links l where l.project_id = v_pid and l.discipline = v_disc and l.active), '[]'::jsonb),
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
      from (select * from public.ph_plan_changes c where c.project_id = v_pid and c.discipline = v_disc and c.at >= now() - interval '14 days'
            order by c.id desc limit 40) c
      left join public.profiles pr on pr.id = c.by), '[]'::jsonb)
  ) into v_out;
  return v_out;
end $$;

create or replace function public.ph_curve(p_project uuid, p_discipline text default 'electrical_automation') returns jsonb
language plpgsql stable security definer set search_path = '' set jit = off as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  v_div text := private.ph_division_match(v_disc);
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
  where t.project_id = p_project and t.discipline = v_disc and t.archived_at is null;

  with
  types as materialized (
    select t.id, coalesce(pt.allocated_hours, t.budget_hours, 0)::numeric as alloc,
      coalesce(pt.start_date, t.planned_start) as start_date, t.progress
    from public.project_tasks t
    left join public.ph_plan_tasks pt on pt.task_id = t.id and pt.discipline = v_disc
    where t.project_id = p_project and t.parent_id is null and t.discipline = v_disc and t.archived_at is null
  ),
  leaves as materialized (
    select t.id, coalesce(p3.id, p2.id, p1.id, t.id) as root_id, coalesce(t.weight, 1)::numeric as weight, t.progress
    from public.project_tasks t
    left join public.project_tasks p1 on p1.id = t.parent_id
    left join public.project_tasks p2 on p2.id = p1.parent_id
    left join public.project_tasks p3 on p3.id = p2.parent_id
    where t.project_id = p_project and t.discipline = v_disc and t.archived_at is null
      and coalesce(p3.id, p2.id, p1.id, t.id) in (select id from types)
      and not exists (select 1 from public.project_tasks c where c.parent_id = t.id and c.archived_at is null)
  ),
  leaf_weights as materialized (
    select root_id, nullif(sum(weight), 0) as total_w from leaves group by root_id
  ),
  hrs as materialized (
    select h.log_date, h.hours
    from private.ph_task_hours(p_project) h
    join public.project_tasks t on t.id = h.task_id
    left join public.project_tasks p1 on p1.id = t.parent_id
    left join public.project_tasks p2 on p2.id = p1.parent_id
    left join public.project_tasks p3 on p3.id = p2.parent_id
    join public.profiles pr on pr.id = h.user_id
    where t.discipline = v_disc
      and coalesce(p3.id, p2.id, p1.id, t.id) in (select id from types)
      and lower(btrim(coalesce(pr.division, ''))) = v_div
      and h.hours > 0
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
                      (select sum(lf.weight * coalesce(
                          (select u.to_progress from public.task_progress_updates u
                           where u.task_id = lf.id and u.status = 'approved' and u.log_date <= w.w + 6
                           order by u.log_date desc, u.created_at desc, u.to_progress desc limit 1),
                          case when w.w + 6 >= v_today and not exists (select 1 from public.task_progress_updates u2
                            where u2.task_id = lf.id and u2.status = 'approved') then lf.progress end, 0))
                        / lw.total_w
                       from leaves lf join leaf_weights lw on lw.root_id = lf.root_id
                       where lf.root_id = ty.id), 0)), 0), 1)
                   from types ty))
      order by w.w) from wk w where w.w <= v_today), '[]'::jsonb))
  into v_out;
  return v_out;
end $$;

-- ─── 6. Grants & schema reload ─────────────────────────────────────────────────
revoke all on function
  public.set_task_progress(uuid, numeric, boolean),
  public.reset_task_admin_overrides(uuid, boolean, boolean),
  public.reset_project_opening_hours(uuid, text),
  public.reset_project_admin_overrides(uuid, text),
  public.ph_project(text, text),
  public.ph_curve(uuid, text)
  from public, anon;

grant execute on function
  public.set_task_progress(uuid, numeric, boolean),
  public.reset_task_admin_overrides(uuid, boolean, boolean),
  public.reset_project_opening_hours(uuid, text),
  public.reset_project_admin_overrides(uuid, text),
  public.ph_project(text, text),
  public.ph_curve(uuid, text)
  to authenticated;

notify pgrst, 'reload schema';
