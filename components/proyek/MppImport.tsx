'use client';

// "Referensi MS Project" on a project's page (REWORK-PLAN C2 + H4): import the PM's MS Project XML, see what the file says
// per work type before saving, and take rows of a later revision over ("Sync dari MPP"). Schema v20.
// A project without a plan gets its plan (and baseline R0) from the first import; after that the plan is Weave's and a new
// file is only a proposal. A .mpp is MS Project's binary format: the PM saves it as XML first.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileUp, GitPullRequestArrow } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { fmtDate, fmtNum } from '@/lib/projectHours/explorer';
import { compareWithPlan, findRoots, mapTypes, readMsProject, typesForDiscipline, type MsFile, type MsTypeRow, type Person } from '@/lib/projectHours/msproject';
import { typeShortOf, typeRows, type PpData } from '@/lib/projectHours/project';
import { PH_DISCIPLINES, type PhDiscipline } from '@/lib/projectHours/discipline';

type Latest = {
  id: number; file_name: string; revision: string | null; imported_at: string; by: string | null; outcome: 'seeded' | 'proposal'; root_name: string | null;
  types: { slot: number; start: string | null; finish: string | null; hours: number; people: string[]; tasks: { uid: number; name: string }[] }[];
  links: unknown[]; baseline: unknown; synced: { slot: number }[];
} | null;

const range = (a: string | null, b: string | null) => (a || b ? `${a ? fmtDate(a) : '…'} – ${b ? fmtDate(b) : '…'}` : '–');
const FIELD_LABEL = { start: 'mulai', finish: 'selesai', hours: 'jam', people: 'PIC' } as const;

