-- Migration v24: one list of the other names people go by (REWORK-PLAN B1, owner 9 Dec 2026).
-- Run once in the Weave Supabase project's SQL Editor, AFTER v23. Safe to run again.
--
-- MS Project files, the Excel workbook and colleagues use names Weave does not know: "Ijen" is Ijlaluddin, "Irsyad" is
-- Muhammad Irsyad Anafi. Each alias points at one Automation person. ph_team() gives every person their aliases, so the
-- MS Project import (/proyek/mpp) finds them; the Akses page edits the list. The TV keeps showing the team names.
--   ph_person_aliases()                     the list (Project Hours viewers)
--   ph_person_alias_set(p_alias, p_profile) add or move an alias (planners and Weave admins)
--   ph_person_alias_remove(p_alias)         remove one (planners and Weave admins)

create table if not exists public.ph_person_alias (
  alias text primary key check (alias = lower(btrim(alias)) and char_length(alias) between 2 and 40),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.ph_person_alias enable row level security;
revoke all on public.ph_person_alias from public, anon, authenticated;

create or replace function public.ph_person_aliases() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (private.ph_can('view') or public.is_admin()) then
    raise exception 'Project Hours belum dibuka untuk akun Anda.' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('alias', a.alias, 'profile_id', a.profile_id, 'full_name', p.full_name,
            'updated_at', a.updated_at) order by a.alias), '[]'::jsonb)
          from public.ph_person_alias a join public.profiles p on p.id = a.profile_id);
end $$;

create or replace function public.ph_person_alias_set(p_alias text, p_profile uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v text := lower(btrim(regexp_replace(coalesce(p_alias, ''), '\s+', ' ', 'g')));
begin
  if not (private.ph_can('plan') or public.is_admin()) then
    raise exception 'Hanya planner atau admin yang bisa mengubah nama lain.' using errcode = '42501';
  end if;
  if char_length(v) < 2 or char_length(v) > 40 or v !~ '^[[:alpha:]][[:alpha:] .''-]*$' then
    raise exception 'Nama lain harus 2–40 huruf.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles where id = p_profile and lower(btrim(coalesce(division, ''))) = 'automation') then
    raise exception 'Nama lain hanya untuk orang divisi Automation.' using errcode = '22023';
  end if;
  insert into public.ph_person_alias (alias, profile_id, updated_by, updated_at) values (v, p_profile, auth.uid(), now())
  on conflict (alias) do update set profile_id = excluded.profile_id, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  return public.ph_person_aliases();
end $$;

create or replace function public.ph_person_alias_remove(p_alias text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not (private.ph_can('plan') or public.is_admin()) then
    raise exception 'Hanya planner atau admin yang bisa mengubah nama lain.' using errcode = '42501';
  end if;
  delete from public.ph_person_alias where alias = lower(btrim(coalesce(p_alias, '')));
  return public.ph_person_aliases();
end $$;

-- ph_team() as in v15, with each person's aliases.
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
    select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'full_name', n.full_name, 'name', n.name,
             'aliases', coalesce((select jsonb_agg(a.alias order by a.alias) from public.ph_person_alias a where a.profile_id = n.id), '[]'::jsonb))
           order by n.name), '[]'::jsonb)
    from named n);
end $$;

-- The names confirmed by the owner on 9 Dec 2026. Each goes in only when exactly one Automation person fits, and never
-- replaces an alias already there.
do $$
declare r record; v_id uuid; v_n int;
begin
  for r in select * from (values
      ('ijen', 'first', 'ijlaluddin'),
      ('irsyad', 'full', 'muhammad irsyad annafi'),
      ('tito', 'full', 'muhammad izzatito rahman'),
      ('reyhan', 'full', 'mochamad reyhan fikri'),
      ('alvin', 'first', 'alfin')) s(alias, how, name)
  loop
    select count(*), min(id::text)::uuid into v_n, v_id from public.profiles
    where lower(btrim(coalesce(division, ''))) = 'automation'
      and case when r.how = 'full' then lower(regexp_replace(btrim(full_name), '\s+', ' ', 'g')) = r.name
               else lower(split_part(btrim(full_name), ' ', 1)) = r.name end;
    if v_n = 1 then
      insert into public.ph_person_alias (alias, profile_id) values (r.alias, v_id) on conflict (alias) do nothing;
    end if;
  end loop;
end $$;

revoke all on function public.ph_person_aliases(), public.ph_person_alias_set(text, uuid), public.ph_person_alias_remove(text), public.ph_team() from public, anon;
grant execute on function public.ph_person_aliases(), public.ph_person_alias_set(text, uuid), public.ph_person_alias_remove(text), public.ph_team() to authenticated;

notify pgrst, 'reload schema';
