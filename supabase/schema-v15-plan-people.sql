-- Migration v15: who does each work type — the lanes ("Tim") of the Rencana Gantt (PROJECT_HOURS_DASHBOARD.md §13.15).
-- Run once in the Weave Supabase project's SQL Editor, AFTER v14. Safe to run again.
--
--   ph_plan_apply's task changes take "people": [profile_id, …] (Automation division only), saved in ph_plan_people
--   (v12) as field 'people' of the batch, so "Batalkan simpanan" undoes it like dates. ph_plan_get already returns them.
--   ph_team() — the Automation people, named as the Log Harian names them (first name, + last initial when two share it),
--   for the lanes and the PIC picker. Viewers of Project Hours only.

create or replace function private.ph_plan_set_task(p_batch bigint, p_project uuid, p_task uuid, p jsonb, p_reason text, p_undo_of bigint)
returns int language plpgsql set search_path = '' as $$
declare
  o public.ph_plan_tasks;
  n public.ph_plan_tasks;
  k int := 0;
  v_old uuid[];
  v_new uuid[];
begin
  select * into o from public.ph_plan_tasks where task_id = p_task and project_id = p_project;
  if o.task_id is null then
    raise exception 'Tipe pekerjaan tidak ada di plan proyek ini.' using errcode = '22023';
  end if;
  n := o;
  if p ? 'start' then n.start_date := (p ->> 'start')::date; end if;
  if p ? 'finish' then n.finish_date := (p ->> 'finish')::date; end if;
  if p ? 'duration_days' then n.duration_days := (p ->> 'duration_days')::int; end if;
  if p ? 'mode' then n.mode := p ->> 'mode'; end if;
  if p ? 'constraint_type' then n.constraint_type := coalesce(p ->> 'constraint_type', 'asap'); end if;
  if p ? 'constraint_date' then n.constraint_date := (p ->> 'constraint_date')::date; end if;
  if n.constraint_type in ('asap', 'alap') then n.constraint_date := null; end if;
  if p ? 'allocated_hours' then n.allocated_hours := (p ->> 'allocated_hours')::numeric; end if;
  if (n.start_date is null) <> (n.finish_date is null) or n.finish_date < n.start_date then
    raise exception 'Tanggal tidak valid untuk tipe %: selesai sebelum mulai.', o.type_slot using errcode = '22023';
  end if;
  if n.constraint_type not in ('asap', 'alap') and n.constraint_date is null then
    raise exception 'Constraint % butuh tanggal.', upper(n.constraint_type) using errcode = '22023';
  end if;
  -- Dates changed without a duration: the duration follows them, in working days of the company calendar.
  if not p ? 'duration_days' and (o.start_date, o.finish_date) is distinct from (n.start_date, n.finish_date) then
    n.duration_days := case when n.start_date is null then null else greatest(1, private.ph_workdays(n.start_date, n.finish_date,
      (select s.workdays_per_week from public.ph_settings s where s.upload_id = private.ph_current()))) end;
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
    elsif c.field = 'dates' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, c.old, 'undo', v_last);
    elsif c.field = 'constraint' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, c.old, 'undo', v_last);
    elsif c.field = 'people' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, jsonb_build_object('people', c.old -> 'people'), 'undo', v_last);
    elsif c.field = 'hours' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, jsonb_build_object('allocated_hours', c.old -> 'hours'), 'undo', v_last);
    end if;
  end loop;
  -- Nothing to reverse any more (the fields were changed back by hand): still mark the batch as undone.
  if not exists (select 1 from public.ph_plan_changes where batch_id = v_batch) then
    insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
    values (v_batch, auth.uid(), p_project, null, 'noop', null, null, 'undo', v_last);
  end if;
  perform private.ph_plan_finish(p_project);
  return public.ph_plan_get(p_project);
end $$;

create or replace function public.ph_team() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.ph_can('view') then
    raise exception 'Project Hours belum dibuka untuk badge Anda.' using errcode = '42501';
  end if;
  return (with people as (
      select pr.id, pr.full_name, x.w[1] as first, x.w[cardinality(x.w)] as last, cardinality(x.w) as n
      from public.profiles pr cross join lateral (select regexp_split_to_array(btrim(pr.full_name), '\s+') as w) x
      where lower(btrim(coalesce(pr.division, ''))) = 'automation' and btrim(pr.full_name) <> ''
    ),
    named as (
      select p.id, p.full_name,
        case when count(*) over (partition by lower(p.first)) > 1 and p.n > 1 then p.first || ' ' || upper(left(p.last, 1)) || '.' else p.first end as name
      from people p
    )
    select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'full_name', n.full_name, 'name', n.name) order by n.name), '[]'::jsonb)
    from named n);
end $$;

revoke all on all functions in schema private from public, anon, authenticated;
revoke all on function public.ph_plan_undo(uuid, int), public.ph_team() from public, anon;
grant execute on function public.ph_plan_undo(uuid, int), public.ph_team() to authenticated;

notify pgrst, 'reload schema';