export function MppImport({ d, canPlan, reload, division = 'electrical_automation' }: { d: PpData; canPlan: boolean; reload: () => void; division?: PhDiscipline }) {
  const [latest, setLatest] = useState<Latest>(null);
  const [team, setTeam] = useState<Person[]>([]);
  const [msg, setMsg] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const [file, setFile] = useState<MsFile | null>(null);
  const [root, setRoot] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState<number[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const typeNames = useMemo(() => typesForDiscipline(division), [division]);
  const divShort = PH_DISCIPLINES[division].shortLabel;

  const loadLatest = useCallback(async () => {
    const args: Record<string, unknown> = { p_code: d.project.code };
    if (division !== 'electrical_automation') args.p_discipline = division;
    const { data, error } = await supabase.rpc('ph_mpp_latest', args);
    if (!error) setLatest(data as Latest);
    else if (!/ph_mpp_latest|schema cache|function/i.test(error.message)) setMsg({ kind: 'error', text: error.message });
  }, [d.project.code, division]);
  useEffect(() => { loadLatest(); }, [loadLatest]);
  useEffect(() => {
    if (!canPlan) return;
    const args = division === 'electrical_automation' ? undefined : { p_discipline: division };
    supabase.rpc('ph_team', args).then(({ data }) => { if (Array.isArray(data)) setTeam(data as Person[]); });
  }, [canPlan, division]);

  const nameOf = useMemo(() => new Map(team.map(p => [p.id, p.name])), [team]);
  const plan = typeRows(d.tasks).map(t => ({ type_slot: t.type_slot, plan_start: t.plan_start, plan_finish: t.plan_finish, allocated: t.allocated, pics: t.pics }));
  const proposal = useMemo(() => {
    if (!latest || latest.outcome !== 'proposal' || !d.plan) return [];
    const rows: MsTypeRow[] = latest.types.map(t => ({ slot: t.slot, name: typeNames[t.slot - 1] ?? `Tipe ${t.slot}`, start: t.start, finish: t.finish, hours: Number(t.hours) || 0,
      people: t.people ?? [], names: [], unknown: [], tasks: t.tasks.map(x => x.uid), detail: [], fileNames: t.tasks.map(x => x.name), how: null, shared: [], percent: null, actualStart: null, actualFinish: null }));
    return compareWithPlan(rows, plan, team.length ? team : []);
  }, [latest, d.plan, plan, team, typeNames]);

  const onFile = async (f: File | undefined) => {
    setMsg(null); setFile(null);
    if (!f) return;
    if (/\.mpp$/i.test(f.name)) return setMsg({ kind: 'error', text: 'File .mpp tidak bisa dibaca langsung. Di MS Project: File → Save As → XML Format, lalu pilih file .xml itu.' });
    try {
      const mf = readMsProject(await f.text(), f.name);
      const roots = findRoots(mf, d.project.code);
      setFile(mf);
      setRoot(roots[0]?.byCode ? roots[0].uid : null);
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      if (input.current) input.current.value = '';
    }
  };
  const mapping = useMemo(() => (file && root != null ? mapTypes(file, root, team, undefined, division) : null), [file, root, team, division]);

  const save = async () => {
    if (!file || !mapping) return;
    setBusy(true); setMsg(null);
    const rootTask = file.tasks.find(t => t.uid === mapping.root);
    const args: Record<string, unknown> = { p_project: d.project.id, p: {
      file_name: file.fileName, revision: file.revision, saved_at: file.savedAt, root_name: rootTask?.name ?? null,
      types: mapping.types.filter(r => r.tasks.length).map(r => ({ slot: r.slot, start: r.start, finish: r.finish, hours: r.hours, people: r.people,
        tasks: r.tasks.map(uid => ({ uid, name: file.tasks.find(t => t.uid === uid)?.name ?? '' })) })),
      links: mapping.links, baseline: mapping.baseline,
    } };
    if (division !== 'electrical_automation') args.p_discipline = division;
    const { data, error } = await supabase.rpc('ph_mpp_import', args);
    setBusy(false);
    if (error) return setMsg({ kind: 'error', text: error.message });
    setFile(null);
    setMsg({ kind: 'ok', text: (data as { outcome: string }).outcome === 'seeded'
      ? 'Plan proyek dibuat dari file ini; baseline R0 tersimpan.' : 'File disimpan sebagai usulan. Pilih tipe yang mau diikuti di bawah.' });
    await loadLatest(); reload();
  };
  const sync = async () => {
    if (!latest || !d.plan || !pick.length) return;
    setBusy(true); setMsg(null);
    const args: Record<string, unknown> = { p_project: d.project.id, p_version: d.plan.version, p_import: latest.id, p_slots: pick };
    if (division !== 'electrical_automation') args.p_discipline = division;
    const { error } = await supabase.rpc('ph_mpp_sync', args);
    setBusy(false);
    if (error) return setMsg({ kind: 'error', text: error.message });
    setPick([]);
    setMsg({ kind: 'ok', text: `${pick.length} tipe diambil dari MPP; baseline baru tersimpan.` });
    await loadLatest(); reload();
  };

  return (
    <section className="ph-card ph-mpp">
      <div className="ph-card-title">
        <span>Referensi MS Project</span>
        {canPlan && <>
          <input ref={input} type="file" accept=".xml,.mpp" hidden onChange={e => onFile(e.target.files?.[0])} />
          <button className="ph-btn ph-btn-sm ph-btn-primary" onClick={() => input.current?.click()} disabled={busy}><FileUp size={14} />{d.plan ? 'Perbarui referensi MPP' : 'Impor MS Project'}</button>
        </>}
      </div>
      {latest ? (
        <p className="ph-muted">{latest.file_name}{latest.revision ? ` (${latest.revision})` : ''}, diimpor {fmtDate(latest.imported_at.slice(0, 10))}{latest.by ? ` oleh ${latest.by}` : ''}:{' '}
          {latest.outcome === 'seeded' ? 'plan dibuat dari file ini.' : proposal.length ? `${proposal.length} tipe berbeda dari plan.` : 'sama dengan plan.'}</p>
      ) : <p className="ph-muted">Belum ada file MS Project untuk proyek ini.{canPlan ? ' Simpan plan dari MS Project sebagai XML (File → Save As → XML Format), lalu impor di sini.' : ''}</p>}
      {msg && <div className={`ph-note ${msg.kind === 'error' ? 'error' : 'ok'}`} role={msg.kind === 'error' ? 'alert' : 'status'}>{msg.text}</div>}

      {file && <Preview file={file} root={root} setRoot={setRoot} mapping={mapping} code={d.project.code} hasPlan={Boolean(d.plan)} nameOf={nameOf}
        division={division} divShort={divShort} busy={busy} onCancel={() => setFile(null)} onSave={save} />}

      {proposal.length > 0 && (
        <div className="ph-table-wrap">
          <table className="ph-table">
            <thead><tr>{canPlan && <th />}<th>Tipe</th><th>Plan sekarang</th><th>Di file {latest?.revision ?? ''}</th></tr></thead>
            <tbody>{proposal.map(p => (
              <tr key={p.slot}>
                {canPlan && <td><input type="checkbox" aria-label={`Ambil ${typeNames[p.slot - 1] ?? `Tipe ${p.slot}`}`} checked={pick.includes(p.slot)}
                  onChange={e => setPick(s => e.target.checked ? [...s, p.slot] : s.filter(x => x !== p.slot))} /></td>}
                <td><strong>{typeNames[p.slot - 1] ?? `Tipe ${p.slot}`}</strong><div className="ph-muted" style={{ fontSize: 12 }}>{p.fields.map(f => FIELD_LABEL[f]).join(', ')} berbeda</div></td>
                <td>{range(p.plan?.plan_start ?? null, p.plan?.plan_finish ?? null)}<div className="ph-muted" style={{ fontSize: 12 }}>{fmtNum(Number(p.plan?.allocated ?? 0))} h{p.plan?.pics.length ? `, ${p.plan.pics.join(', ')}` : ''}</div></td>
                <td className="ph-mpp-new">{range(p.file.start, p.file.finish)}<div style={{ fontSize: 12 }}>{fmtNum(p.file.hours)} h{p.file.people.length ? `, ${p.file.people.map(id => nameOf.get(id) ?? '?').join(', ')}` : ''}</div></td>
              </tr>
            ))}</tbody>
          </table>
          {canPlan && <div className="ph-mpp-actions">
            <button className="ph-btn ph-btn-sm" onClick={() => setPick(pick.length === proposal.length ? [] : proposal.map(p => p.slot))}>{pick.length === proposal.length ? 'Batal pilih' : 'Pilih semua'}</button>
            <button className="ph-btn ph-btn-sm ph-btn-primary" onClick={sync} disabled={busy || !pick.length}><GitPullRequestArrow size={14} />Ambil yang dipilih ({pick.length})</button>
          </div>}
        </div>
      )}
    </section>
  );
}

function Preview({ file, root, setRoot, mapping, code, hasPlan, nameOf, division, divShort, busy, onCancel, onSave }: {
  file: MsFile; root: number | null; setRoot: (u: number | null) => void; mapping: ReturnType<typeof mapTypes> | null; code: string; hasPlan: boolean;
  nameOf: Map<string, string>; division: PhDiscipline; divShort: string; busy: boolean; onCancel: () => void; onSave: () => void;
}) {
  const roots = findRoots(file, code);
  return (
    <div className="ph-card-2 ph-mpp-preview">
      <div className="ph-mpp-row">
        <strong>{file.fileName}</strong>{file.revision && <span className="ph-muted"> revisi {file.revision}</span>}
        <span className="ph-muted">, {file.tasks.length} tugas</span>
      </div>
      <label className="ph-mpp-root"><span className="ph-muted">Bagian file untuk proyek {code}</span>
        <select className="ph-select" value={root ?? ''} onChange={e => setRoot(e.target.value ? Number(e.target.value) : null)}>
          <option value="">Pilih ringkasan proyek di file…</option>
          {roots.map(r => <option key={r.uid} value={r.uid}>{'  '.repeat(Math.max(0, r.outline - 1))}{r.wbs} {r.name}{r.byCode ? ' (nomor cocok)' : ''}</option>)}
        </select>
      </label>
      {!roots.some(r => r.byCode) && <div className="ph-note warn">Nama proyek di file tidak diawali nomor {code} (aturan 1 MSPROJECT-CONVENTIONS). Pilih bagiannya sendiri.</div>}
      {mapping && (
        <>
          <div className="ph-table-wrap">
            <table className="ph-table">
              <thead><tr><th>Tipe</th><th>Tugas di file</th><th>Tanggal</th><th className="r">Jam</th><th>PIC</th></tr></thead>
              <tbody>{mapping.types.map(r => (
                <tr key={r.slot} className={r.tasks.length ? undefined : 'ph-mpp-missing'}>
                  <td>{r.slot}. {typeShortOf(r.slot, division)}</td>
                  <td>{r.tasks.length ? r.fileNames.join(' + ') : <span className="ph-muted">tidak ada di file</span>}{r.detail.length > 0 && <span className="ph-muted"> (+{r.detail.length} sub-tugas)</span>}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{range(r.start, r.finish)}</td>
                  <td className="r">{r.tasks.length ? fmtNum(r.hours) : ''}{r.tasks.length > 0 && !r.hours && <div className="bad" style={{ fontSize: 12 }}>Work 0 h</div>}</td>
                  <td>{r.people.map(id => nameOf.get(id) ?? '?').join(', ')}{r.unknown.length > 0 && <div className="bad" style={{ fontSize: 12 }}>tidak dikenal: {r.unknown.join(', ')}</div>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <ul className="ph-mpp-facts ph-muted">
            <li>{mapping.links.length} link antar tipe{mapping.baseline ? `, baseline 0 untuk ${mapping.baseline.length} tipe` : ', tanpa baseline di file'}.</li>
            {mapping.missing.length > 0 && <li>Tidak ada di file: {mapping.missing.map(s => typeShortOf(s, division)).join(', ')}{hasPlan ? ' (plan untuk tipe itu tidak berubah)' : ' (masuk plan tanpa tanggal)'}.</li>}
            {mapping.unknown.length > 0 && <li>Nama resource yang bukan orang {divShort} di Weave tidak dipakai sebagai PIC: {mapping.unknown.join(', ')}.</li>}
          </ul>
          <div className={`ph-note ${hasPlan ? '' : 'ok'}`}>{hasPlan
            ? 'Proyek ini sudah punya plan di Weave. File disimpan sebagai usulan; plan berubah hanya untuk tipe yang Anda ambil.'
            : 'Proyek ini belum punya plan. Plan dibuat dari file ini, dan baseline 0 di file (bila ada) menjadi baseline R0.'}</div>
        </>
      )}
      <div className="ph-mpp-actions">
        <button className="ph-btn ph-btn-sm" onClick={onCancel} disabled={busy}>Batal</button>
        <button className="ph-btn ph-btn-sm ph-btn-primary" onClick={onSave} disabled={busy || !mapping || mapping.missing.length === 8}>{busy ? 'Menyimpan…' : hasPlan ? 'Simpan sebagai usulan' : 'Buat plan dari file ini'}</button>
      </div>
    </div>
  );
}
