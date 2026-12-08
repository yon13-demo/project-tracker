-- Migration v22: Rencana batch 3 (REWORK-PLAN.md phase I3, GANTT_RESEARCH.md §8 #15 step 2 and #18).
-- Run once in the Weave Supabase project's SQL Editor, AFTER v21. Safe to run again.
--
-- What it does:
--   1. Split work types (#18, owner 8 Dec: "every type should be able to do that"): ph_plan_segments holds the parts of a
--      planned type that is paused and continued later (two or more parts; one part = not split). The type's start and
--      finish stay its envelope (first start, last finish); its duration counts only the parts' working days.
--      ph_plan_apply's task changes take "segments": [{start, finish}, …], saved in the same batch as field 'segments',
--      so "Batalkan simpanan" undoes it like dates. Dates changed WITHOUT segments (an MS Project sync) make the type one
--      bar again. ph_plan_get returns the parts.
--   2. Availability (#15 step 2, owner 8 Dec: a view of its own, not on the main chart): public.ph_availability(from, to)
--      — the Automation people's days off from Weave's Log Harian (leave entries), the attendance copy (approved leave)
--      and ph_leave. Two levels: planners and admins see who is off on which day; other Project Hours viewers see only how
--      many people are off per day. Nobody gets the kind of leave (sick, annual, …): that is HR's, not the plan's.

-- ─── 1. Split work types ────────────────────────────────────────────────────────
create table if not exists public.ph_plan_segments (
  task_id uuid not null references public.ph_plan_tasks(task_id) on delete cascade,
  seq int not null,
  start_date date not null,
  finish_date date not null,
  primary key (task_id, seq),
  check (finish_date >= start_date)
);
alter table public.ph_plan_segments enable row level security;
revoke all on public.ph_plan_segments from public, anon, authenticated;

-- The parts of a type as stored: [{start, finish}, …] in order ('[]' when not split).
create or replace function private.ph_plan_segments_of(p_task uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('start', s.start_date, 'finish', s.finish_date) order by s.seq), '[]'::jsonb)
  from public.ph_plan_segments s where s.task_id = p_task;
$$;

-- v15's ph_plan_set_task, plus the parts of a split type.
create or replace function private.ph_plan_set_task(p_batch bigint, p_project uuid, p_task uuid, p jsonb, p_reason text, p_undo_of bigint)
returns int language plpgsql set search_path = '' as $$
declare
  o public.ph_plan_tasks;
  n public.ph_plan_tasks;
  k int := 0;
  v_old uuid[];
  v_new uuid[];
  v_seg_old jsonb;
  v_seg_new jsonb;
  v_wd numeric;
  e jsonb;
  v_prev date;
  i int := 0;
begin
  select * into o from public.ph_plan_tasks where task_id = p_task and project_id = p_project;
  if o.task_id is null then
    raise exception 'Tipe pekerjaan tidak ada di plan proyek ini.' using errcode = '22023';
  end if;
  v_wd := (select s.workdays_per_week from public.ph_settings s where s.upload_id = private.ph_current());
  n := o;
  if p ? 'start' then n.start_date := (p ->> 'start')::date; end if;
  if p ? 'finish' then n.finish_date := (p ->> 'finish')::date; end if;
  if p ? 'duration_days' then n.duration_days := (p ->> 'duration_days')::int; end if;
  if p ? 'mode' then n.mode := p ->> 'mode'; end if;
  if p ? 'constraint_type' then n.constraint_type := coalesce(p ->> 'constraint_type', 'asap'); end if;
  if p ? 'constraint_date' then n.constraint_date := (p ->> 'constraint_date')::date; end if;
  if n.constraint_type in ('asap', 'alap') then n.constraint_date := null; end if;
  if p ? 'allocated_hours' then n.allocated_hours := (p ->> 'allocated_hours')::numeric; end if;

  -- The parts: two or more in date order with a pause between them; they set the envelope. One part = not split.
  v_seg_old := private.ph_plan_segments_of(p_task);
  if p ? 'segments' then
    v_seg_new := coalesce(nullif(p -> 'segments', 'null'::jsonb), '[]'::jsonb);
    if jsonb_typeof(v_seg_new) <> 'array' then
      raise exception 'Bagian tipe % harus berupa daftar.', o.type_slot using errcode = '22023';
    end if;
    if jsonb_array_length(v_seg_new) < 2 then v_seg_new := '[]'::jsonb; end if;
    -- any order in, date order out; then each part must end before the next starts, with at least a day between
    if jsonb_array_length(v_seg_new) >= 2 then
      v_seg_new := (select jsonb_agg(x order by (x ->> 'start')::date nulls first) from jsonb_array_elements(v_seg_new) x);
    end if;
    for e in select x from jsonb_array_elements(v_seg_new) x loop
      i := i + 1;
      if (e ->> 'start') is null or (e ->> 'finish') is null or (e ->> 'finish')::date < (e ->> 'start')::date then
        raise exception 'Bagian % tipe % tidak valid: selesai sebelum mulai.', i, o.type_slot using errcode = '22023';
      end if;
      if v_prev is not null and (e ->> 'start')::date <= v_prev + 1 then
        raise exception 'Bagian tipe % harus berurutan dengan jeda di antaranya.', o.type_slot using errcode = '22023';
      end if;
      v_prev := (e ->> 'finish')::date;
    end loop;
    if jsonb_array_length(v_seg_new) >= 2 then
      v_seg_new := (select jsonb_agg(jsonb_build_object('start', (x ->> 'start')::date, 'finish', (x ->> 'finish')::date) order by (x ->> 'start')::date)
                    from jsonb_array_elements(v_seg_new) x);
      n.start_date := (v_seg_new -> 0 ->> 'start')::date;
      n.finish_date := (v_seg_new -> -1 ->> 'finish')::date;
    end if;
  elsif v_seg_old <> '[]'::jsonb and (o.start_date, o.finish_date) is distinct from (n.start_date, n.finish_date) then
    v_seg_new := '[]'::jsonb;   -- dates replaced without their parts (e.g. an MS Project sync): one bar again
  else
    v_seg_new := v_seg_old;
  end if;

  if (n.start_date is null) <> (n.finish_date is null) or n.finish_date < n.start_date then
    raise exception 'Tanggal tidak valid untuk tipe %: selesai sebelum mulai.', o.type_slot using errcode = '22023';
  end if;
  if n.constraint_type not in ('asap', 'alap') and n.constraint_date is null then
    raise exception 'Constraint % butuh tanggal.', upper(n.constraint_type) using errcode = '22023';
  end if;
  -- Dates changed without a duration: the duration follows them, in working days of the company calendar; a split
  -- type counts only its parts.
  if not p ? 'duration_days' and ((o.start_date, o.finish_date) is distinct from (n.start_date, n.finish_date) or v_seg_new is distinct from v_seg_old) then
    n.duration_days := case when n.start_date is null then null
      when jsonb_array_length(v_seg_new) >= 2 then greatest(1, (select sum(private.ph_workdays((x ->> 'start')::date, (x ->> 'finish')::date, v_wd)) from jsonb_array_elements(v_seg_new) x)::int)
      else greatest(1, private.ph_workdays(n.start_date, n.finish_date, v_wd)) end;
  end if;

  if (o.start_date, o.finish_date, o.duration_days) is distinct from (n.start_date, n.finish_date, n.duration_days) then
    insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, p_task, 'dates',
      jsonb_build_object('start', o.start_date, 'finish', o.finish_date, 'duration_days', o.duration_days),
      jsonb_build_object('start', n.start_date, 'finish', n.finish_date, 'duration_days', n.duration_days), p_reason, p_undo_of);
    k := k + 1;
  end if;
  if (o.mode, o.constraint_type, o.constraint_date) is distinct from (n.mode, n.constraint_type, n.constraint_date) then
    insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, p_task, 'constraint',
      jsonb_build_object('mode', o.mode, 'constraint_type', o.constraint_type, 'constraint_date', o.constraint_date),
      jsonb_build_object('mode', n.mode, 'constraint_type', n.constraint_type, 'constraint_date', n.constraint_date), p_reason, p_undo_of);
    k := k + 1;
  end if;
  if o.allocated_hours is distinct from n.allocated_hours then
    insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, p_task, 'hours', jsonb_build_object('hours', o.allocated_hours),
      jsonb_build_object('hours', n.allocated_hours), p_reason, p_undo_of);
    k := k + 1;
  end if;
  if k > 0 then
    update public.ph_plan_tasks set start_date = n.start_date, finish_date = n.finish_date, duration_days = n.duration_days,
      mode = n.mode, constraint_type = n.constraint_type, constraint_date = n.constraint_date, allocated_hours = n.allocated_hours,
      updated_at = now(), updated_by = auth.uid()
    where task_id = p_task;
  end if;
  if v_seg_new is distinct from v_seg_old then
    delete from public.ph_plan_segments where task_id = p_task;
    insert into public.ph_plan_segments (task_id, seq, start_date, finish_date)
      select p_task, x.ord::int, (x.e ->> 'start')::date, (x.e ->> 'finish')::date from jsonb_array_elements(v_seg_new) with ordinality x(e, ord);
    insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, p_task, 'segments', jsonb_build_object('segments', v_seg_old),
      jsonb_build_object('segments', v_seg_new), p_reason, p_undo_of);
    update public.ph_plan_tasks set updated_at = now(), updated_by = auth.uid() where task_id = p_task;
    k := k + 1;
  end if;
  -- Who does the work type (the lanes of the Rencana Gantt): a set of Automation people, replaced as a whole.
  if p ? 'people' then
    select coalesce(array_agg(distinct x::uuid order by x::uuid), '{}') into v_new
    from jsonb_array_elements_text(coalesce(nullif(p -> 'people', 'null'::jsonb), '[]'::jsonb)) x;
    if exists (select 1 from unnest(v_new) u where not exists (select 1 from public.profiles pr where pr.id = u
                 and lower(btrim(coalesce(pr.division, ''))) = 'automation')) then
      raise exception 'PIC harus orang divisi Automation.' using errcode = '22023';
    end if;
    select coalesce(array_agg(pe.profile_id order by pe.profile_id), '{}') into v_old from public.ph_plan_people pe where pe.task_id = p_task;
    if v_old is distinct from v_new then
      delete from public.ph_plan_people where task_id = p_task and profile_id <> all (v_new);
      insert into public.ph_plan_people (task_id, profile_id) select p_task, u from unnest(v_new) u on conflict do nothing;
      insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
      values (p_batch, auth.uid(), p_project, p_task, 'people', jsonb_build_object('people', to_jsonb(v_old)),
        jsonb_build_object('people', to_jsonb(v_new)), p_reason, p_undo_of);
      update public.ph_plan_tasks set updated_at = now(), updated_by = auth.uid() where task_id = p_task;
      k := k + 1;
    end if;
  end if;
  return k;
