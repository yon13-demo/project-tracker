'use client';

// Who may upload the workbook, open the Explorer and edit the plan (planner), by attendance badge (Weave admins only);
// per-division access (Automation / Process, schema v33); and aliases ("Ijen" = Ijlaluddin) for MS Project import.
import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { Gate, Nav, useDivision, type PhAccess } from '@/components/proyek/Shell';
import { PH_DISCIPLINES, PH_DISCIPLINE_LIST, type PhDiscipline } from '@/lib/projectHours/discipline';
import { useToast } from '@/components/proyek/ui';

type Row = { badge_number: string; can_upload: boolean; can_view: boolean; can_plan?: boolean; disciplines?: PhDiscipline[]; note: string; updated_at: string; people: string[] };
type Form = { badge: string; can_upload: boolean; can_view: boolean; can_plan: boolean; disciplines: PhDiscipline[]; note: string };
const DEFAULT_DISCS: PhDiscipline[] = ['electrical_automation', 'process'];
const EMPTY: Form = { badge: '', can_upload: false, can_view: true, can_plan: false, disciplines: [...DEFAULT_DISCS], note: '' };
const fromRow = (r: Row): Form => ({
  badge: r.badge_number, can_upload: r.can_upload, can_view: r.can_view, can_plan: !!r.can_plan,
  disciplines: r.disciplines?.length ? r.disciplines : [...DEFAULT_DISCS], note: r.note,
});

export default function AksesPage() {
  return <Gate need="admin">{(access, name) => <Akses access={access} name={name} />}</Gate>;
}

