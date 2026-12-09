-- Migration v26: how a work type's hours are split between its PICs (owner 9 Dec 2026: "let's do PIC split").
-- Run once in the Weave Supabase project's SQL Editor, AFTER v25. Safe to run again.
--
-- ph_plan_people.share has existed since v12 (null = an equal part), but a save could only send the people, so every save
-- made the split equal again. Now a task change may carry "shares": {profile_id: share | null}, a share between 0 and 1
-- for some PICs; the rest of the hours goes equally to the PICs without one. Saved, logged (field 'shares') and undone like
-- the other fields. ph_plan_get already returns each PIC's share.
--   private.ph_plan_set_task   v22's, then the shares (the v22 body is kept as private.ph_plan_set_task_v22)
--   public.ph_plan_undo        v22's, plus 'shares'

do $$
begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'private' and p.proname = 'ph_plan_set_task_v22') then
    alter function private.ph_plan_set_task(bigint, uuid, uuid, jsonb, text, bigint) rename to ph_plan_set_task_v22;
  end if;
end $$;

create or replace function private.ph_plan_set_task(p_batch bigint, p_project uuid, p_task uuid, p jsonb, p_reason text, p_undo_of bigint)
returns int language plpgsql set search_path = '' as $$
declare
  k int;
  v_old jsonb;
  v_new jsonb;
  v_sum numeric;
  v_n int;
  v_set int;
  e record;
begin
  k := private.ph_plan_set_task_v22(p_batch, p_project, p_task, p - 'shares', p_reason, p_undo_of);
  if not p ? 'shares' then return k; end if;
  if jsonb_typeof(coalesce(p -> 'shares', '{}'::jsonb)) <> 'object' then
    raise exception 'Pembagian jam harus berupa {PIC: bagian}.' using errcode = '22023';
  end if;
  -- only the PICs the type has now (people were set above)
  for e in select key, value from jsonb_each(coalesce(p -> 'shares', '{}'::jsonb)) loop
    if e.value <> 'null'::jsonb and (jsonb_typeof(e.value) <> 'number' or (e.value::text)::numeric <= 0 or (e.value::text)::numeric > 1) then
      raise exception 'Bagian jam PIC harus antara 0 dan 100%%.' using errcode = '22023';
    end if;
    if not exists (select 1 from public.ph_plan_people where task_id = p_task and profile_id::text = e.key) then
      raise exception 'Bagian jam hanya untuk PIC tipe ini.' using errcode = '22023';
    end if;
  end loop;
  select count(*), count(*) filter (where s.v is not null), coalesce(sum(s.v), 0) into v_n, v_set, v_sum
  from public.ph_plan_people pe
  left join lateral (select round(((p -> 'shares' ->> pe.profile_id::text))::numeric, 3) as v) s on true
  where pe.task_id = p_task;
  if v_sum > 1.001 or (v_set = v_n and v_n > 0 and abs(v_sum - 1) > 0.001) then
    raise exception 'Bagian jam PIC harus berjumlah 100%%.' using errcode = '22023';
  end if;
  select coalesce(jsonb_object_agg(pe.profile_id::text, pe.share), '{}'::jsonb) into v_old from public.ph_plan_people pe where pe.task_id = p_task;
  update public.ph_plan_people pe set share = round(((p -> 'shares' ->> pe.profile_id::text))::numeric, 3) where pe.task_id = p_task;
  select coalesce(jsonb_object_agg(pe.profile_id::text, pe.share), '{}'::jsonb) into v_new from public.ph_plan_people pe where pe.task_id = p_task;
  if v_old is distinct from v_new then
    insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, p_task, 'shares', jsonb_build_object('shares', v_old), jsonb_build_object('shares', v_new), p_reason, p_undo_of);
    update public.ph_plan_tasks set updated_at = now(), updated_by = auth.uid() where task_id = p_task;
    k := k + 1;
  end if;
  return k;
end $$;

-- v22's ph_plan_undo, plus the shares (put back after the people they belong to).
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
  for c in select * from public.ph_plan_changes where batch_id = v_last order by (field = 'shares'), id desc loop
    if c.field = 'link' then
      perform private.ph_plan_set_link(v_batch, p_project, (coalesce(c.old, c.new) ->> 'from_task')::uuid, (coalesce(c.old, c.new) ->> 'to_task')::uuid,
        c.old, 'undo', v_last);
    elsif c.field = 'segments' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, jsonb_build_object('segments', c.old -> 'segments'), 'undo', v_last);
    elsif c.field = 'dates' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id,
        case when private.ph_plan_segments_of(c.task_id) <> '[]'::jsonb then c.old || jsonb_build_object('segments', private.ph_plan_segments_of(c.task_id)) else c.old end,
        'undo', v_last);
    elsif c.field = 'constraint' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, c.old, 'undo', v_last);
    elsif c.field = 'people' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, jsonb_build_object('people', c.old -> 'people'), 'undo', v_last);
    elsif c.field = 'hours' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, jsonb_build_object('allocated_hours', c.old -> 'hours'), 'undo', v_last);
    elsif c.field = 'shares' then
      -- the old split, for the PICs the type has again after the people were put back
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, jsonb_build_object('shares',
        (select coalesce(jsonb_object_agg(x.key, x.value), '{}'::jsonb) from jsonb_each(c.old -> 'shares') x
         where exists (select 1 from public.ph_plan_people pe where pe.task_id = c.task_id and pe.profile_id::text = x.key))), 'undo', v_last);
    end if;
  end loop;
  if not exists (select 1 from public.ph_plan_changes where batch_id = v_batch) then
    insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
    values (v_batch, auth.uid(), p_project, null, 'noop', null, null, 'undo', v_last);
  end if;
  perform private.ph_plan_finish(p_project);
  return public.ph_plan_get(p_project);
end $$;

revoke all on function private.ph_plan_set_task(bigint, uuid, uuid, jsonb, text, bigint), private.ph_plan_set_task_v22(bigint, uuid, uuid, jsonb, text, bigint)
  from public, anon, authenticated;
revoke all on function public.ph_plan_undo(uuid, int) from public, anon;
grant execute on function public.ph_plan_undo(uuid, int) to authenticated;

notify pgrst, 'reload schema';