end $$;

-- v15's ph_plan_undo, plus the parts.
create or replace function public.ph_plan_undo(p_project uuid, p_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_last bigint;
  v_batch bigint;
  c record;
begin
  perform private.ph_plan_lock(p_project, p_version);
  select max(e.batch_id) into v_last from public.ph_plan_changes e
  where e.project_id = p_project and e.reason = 'edit'
    and not exists (select 1 from public.ph_plan_changes u where u.project_id = p_project and u.undo_of = e.batch_id);
  if v_last is null then
    raise exception 'Tidak ada perubahan yang bisa dibatalkan.' using errcode = 'P0002';
  end if;
  v_batch := nextval('public.ph_plan_batch_seq');
  for c in select * from public.ph_plan_changes where batch_id = v_last order by id desc loop
    if c.field = 'link' then
      perform private.ph_plan_set_link(v_batch, p_project, (coalesce(c.old, c.new) ->> 'from_task')::uuid, (coalesce(c.old, c.new) ->> 'to_task')::uuid,
        c.old, 'undo', v_last);
    elsif c.field = 'segments' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, jsonb_build_object('segments', c.old -> 'segments'), 'undo', v_last);
    elsif c.field = 'dates' then
      -- the parts as they are now (already put back above when they changed too): only the envelope moves
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id,
        case when private.ph_plan_segments_of(c.task_id) <> '[]'::jsonb then c.old || jsonb_build_object('segments', private.ph_plan_segments_of(c.task_id)) else c.old end,
        'undo', v_last);
    elsif c.field = 'constraint' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, c.old, 'undo', v_last);
    elsif c.field = 'people' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, jsonb_build_object('people', c.old -> 'people'), 'undo', v_last);
    elsif c.field = 'hours' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, jsonb_build_object('allocated_hours', c.old -> 'hours'), 'undo', v_last);
    end if;
  end loop;
  if not exists (select 1 from public.ph_plan_changes where batch_id = v_batch) then
    insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
    values (v_batch, auth.uid(), p_project, null, 'noop', null, null, 'undo', v_last);
  end if;
  perform private.ph_plan_finish(p_project);
  return public.ph_plan_get(p_project);
