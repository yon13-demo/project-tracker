'use client';

// Who may upload the workbook, open the Explorer and edit the plan (planner), by attendance badge (Weave admins only).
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
      {toast}
    </div>
  );
}