function Akses({ access, name }: { access: PhAccess; name: string }) {
  const [division, setDivision] = useDivision(access);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [toast, say] = useToast();
  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('ph_access_list');
    if (error) return say(error.message);
    setRows(data as Row[]);
  }, [say]);
  useEffect(() => { load(); }, [load]);

  async function save(r: Form) {
    const discs = r.disciplines.length ? r.disciplines : [...DEFAULT_DISCS];
    const { error } = await supabase.rpc('ph_access_set', {
      p_badge: r.badge, p_can_upload: r.can_upload, p_can_view: r.can_view, p_note: r.note, p_can_plan: r.can_plan, p_disciplines: discs,
    });
    if (error) return say(error.message);
    say(`Badge ${r.badge} disimpan`);
    setForm(EMPTY);
    load();
  }
  async function remove(badge: string) {
    if (!window.confirm(`Hapus akses badge ${badge}?`)) return;
    const { error } = await supabase.rpc('ph_access_remove', { p_badge: badge });
    if (error) return say(error.message);
    say(`Akses badge ${badge} dihapus`);
    load();
  }
  const toggleDisc = (list: PhDiscipline[], d: PhDiscipline): PhDiscipline[] => {
    const next = list.includes(d) ? list.filter(x => x !== d) : [...list, d];
    return next.length ? next : list; // at least one division must stay selected
  };

  return (
    <div className="ph-wrap">
      <Nav tab="akses" name={name} access={access} division={division} onDivision={setDivision} />
      <header className="ph-head">
        <div>
          <h1 className="ph-title">Akses</h1>
          <p className="ph-sub">Per nomor badge absensi dan divisi (Automation / Process). Badge tiap akun Weave diisi oleh sinkronisasi absensi. Planner mengubah plan (tanggal, link, jam) pada divisi yang diizinkan.</p>
        </div>
      </header>
      <section className="ph-card" style={{ marginBottom: 16 }}>
        <div className="ph-card-title">Tambah atau ubah badge</div>
        <form onSubmit={e => { e.preventDefault(); save(form); }} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <input className="ph-input" style={{ width: 130 }} placeholder="No. badge" value={form.badge} onChange={e => setForm({ ...form, badge: e.target.value })} required aria-label="Nomor badge" />
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={form.can_view} onChange={e => setForm({ ...form, can_view: e.target.checked })} />Explorer</label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={form.can_upload} onChange={e => setForm({ ...form, can_upload: e.target.checked })} />Upload</label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={form.can_plan} onChange={e => setForm({ ...form, can_plan: e.target.checked })} />Planner</label>
          <span className="ph-muted">|</span>
          {PH_DISCIPLINE_LIST.map(d => (
            <label key={d} style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
              <input type="checkbox" checked={form.disciplines.includes(d)} onChange={() => setForm({ ...form, disciplines: toggleDisc(form.disciplines, d) })} />
              {PH_DISCIPLINES[d].shortLabel}
            </label>
          ))}
          <input className="ph-input" style={{ flex: 1, minWidth: 180 }} placeholder="Catatan (mis. nama, jabatan)" value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} aria-label="Catatan" />
          <button className="ph-btn ph-btn-primary">Simpan</button>
        </form>
      </section>
      <section className="ph-card">
        {!rows ? <p className="ph-muted">Memuat…</p> : (
          <div className="ph-table-wrap"><table className="ph-table">
            <thead><tr><th>Badge</th><th>Orang di Weave</th><th>Explorer</th><th>Upload</th><th>Planner</th><th>Divisi</th><th>Catatan</th><th /></tr></thead>
            <tbody>{rows.map(r => {
              const cur = fromRow(r);
              return (
                <tr key={r.badge_number}>
                  <td><strong className="ph-num">{r.badge_number}</strong></td>
                  <td>{r.people.length ? r.people.join(', ') : <span className="ph-muted">belum ada akun dengan badge ini</span>}</td>
                  <td><input type="checkbox" checked={r.can_view || r.can_upload || !!r.can_plan} disabled={r.can_upload || !!r.can_plan} onChange={e => save({ ...cur, can_view: e.target.checked })} aria-label={`Explorer untuk badge ${r.badge_number}`} /></td>
                  <td><input type="checkbox" checked={r.can_upload} onChange={e => save({ ...cur, can_upload: e.target.checked })} aria-label={`Upload untuk badge ${r.badge_number}`} /></td>
                  <td><input type="checkbox" checked={!!r.can_plan} onChange={e => save({ ...cur, can_plan: e.target.checked })} aria-label={`Planner untuk badge ${r.badge_number}`} /></td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                      {PH_DISCIPLINE_LIST.map(d => (
                        <label key={d} style={{ display: 'inline-flex', gap: 4, alignItems: 'center', fontSize: 13 }}>
                          <input type="checkbox" checked={cur.disciplines.includes(d)}
                            onChange={() => save({ ...cur, disciplines: toggleDisc(cur.disciplines, d) })} />
                          {PH_DISCIPLINES[d].shortLabel}
                        </label>
                      ))}
                    </div>
                  </td>
                  <td className="ph-muted">{r.note}</td>
                  <td><button className="ph-iconbtn" onClick={() => remove(r.badge_number)} aria-label={`Hapus badge ${r.badge_number}`}><Trash2 size={15} /></button></td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </section>
      <Aliases say={say} />
      {toast}
    </div>
  );
}

type Alias = { alias: string; profile_id: string; full_name: string };
type Member = { id: string; name: string; full_name: string; div: string };
// The other names people go by in MS Project files and in the office (Automation & Process).
function Aliases({ say }: { say: (m: string) => void }) {
  const [list, setList] = useState<Alias[] | null>(null);
  const [team, setTeam] = useState<Member[]>([]);
  const [missing, setMissing] = useState(false);
  const [form, setForm] = useState({ alias: '', profile: '' });
  const load = useCallback(async () => {
    const [a, tAuto, tProc] = await Promise.all([
      supabase.rpc('ph_person_aliases'),
      supabase.rpc('ph_team'),
      supabase.rpc('ph_team', { p_discipline: 'process' }),
    ]);
    if (a.error) { setMissing(/ph_person_aliases|schema cache|does not exist/i.test(a.error.message)); if (!/schema cache|does not exist/i.test(a.error.message)) say(a.error.message); setList([]); return; }
    setList(a.data as Alias[]);
    const autoList = !tAuto.error && Array.isArray(tAuto.data) ? (tAuto.data as Omit<Member, 'div'>[]).map(m => ({ ...m, div: 'Automation' })) : [];
    const procList = !tProc.error && Array.isArray(tProc.data) ? (tProc.data as Omit<Member, 'div'>[]).map(m => ({ ...m, div: 'Process' })) : [];
    const seen = new Set<string>();
    setTeam([...autoList, ...procList].filter(m => !seen.has(m.id) && seen.add(m.id)));
  }, [say]);
  useEffect(() => { load(); }, [load]);
  async function add() {
    const { data, error } = await supabase.rpc('ph_person_alias_set', { p_alias: form.alias, p_profile: form.profile });
    if (error) return say(error.message);
    setList(data as Alias[]); say(`"${form.alias.trim()}" disimpan`); setForm({ alias: '', profile: form.profile });
  }
  async function remove(alias: string) {
    const { data, error } = await supabase.rpc('ph_person_alias_remove', { p_alias: alias });
    if (error) return say(error.message);
    setList(data as Alias[]); say(`"${alias}" dihapus`);
  }
  return (
    <section className="ph-card" style={{ marginTop: 16 }}>
      <div className="ph-card-title">Nama lain</div>
      <p className="ph-muted" style={{ marginTop: 0 }}>Nama yang dipakai di file MS Project atau sehari-hari untuk tim Automation &amp; Process (mis. Ijen = Ijlaluddin). Weave memakainya saat membaca file MS Project. TV tetap memakai nama tim.</p>
      {missing ? <p className="ph-note">Jalankan migrasi v24 (schema-v24-person-alias.sql) dulu.</p> : <>
        <form onSubmit={e => { e.preventDefault(); add(); }} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
          <input className="ph-input" style={{ width: 160 }} placeholder="Nama lain" value={form.alias} onChange={e => setForm({ ...form, alias: e.target.value })} required aria-label="Nama lain" />
          <span className="ph-muted">=</span>
          <select className="ph-select" value={form.profile} onChange={e => setForm({ ...form, profile: e.target.value })} required aria-label="Orang">
            <option value="">Pilih orang…</option>
            {team.map(m => <option key={m.id} value={m.id}>[{m.div}] {m.full_name} ({m.name})</option>)}
          </select>
          <button className="ph-btn ph-btn-primary">Simpan</button>
        </form>
        {!list ? <p className="ph-muted">Memuat…</p> : !list.length ? <p className="ph-muted">Belum ada nama lain.</p> : (
          <div className="ph-table-wrap"><table className="ph-table">
            <thead><tr><th>Nama lain</th><th>Orang</th><th /></tr></thead>
            <tbody>{list.map(a => (
              <tr key={a.alias}>
                <td><strong style={{ textTransform: 'capitalize' }}>{a.alias}</strong></td>
                <td>{a.full_name}</td>
                <td><button className="ph-iconbtn" onClick={() => remove(a.alias)} aria-label={`Hapus nama lain ${a.alias}`}><Trash2 size={15} /></button></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </>}
    </section>
  );
}