end $$;

-- v12's ph_plan_get, plus the parts of split types.
create or replace function public.ph_plan_get(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.ph_can('view') then
    raise exception 'Project Hours belum dibuka untuk badge Anda.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Project Weave tidak ditemukan.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'project', (select jsonb_build_object('id', pr.id, 'code', pr.project_code, 'name', pr.name, 'company', nullif(pr.company, ''))
                from public.projects pr where pr.id = p_project),
    'can_plan', private.ph_can('plan'),
    'plan', (select jsonb_build_object('version', pp.version, 'seeded_upload', pp.seeded_upload, 'seeded_at', pp.seeded_at,
               'proposal_upload', pp.proposal_upload, 'updated_at', pp.updated_at,
               'updated_by', (select pr.full_name from public.profiles pr where pr.id = pp.updated_by))
             from public.ph_plan_projects pp where pp.project_id = p_project),
    'tasks', (select coalesce(jsonb_agg(jsonb_build_object('task_id', p.task_id, 'type_slot', p.type_slot, 'name', t.name,
                'start', p.start_date, 'finish', p.finish_date, 'duration_days', p.duration_days, 'allocated_hours', p.allocated_hours,
                'mode', p.mode, 'constraint_type', p.constraint_type, 'constraint_date', p.constraint_date, 'progress', t.progress,
                'segments', private.ph_plan_segments_of(p.task_id))
              order by p.type_slot), '[]'::jsonb)
              from public.ph_plan_tasks p join public.project_tasks t on t.id = p.task_id where p.project_id = p_project),
    'links', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'from_task', l.from_task, 'to_task', l.to_task,
                'from_slot', f.type_slot, 'to_slot', t.type_slot, 'type', l.link_type, 'lag_days', l.lag_days, 'active', l.active)
              order by t.type_slot, f.type_slot), '[]'::jsonb)
              from public.ph_plan_links l join public.ph_plan_tasks f on f.task_id = l.from_task
              join public.ph_plan_tasks t on t.task_id = l.to_task where l.project_id = p_project),
    'people', (select coalesce(jsonb_agg(jsonb_build_object('task_id', pe.task_id, 'profile_id', pe.profile_id,
                 'name', pr.full_name, 'share', pe.share) order by p.type_slot, pr.full_name), '[]'::jsonb)
               from public.ph_plan_people pe join public.ph_plan_tasks p on p.task_id = pe.task_id
               join public.profiles pr on pr.id = pe.profile_id where p.project_id = p_project),
    'baseline', (select jsonb_build_object('id', b.id, 'taken_at', b.taken_at, 'upload_id', b.upload_id, 'tasks', b.tasks,
                   'count', (select count(*) from public.ph_plan_baselines x where x.project_id = p_project))
                 from public.ph_plan_baselines b where b.project_id = p_project and b.is_current),
    'signals', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'task_id', s.task_id, 'kind', s.kind, 'note', s.note,
                  'set_by', (select pr.full_name from public.profiles pr where pr.id = s.set_by), 'set_at', s.set_at) order by s.id), '[]'::jsonb)
                from public.ph_plan_signals s join public.ph_plan_tasks p on p.task_id = s.task_id
                where p.project_id = p_project and s.cleared_at is null),
    'changes', (select coalesce(jsonb_agg(x.j order by x.id desc), '[]'::jsonb) from (
                  select c.id, jsonb_build_object('batch_id', c.batch_id, 'at', c.at, 'task_id', c.task_id, 'field', c.field,
                    'old', c.old, 'new', c.new, 'reason', c.reason,
                    'by', (select pr.full_name from public.profiles pr where pr.id = c.by)) as j
                  from public.ph_plan_changes c where c.project_id = p_project order by c.id desc limit 50) x)
  );
