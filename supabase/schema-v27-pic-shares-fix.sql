-- Migration v27: the PIC split (v26) when PICs change (review J4 MUST, 9 Dec 2026).
-- Run once in the Weave Supabase project's SQL Editor, AFTER v26. Safe to run again.
--
-- v26 read the split after v22 had already removed the PICs taken off the type, so a removed PIC's share was never logged
-- and an undo brought them back without it; and a change of people alone could leave a split that no longer adds up
-- (Ana 70 % / Budi 30 %, Ana removed → Budi alone at 30 %). Now:
--   - the split is read before anything changes and logged ('shares') whenever it differs after, removed PICs included;
--   - a change of people without a new split keeps the split only while it still adds up, else everyone is equal again;
--   - shares are rounded (3 decimals) before they are checked, and a partial split must leave something for the PICs
--     without a share (each gets more than 0).
-- ph_plan_undo (v26) puts shares back after the people, for the PICs the type has again: unchanged.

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
  v numeric;
begin
  select coalesce(jsonb_object_agg(pe.profile_id::text, pe.share), '{}'::jsonb) into v_old from public.ph_plan_people pe where pe.task_id = p_task;
  k := private.ph_plan_set_task_v22(p_batch, p_project, p_task, p - 'shares', p_reason, p_undo_of);

  if p ? 'shares' then
    if jsonb_typeof(coalesce(p -> 'shares', '{}'::jsonb)) <> 'object' then
      raise exception 'Pembagian jam harus berupa {PIC: bagian}.' using errcode = '22023';
    end if;
    for e in select key, value from jsonb_each(coalesce(p -> 'shares', '{}'::jsonb)) loop
      if e.value <> 'null'::jsonb then
        if jsonb_typeof(e.value) <> 'number' then
          raise exception 'Bagian jam PIC harus angka.' using errcode = '22023';
        end if;
        v := round((e.value::text)::numeric, 3);
        if v <= 0 or v > 1 then
          raise exception 'Bagian jam PIC harus lebih dari 0%% dan paling banyak 100%%.' using errcode = '22023';
        end if;
      end if;
      if not exists (select 1 from public.ph_plan_people where task_id = p_task and profile_id::text = e.key) then
        raise exception 'Bagian jam hanya untuk PIC tipe ini.' using errcode = '22023';
      end if;
    end loop;
    update public.ph_plan_people pe set share = round(((p -> 'shares' ->> pe.profile_id::text))::numeric, 3) where pe.task_id = p_task;
  end if;

  select count(*), count(share), coalesce(sum(share), 0) into v_n, v_set, v_sum from public.ph_plan_people where task_id = p_task;
  if v_set > 0 and (v_sum > 1.0005 or (v_set = v_n and abs(v_sum - 1) > 0.0005) or (v_set < v_n and v_sum >= 0.9995)) then
    if p ? 'shares' then
      raise exception 'Bagian jam PIC harus berjumlah 100%%, dan kurang dari 100%% bila ada PIC tanpa bagian.' using errcode = '22023';
    end if;
    update public.ph_plan_people set share = null where task_id = p_task;   -- people changed: the old split no longer adds up
  end if;

  select coalesce(jsonb_object_agg(pe.profile_id::text, pe.share), '{}'::jsonb) into v_new from public.ph_plan_people pe where pe.task_id = p_task;
  -- logged when a share differs (a PIC who left with a share counts; one who left or came without one does not)
  if exists (select 1 from jsonb_each(v_old) o where o.value <> 'null'::jsonb and (v_new -> o.key) is distinct from o.value)
     or exists (select 1 from jsonb_each(v_new) n where n.value <> 'null'::jsonb and (v_old -> n.key) is distinct from n.value) then
    insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, p_task, 'shares', jsonb_build_object('shares', v_old), jsonb_build_object('shares', v_new), p_reason, p_undo_of);
    update public.ph_plan_tasks set updated_at = now(), updated_by = auth.uid() where task_id = p_task;
    k := k + 1;
  end if;
  return k;
end $$;

revoke all on function private.ph_plan_set_task(bigint, uuid, uuid, jsonb, text, bigint) from public, anon, authenticated;

notify pgrst, 'reload schema';
