-- ⚠️ Jalankan di project Supabase ABSENSI (vendor), BUKAN di Supabase Weave.
-- Run in the ATTENDANCE Supabase project's SQL Editor, NOT in Weave's.
-- Needs weave-attendance-access.sql first (it creates weave_private.access and the access code).
--
-- Gives Weave a second narrow, read-only door: the public holidays between two dates.
--   public.weave_holidays(from, to, code) → [{ day, name, cuti_bersama }, ...]
-- Only those three columns leave the database (not added_by / added_at / country).
-- Same access code as weave_attendance_day; the anon key alone cannot call it. Safe to run again.
-- To switch it off:  drop function public.weave_holidays(date, date, text);

create or replace function public.weave_holidays(p_from date, p_to date, p_code text) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_code is null or not exists (
    select 1 from weave_private.access a
    where a.code_hash = encode(sha256(convert_to(p_code, 'UTF8')), 'hex')
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- At most ~3 years per call.
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 1100 then
    raise exception 'bad range' using errcode = '22023';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'day', h.day, 'name', h.name, 'cuti_bersama', coalesce(h.is_cuti_bersama, false)) order by h.day)
    from public.holidays h
    where h.day between p_from and p_to
      and coalesce(h.country, 'ID') = 'ID'), '[]'::jsonb);
end;
$$;

revoke all on function public.weave_holidays(date, date, text) from public, anon, authenticated;
grant execute on function public.weave_holidays(date, date, text) to anon;

notify pgrst, 'reload schema';