end $$;

-- ─── 2. Availability ────────────────────────────────────────────────────────────
-- The Automation people's days off between two dates. Planners and admins: who, on which day (half days from ph_leave).
-- Other viewers: how many per day. Never the kind of leave.
create or replace function public.ph_availability(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_names boolean;
begin
  if not (private.ph_can('view') or public.is_admin()) then
    raise exception 'Project Hours belum dibuka untuk akun Anda.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'Rentang tanggal tidak valid (paling lama 400 hari).' using errcode = '22023';
  end if;
  v_names := private.ph_can('plan') or public.is_admin();
  return (with
    team as (select pr.id from public.profiles pr where lower(btrim(coalesce(pr.division, ''))) = 'automation'),
    off as (
      select w.user_id as id, w.log_date as day, false as half
      from public.work_logs w where w.is_leave and w.log_date between p_from and p_to and w.user_id in (select id from team)
      union all
      select a.user_id, a.work_date, false
      from public.attendance_days a where a.leave_type is not null and btrim(a.leave_type) <> '' and a.work_date between p_from and p_to
        and a.user_id in (select id from team)
      union all
      select l.profile_id, l.day, l.half_day
      from public.ph_leave l where l.day between p_from and p_to and l.profile_id in (select id from team)
    ),
    per as (select id, day, bool_and(half) as half from off group by id, day)
    select case when v_names then jsonb_build_object('level', 'names', 'people',
        (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'days', q.days)), '[]'::jsonb)
         from (select id, jsonb_agg(jsonb_build_object('day', day, 'half', half) order by day) as days from per group by id) q))
      else jsonb_build_object('level', 'counts', 'counts',
        (select coalesce(jsonb_agg(jsonb_build_object('day', c.day, 'n', c.n) order by c.day), '[]'::jsonb)
         from (select day, count(*) as n from per group by day) c)) end);
end $$;

revoke all on all functions in schema private from public, anon, authenticated;
revoke all on function public.ph_plan_undo(uuid, int), public.ph_plan_get(uuid), public.ph_availability(date, date) from public, anon;
grant execute on function public.ph_plan_undo(uuid, int), public.ph_plan_get(uuid), public.ph_availability(date, date) to authenticated;

notify pgrst, 'reload schema';
