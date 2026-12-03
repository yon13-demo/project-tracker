-- Weave schema v13: public holidays (copied from the attendance system).
-- Run in Weave's Supabase SQL Editor. Safe to run again. Independent of v11/v12.
--
-- The attendance sync (/api/attendance-sync, pg_cron) copies last year → next year from the
-- attendance function weave_holidays (supabase/attendance/weave-holidays.sql) into this table.
-- Holidays are information only: they never block logging, and hours logged on a holiday count as normal hours.
-- admin_settings 'cuti_bersama_workday' = 'true' treats cuti bersama as normal workdays (default: days off).

create table if not exists public.holidays (
  day date primary key,
  name text not null,
  cuti_bersama boolean not null default false,
  synced_at timestamptz not null default now()
);

alter table public.holidays enable row level security;
revoke all on public.holidays from public, anon, authenticated;
grant select on public.holidays to authenticated;
grant select, insert, update, delete on public.holidays to service_role;

drop policy if exists "signed-in users read holidays" on public.holidays;
create policy "signed-in users read holidays" on public.holidays for select to authenticated using (true);

insert into public.admin_settings (key, value) values ('cuti_bersama_workday', 'false')
on conflict (key) do nothing;

notify pgrst, 'reload schema';
