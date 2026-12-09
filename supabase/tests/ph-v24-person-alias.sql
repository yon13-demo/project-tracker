-- TEST ONLY. v24: the other names people go by (ph_person_alias), and ph_team() giving each person theirs. Runs after
-- ph-v23-mpp-maps.sql: the Automation people Ana Putri, Budi Santoso, Budi Wijaya exist; Citra Dewi is Process.
select set_config('tests.file', 'ph-v24-person-alias', false);

select tests.login('00000000-0000-0000-0000-000000000077');
select tests.throws('viewer: cannot add an alias', $$select public.ph_person_alias_set('nana', '00000000-0000-0000-0000-0000000000a1')$$, '42501');
select tests.eq('viewer: reads the list (empty here: the owner''s names do not exist in the test data)', public.ph_person_aliases(), '[]'::jsonb);
select tests.logout();

select tests.login('00000000-0000-0000-0000-000000000002');
select tests.throws('one letter is not a name', $$select public.ph_person_alias_set('a', '00000000-0000-0000-0000-0000000000a1')$$, '22023');
select tests.throws('digits are not a name', $$select public.ph_person_alias_set('ana2', '00000000-0000-0000-0000-0000000000a1')$$, '22023');
select tests.throws('only Automation people', $$select public.ph_person_alias_set('cici', '00000000-0000-0000-0000-0000000000c1')$$, '22023');
select public.ph_person_alias_set('  Nana  ', '00000000-0000-0000-0000-0000000000a1');
select public.ph_person_alias_set('bewe', '00000000-0000-0000-0000-0000000000b2');
select public.ph_person_alias_set('Bewe', '00000000-0000-0000-0000-0000000000b1');   -- moved to the other Budi
select tests.eq('saved: lower case, trimmed; an alias moves instead of doubling',
  (select string_agg(format('%s=%s', e ->> 'alias', e ->> 'full_name'), ', ' order by e ->> 'alias') from jsonb_array_elements(public.ph_person_aliases()) e),
  'bewe=Budi Santoso, nana=Ana Putri');
select tests.eq('ph_team: each person with their aliases',
  (select string_agg(format('%s:%s', e ->> 'name', e -> 'aliases'), ' ' order by e ->> 'name') from jsonb_array_elements(public.ph_team()) e where e ->> 'name' in ('Ana', 'Budi S.', 'Budi W.')),
  'Ana:["nana"] Budi S.:["bewe"] Budi W.:[]');
select public.ph_person_alias_remove('NANA');
select tests.throws('the table itself stays closed', $$select count(*) from public.ph_person_alias$$, '42501');
select tests.logout();
select tests.eq('removed', (select count(*)::text from public.ph_person_alias), '1');

select tests.login('00000000-0000-0000-0000-0000000000ad');
select public.ph_person_alias_set('budi', '00000000-0000-0000-0000-0000000000b2');
select tests.logout();
select tests.eq('a Weave admin can edit too', (select profile_id::text from public.ph_person_alias where alias = 'budi'), '00000000-0000-0000-0000-0000000000b2');

select tests.anon();
select tests.throws('anon: refused', $$select public.ph_person_aliases()$$, '42501');
select tests.throws('anon: cannot add', $$select public.ph_person_alias_set('x', '00000000-0000-0000-0000-0000000000a1')$$, '42501');
select tests.logout();
delete from public.ph_person_alias;
