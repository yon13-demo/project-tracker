'use client';

// Who may upload the workbook, open the Explorer and edit the plan (planner), by attendance badge (Weave admins only);
// and the other names people go by (v24: "Ijen" = Ijlaluddin), used when Weave reads an MS Project file.
import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { Gate, Nav, type PhAccess } from '@/components/proyek/Shell';
import { useToast } from '@/components/proyek/ui';

type Row = { badge_number: string; can_upload: boolean; can_view: boolean; can_plan?: boolean; note: string; updated_at: string; people: string[] };
type Form = { badge: string; can_upload: boolean; can_view: boolean; can_plan: boolean; note: string };
const EMPTY: Form = { badge: '', can_upload: false, can_view: true, can_plan: false, note: '' };
const fromRow = (r: Row): Form => ({ badge: r.badge_number, can_upload: r.can_upload, can_view: r.can_view, can_plan: !!r.can_plan, note: r.note });

export default function AksesPage() {
  return <Gate need="admin">{(access, name) => <Akses access={access} name={name} />}</Gate>;
}

function Akses({ access, name }: { access: PhAccess; name: string }) {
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
    const { error } = await supabase.rpc('ph_access_set', { p_badge: r.badge, p_can_upload: r.can_upload, p_can_view: r.can_view, p_note: r.note, p_can_plan: r.can_plan });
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

  return (
    <div className="ph-wrap">
      <Nav tab="akses" name={name} access={access} />
      <header className="ph-head">
        <div>
          <h1 className="ph-title">Akses</h1>
          <p className="ph-sub">Per nomor badge absensi. Badge tiap akun Weave diisi oleh sinkronisasi absensi (email yang sama). Uploader dan planner juga bisa membuka Explorer. Planner mengubah plan (tanggal, link, jam) di Weave.</p>
        </div>
      </header>
      <section className="ph-card" style={{ marginBottom: 16 }}>
        <div className="ph-card-title">Tambah atau ubah badge</div>
        <form onSubmit={e => { e.preventDefault(); save(form); }} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <input className="ph-input" style={{ width: 130 }} placeholder="No. badge" value={form.badge} onChange={e => setForm({ ...form, badge: e.target.value })} required aria-label="Nomor badge" />
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={form.can_view} onChange={e => setForm({ ...form, can_view: e.target.checked })} />Explorer</label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={form.can_upload} onChange={e => setForm({ ...form, can_upload: e.target.checked })} />Upload</label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={form.can_plan} onChange={e => setForm({ ...form, can_plan: e.target.checked })} />Planner</label>
          <input className="ph-input" style={{ flex: 1, minWidth: 180 }} placeholder="Catatan (mis. nama, jabatan)" value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} aria-label="Catatan" />
          <button className="ph-btn ph-btn-primary">Simpan</button>
        </form>
      </section>
      <section className="ph-card">
        {!rows ? <p className="ph-muted">Memuat…</p> : (
          <div className="ph-table-wrap"><table className="ph-table">
            <thead><tr><th>Badge</th><th>Orang di Weave</th><th>Explorer</th><th>Upload</th><th>Planner</th><th>Catatan</th><th /></tr></thead>
            <tbody>{rows.map(r => (
              <tr key={r.badge_number}>
                <td><strong className="ph-num">{r.badge_number}</strong></td>
                <td>{r.people.length ? r.people.join(', ') : <span className="ph-muted">belum ada akun dengan badge ini</span>}</td>
                <td><input type="checkbox" checked={r.can_view || r.can_upload || !!r.can_plan} disabled={r.can_upload || !!r.can_plan} onChange={e => save({ ...fromRow(r), can_view: e.target.checked })} aria-label={`Explorer untuk badge ${r.badge_number}`} /></td>
                <td><input type="checkbox" checked={r.can_upload} onChange={e => save({ ...fromRow(r), can_upload: e.target.checked })} aria-label={`Upload untuk badge ${r.badge_number}`} /></td>
                <td><input type="checkbox" checked={!!r.can_plan} onChange={e => save({ ...fromRow(r), can_plan: e.target.checked })} aria-label={`Planner untuk badge ${r.badge_number}`} /></td>
                <td className="ph-muted">{r.note}</td>
                <td><button className="ph-iconbtn" onClick={() => remove(r.badge_number)} aria-label={`Hapus badge ${r.badge_number}`}><Trash2 size={15} /></button></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>
      <Aliases say={say} />
      {toast}
    </div>
  );
}

type Alias = { alias: string; profile_id: string; full_name: string };
type Member = { id: string; name: string; full_name: string };
// The other names people go by in MS Project files and in the office (owner 9 Dec 2026). Without v24: a note, nothing else.
function Aliases({ say }: { say: (m: string) => void }) {
  const [list, setList] = useState<Alias[] | null>(null);
  const [team, setTeam] = useState<Member[]>([]);
  const [missing, setMissing] = useState(false);
  const [form, setForm] = useState({ alias: '', profile: '' });
  const load = useCallback(async () => {
    const [a, t] = await Promise.all([supabase.rpc('ph_person_aliases'), supabase.rpc('ph_team')]);
    if (a.error) { setMissing(/ph_person_aliases|schema cache|does not exist/i.test(a.error.message)); if (!/schema cache|does not exist/i.test(a.error.message)) say(a.error.message); setList([]); return; }
    setList(a.data as Alias[]);
    if (!t.error) setTeam(t.data as Member[]);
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
      <p className="ph-muted" style={{ marginTop: 0 }}>Nama yang dipakai di file MS Project atau sehari-hari untuk orang Automation (mis. Ijen = Ijlaluddin). Weave memakainya saat membaca file MS Project. TV tetap memakai nama tim.</p>
      {missing ? <p className="ph-note">Jalankan migrasi v24 (schema-v24-person-alias.sql) dulu.</p> : <>
        <form onSubmit={e => { e.preventDefault(); add(); }} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
          <input className="ph-input" style={{ width: 160 }} placeholder="Nama lain" value={form.alias} onChange={e => setForm({ ...form, alias: e.target.value })} required aria-label="Nama lain" />
          <span className="ph-muted">=</span>
          <select className="ph-select" value={form.profile} onChange={e => setForm({ ...form, profile: e.target.value })} required aria-label="Orang">
            <option value="">Pilih orang…</option>
            {team.map(m => <option key={m.id} value={m.id}>{m.full_name} ({m.name})</option>)}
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
