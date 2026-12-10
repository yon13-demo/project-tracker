'use client';

// /proyek/mpp — MS Project ↔ Weave on one page (owner 8 Dec 2026). The PM saves his schedule as XML once; Weave reads
// every project in it (one project, or the master schedule with all of them), maps the 8 work types by their fixed names
// or by Text1 "Weave Tipe" (no Excel mapping), and shows per type what MS Project says next to what Weave says. Then one
// of two directions:
//   Ke Weave        the file's plan into Weave (a project without a plan gets it; else the types the planner ticks)
//   Ke MS Project   Weave's dates, durations, deadlines, PICs and hours written into the PM's own file, downloaded as
//                   "…_Weave_<date>.xml": he opens it in MS Project and saves it as his next revision (.mpp)
// What Weave cannot know (which part of a master file is which project, a task picked by hand) is remembered (v23).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowRight, FileUp, GitPullRequestArrow, Plus, Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { PH_DISCIPLINES, type PhDiscipline } from '@/lib/projectHours/discipline';
import { fmtDate, fmtNum } from '@/lib/projectHours/explorer';
import { mapTypes, readMsProject, typesForDiscipline, type MsFile, type MsMapping, type Person } from '@/lib/projectHours/msproject';
import { writeMsProject, type WriteChange } from '@/lib/projectHours/msprojectWrite';
import { detectSkidSplits, differs, fileParts, matchProjects, outName, weaveTypes, type MppMap, type PlanGetLite, type SkidSplitSuggestion, type WeaveProject } from '@/lib/projectHours/mppSync';

type Row = { key: number; root: number | null; projectId: string; picks: Record<number, number[]>; how: string | null };
type Plan = PlanGetLite & { plan: { version: number } | null };
const range = (a: string | null, b: string | null) => (a || b ? `${a ? fmtDate(a) : '…'} – ${b ? fmtDate(b) : '…'}` : '–');
const HOW: Record<string, string> = { text1: 'Weave Tipe', name: 'nama', template: 'tebakan', pick: 'dipilih' };
const ROOT_HOW: Record<string, string> = { kode: 'nomor proyek', diingat: 'diingat Weave', nama: 'mirip nama' };

export default function MppSync({ canPlan, division = 'electrical_automation' }: { canPlan: boolean; division?: PhDiscipline }) {
  const divMeta = PH_DISCIPLINES[division];
  const divParam = division === 'electrical_automation' ? {} : { p_discipline: division };
  const [projects, setProjects] = useState<WeaveProject[]>([]);
  const [team, setTeam] = useState<Person[]>([]);
  const [maps, setMaps] = useState<MppMap[]>([]);
  const [file, setFile] = useState<{ ms: MsFile; xml: string } | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [plans, setPlans] = useState<Record<string, Plan | null>>({});
  const [dir, setDir] = useState<'mpp' | 'weave'>('mpp');
  const [opt, setOpt] = useState({ dates: true, deadline: true, people: true, progress: false, tag: true, columns: true });
  const [take, setTake] = useState<Record<string, number[]>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const [done, setDone] = useState<{ name: string; changes: WriteChange[]; notes: string[] } | null>(null);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const loadProjects = useCallback(async (): Promise<WeaveProject[]> => {
    const withParent = await supabase.from('projects').select('id,project_code,name,company,is_active,parent_project_id').order('project_code');
    const raw = !withParent.error
      ? withParent.data
      : (await supabase.from('projects').select('id,project_code,name,company,is_active').order('project_code')).data;
    const list = ((raw ?? []) as { id: string; project_code: string; name: string; company: string | null; parent_project_id?: string | null }[])
      .map(p => ({ id: p.id, code: p.project_code, name: p.name, company: p.company, parent_project_id: p.parent_project_id ?? null }));
    setProjects(list);
    return list;
  }, []);

  useEffect(() => {
    void loadProjects();
    supabase.rpc('ph_team', divParam).then(({ data }) => { if (Array.isArray(data)) setTeam(data as Person[]); });
    supabase.rpc('ph_mpp_maps', divParam).then(({ data, error }) => { if (!error && Array.isArray(data)) setMaps(data as MppMap[]); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadProjects, division]);

  // the file: read it, match its parts to Weave projects, take the picks Weave remembered
  const onFile = async (f: File | undefined) => {
    setMsg(null); setDone(null);
    if (!f) return;
    if (/\.mpp$/i.test(f.name)) { setMsg({ kind: 'error', text: `"${f.name}" adalah file .mpp. Weave membaca XML: buka file ini di MS Project, File → Save As → Browse, pilih "XML Format (*.xml)" di Save as type, lalu Save. Jatuhkan file .xml itu di sini.` }); return; }
    try {
      const xml = await f.text();
      const ms = readMsProject(xml, f.name);
      const matched = matchProjects(ms, projects, maps);
      setFile({ ms, xml });
      setRows(matched.map((m, i) => ({ key: i + 1, root: m.root, projectId: m.project?.id ?? '', how: m.how,
        picks: Object.fromEntries(Object.entries(maps.find(x => x.project_id === m.project?.id)?.picks ?? {}).map(([k, v]) => [Number(k), v])) })));
      if (!matched.length) setMsg({ kind: 'error', text: 'Tidak ada bagian file yang cocok dengan proyek Weave. Tambahkan proyeknya di bawah.' });
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally { if (input.current) input.current.value = ''; }
  };

  // Weave's plan of every chosen project
  const loadPlans = useCallback(async (ids: string[]) => {
    const got = await Promise.all(ids.map(id => supabase.rpc('ph_plan_get', { p_project: id, ...divParam })));
    setPlans(p => ({ ...p, ...Object.fromEntries(ids.map((id, i) => [id, got[i].error ? null : got[i].data as Plan])) }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [division]);
  useEffect(() => {
    const ids = [...new Set(rows.map(r => r.projectId).filter(Boolean))].filter(id => !(id in plans));
    if (ids.length) loadPlans(ids);
  }, [rows, plans, loadPlans]);

  const nameOf = useMemo(() => new Map(team.map(p => [p.id, p.name])), [team]);
  const mappings = useMemo(() => new Map(rows.map(r => [r.key, file && r.root != null ? mapTypes(file.ms, r.root, team, r.picks, division) : null])), [rows, file, team, division]);
  const parts = useMemo(() => (file ? fileParts(file.ms) : []), [file]);
  const skidSuggestions = useMemo(() => (file ? detectSkidSplits(file.ms, projects) : []), [file, projects]);
  const setRow = (key: number, patch: Partial<Row>) => setRows(rs => rs.map(r => (r.key === key ? { ...r, ...patch } : r)));

  async function createSkidSubprojects(s: SkidSplitSuggestion) {
    if (!file) return;
    setBusy(true); setMsg(null);
    const created: string[] = [];
    let relinked = 0;
    for (const sk of s.skids) {
      if (sk.exists) continue;
      const { data, error } = await supabase.rpc('ph_create_subproject', { p_parent: s.parent.id, p_code: sk.code, p_name: sk.name });
      if (error) {
        setBusy(false);
        setMsg({
          kind: 'error',
          text: /ph_create_subproject|schema cache|does not exist/i.test(error.message)
            ? 'Jalankan migrasi supabase/schema-v30-project-skids.sql & schema-v32-skid-relink.sql dulu di Supabase SQL Editor untuk fitur sub-proyek skid.'
            : error.message,
        });
        return;
      }
      relinked += Number((data as { relinked?: number } | null)?.relinked ?? 0);
      created.push(`${sk.code} · ${sk.name}`);
    }
    const fresh = await loadProjects();
    const { data: freshMaps } = await supabase.rpc('ph_mpp_maps', divParam);
    const nextMaps = Array.isArray(freshMaps) ? freshMaps as MppMap[] : maps;
    if (Array.isArray(freshMaps)) setMaps(nextMaps);
    const matched = matchProjects(file.ms, fresh, nextMaps);
    setPlans({});
    setRows(matched.map((m, i) => ({
      key: i + 1, root: m.root, projectId: m.project?.id ?? '', how: m.how,
      picks: Object.fromEntries(Object.entries(nextMaps.find(x => x.project_id === m.project?.id)?.picks ?? {}).map(([k, v]) => [Number(k), v])),
    })));
    setBusy(false);
    const relinkNote = relinked > 0 ? ` ${relinked} tautan sheet Project Hours otomatis dipindah ke skid masing-masing.` : '';
    setMsg({ kind: 'ok', text: `Sub-proyek dibuat di bawah ${s.parent.code}: ${created.join(', ')}.${relinkNote} Masing-masing skid sudah dicocokkan — lanjutkan "Ambil ke Weave" untuk sinkronisasi jadwal & jam dari MS Project.` });
  }

  // ── Ke MS Project
  async function exportFile() {
    if (!file) return;
    setBusy(true); setMsg(null);
    const ready = rows.filter(r => r.root != null && r.projectId && plans[r.projectId]?.plan);
    const res = writeMsProject(file.xml, file.ms, ready.map(r => {
      const m = mappings.get(r.key)!, p = projects.find(x => x.id === r.projectId)!;
      return { label: p.name, root: r.root!, tasksBySlot: Object.fromEntries(m.types.map(t => [t.slot, t.tasks])), weave: weaveTypes(plans[r.projectId]!, team) };
    }), { ...opt, wpw: 5, holidays: new Set(), automation: team.flatMap(t => [t.name, t.full_name]), discipline: division });
    const name = outName(file.ms.fileName, new Date().toISOString().slice(0, 10));
    const url = URL.createObjectURL(new Blob([res.xml], { type: 'application/xml' }));
    const a = document.createElement('a'); a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    if (canPlan) await remember(ready);
    setBusy(false);
    setDone({ name, changes: res.changes, notes: res.notes });
  }
  // what Weave remembers for next time: which part of the file, the picks
  async function remember(list: Row[]) {
    for (const r of list) {
      const rootName = file?.ms.tasks.find(t => t.uid === r.root)?.name ?? '';
      await supabase.rpc('ph_mpp_map_set', { p_project: r.projectId, p_root_name: rootName, p_picks: r.picks, ...divParam });
    }
    const { data } = await supabase.rpc('ph_mpp_maps', divParam);
    if (Array.isArray(data)) setMaps(data as MppMap[]);
  }

  // The weekly meeting's progress in the file (v28): saved as this week's status for the project, next to Log Harian.
  async function saveStatus(r: Row): Promise<string | null> {
    const m = mappings.get(r.key);
    if (!file || !m || !r.projectId) return 'Pilih bagian file dan proyek Weave dulu.';
    const types = m.types.filter(t => t.tasks.length && t.percent != null)
      .map(t => ({ slot: t.slot, pct: Math.round(t.percent! * 10) / 1000, actual_start: t.actualStart, actual_finish: t.actualFinish, tasks: t.tasks.length }));
    if (!types.length) return 'Tidak ada progress di file untuk proyek ini.';
    const { error } = await supabase.rpc('ph_mpp_status_set', { p_project: r.projectId, p_status_date: file.ms.statusDate ?? new Date().toISOString().slice(0, 10),
      p_types: types, p_file_name: file.ms.fileName, ...divParam });
    return error ? (/ph_mpp_status_set|schema cache|does not exist/i.test(error.message) ? 'Progress belum bisa disimpan: jalankan migrasi v28/v33 dulu.' : error.message) : null;
  }
  async function statusOnly(r: Row) {
    setBusy(true); setMsg(null);
    const err = await saveStatus(r);
    setBusy(false);
    setMsg(err ? { kind: 'error', text: err } : { kind: 'ok', text: `${projects.find(x => x.id === r.projectId)?.name}: progress MS Project per ${fmtDate(file?.ms.statusDate ?? new Date().toISOString().slice(0, 10))} tersimpan sebagai status minggu ini.` });
  }

  // ── Ke Weave: the file into the plan (first time = the plan; after that the ticked types)
  async function importRow(r: Row) {
    const m = mappings.get(r.key);
    if (!file || !m) return;
    setBusy(true); setMsg(null);
    const rootTask = file.ms.tasks.find(t => t.uid === r.root);
    const { data, error } = await supabase.rpc('ph_mpp_import', { p_project: r.projectId, p: {
      file_name: file.ms.fileName, revision: file.ms.revision, saved_at: file.ms.savedAt, root_name: rootTask?.name ?? null,
      types: m.types.filter(t => t.tasks.length).map(t => ({ slot: t.slot, start: t.start, finish: t.finish, hours: t.hours, people: t.people,
        tasks: t.tasks.map(uid => ({ uid, name: file.ms.tasks.find(x => x.uid === uid)?.name ?? '' })) })),
      links: m.links, baseline: m.baseline,
    }, ...divParam });
    if (error) { setBusy(false); setMsg({ kind: 'error', text: error.message }); return; }
    const res = data as { outcome: string; import_id: number };
    const slots = take[r.projectId] ?? [];
    let text = res.outcome === 'seeded' ? `Plan Weave (${divMeta.shortLabel}) dibuat dari file ini; baseline R0 tersimpan.` : 'File disimpan sebagai usulan.';
    if (res.outcome === 'proposal' && slots.length) {
      const pg = plans[r.projectId];
      const { error: e2 } = await supabase.rpc('ph_mpp_sync', { p_project: r.projectId, p_version: pg?.plan?.version, p_import: res.import_id, p_slots: slots, ...divParam });
      text = e2 ? `Usulan tersimpan, tapi mengambil tipe gagal: ${e2.message}` : `${slots.length} tipe diambil dari MS Project; baseline baru tersimpan.`;
    }
    if (canPlan) await remember([r]);
    const st = await saveStatus(r);
    if (!st) text += ' Progress MS Project tersimpan sebagai status minggu ini.';
    else if (!/Tidak ada progress/.test(st)) text += ` (Progress tidak tersimpan: ${st})`;
    setTake(t => ({ ...t, [r.projectId]: [] }));
    const fresh = await supabase.rpc('ph_plan_get', { p_project: r.projectId, ...divParam });
    setPlans(p => ({ ...p, [r.projectId]: fresh.error ? null : fresh.data as Plan }));
    setBusy(false);
    setMsg({ kind: 'ok', text: `${projects.find(x => x.id === r.projectId)?.name}: ${text}` });
  }

  const readyCount = rows.filter(r => r.root != null && r.projectId && plans[r.projectId]?.plan).length;

  return (
    <div className="ph-sync">
      <header className="ph-sync-head">
        <h1 className="ph-title">MS Project · {divMeta.shortLabel}</h1>
        <p className="ph-muted">Satu file dari MS Project, dua arah untuk divisi <b>{divMeta.label}</b>: ambil rencananya ke Weave, atau kirim rencana Weave balik ke file itu supaya terlihat di MS Project.</p>
      </header>

      <section className="ph-card ph-sync-step">
        <h2><span className="n">1</span>File dari MS Project</h2>
        <div className={`ph-sync-drop${drag ? ' on' : ''}`} onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
          onDrop={e => { e.preventDefault(); setDrag(false); onFile(e.dataTransfer.files?.[0]); }}>
          <input ref={input} type="file" accept=".xml,.mpp" hidden onChange={e => onFile(e.target.files?.[0])} />
          <FileUp size={22} aria-hidden="true" />
          {file ? <span><b>{file.ms.fileName}</b>{file.ms.revision ? ` · revisi ${file.ms.revision}` : ''} · {file.ms.tasks.length} task · {parts.filter(p => p.outline === 1).length} proyek di file</span>
            : <span>Jatuhkan file <b>.xml</b> dari MS Project di sini</span>}
          <button className="ph-btn ph-btn-sm" onClick={() => input.current?.click()}>{file ? 'Ganti file' : 'Pilih file'}</button>
        </div>
        <details className="ph-sync-how" open={!file}>
          <summary>Cara menyimpan .mpp sebagai XML (sekali per revisi)</summary>
          <ol>
            <li>Buka jadwal di <b>MS Project</b>.</li>
            <li><b>File → Save As → Browse</b>.</li>
            <li>Di <b>Save as type</b> pilih <b>XML Format (*.xml)</b>, beri nama seperti biasa (mis. <i>…_R2</i>), lalu <b>Save</b>.</li>
            <li>Jatuhkan file .xml itu di kotak di atas. File .mpp-nya tetap seperti semula.</li>
          </ol>
          <p className="ph-muted">Nama tugas tidak perlu diubah: Weave mengenali 8 tipe dari namanya (atau dari kolom Text1 "Weave Tipe"). Pemetaan di Excel tidak diperlukan lagi.</p>
        </details>
        {msg && <div className={`ph-note ${msg.kind === 'error' ? 'error' : 'ok'}`} role={msg.kind === 'error' ? 'alert' : 'status'}>{msg.text}</div>}
      </section>

      {file && (
        <section className="ph-card ph-sync-step">
          <h2><span className="n">2</span>Proyek di file</h2>
          <p className="ph-muted">Tiap baris: bagian file ↔ proyek Weave. Di bawahnya 8 tipe pekerjaan: yang tertulis di MS Project di kiri, rencana Weave di kanan.</p>
          {skidSuggestions.map(s => (
            <div key={s.xmlParentUid} className="ph-note warn ph-rg-pending" role="status">
              <div>
                <b>Terdeteksi {s.skids.length} skid di MS Project ({s.xmlParentName}).</b>{' '}
                Buat sub-proyek di bawah <b>{s.parent.code} · {s.parent.name}</b> ({s.skids.filter(x => !x.exists).map(x => `${x.code} · ${x.name}`).join(', ')}) supaya setiap skid punya progress, jadwal, dan log jam sendiri di Weave &amp; TV.
              </div>
              {canPlan && (
                <button className="ph-btn ph-btn-primary ph-btn-sm" disabled={busy} onClick={() => createSkidSubprojects(s)}>
                  <Plus size={14} />Buat sub-proyek Skid
                </button>
              )}
            </div>
          ))}
          {rows.map(r => <ProjectBlock key={r.key} r={r} file={file.ms} parts={parts} projects={projects} plan={plans[r.projectId]} mapping={mappings.get(r.key) ?? null}
            team={team} nameOf={nameOf} canPlan={canPlan} dir={dir} take={take[r.projectId] ?? []} division={division}
            setTake={s => setTake(t => ({ ...t, [r.projectId]: s }))} setRow={p => setRow(r.key, p)} onRemove={() => setRows(rs => rs.filter(x => x.key !== r.key))}
            onImport={() => importRow(r)} onStatus={() => statusOnly(r)} statusDate={file.ms.statusDate} busy={busy} />)}
          <button className="ph-chip" onClick={() => setRows(rs => [...rs, { key: Math.max(0, ...rs.map(x => x.key)) + 1, root: null, projectId: '', picks: {}, how: null }])}>
            <Plus size={14} />Tambah proyek</button>
        </section>
      )}

      {file && rows.length > 0 && (
        <section className="ph-card ph-sync-step">
          <h2><span className="n">3</span>Arah</h2>
          <div className="ph-rg-seg" role="tablist" aria-label="Arah">
            <button role="tab" aria-selected={dir === 'mpp'} className="ph-chip" aria-pressed={dir === 'mpp'} onClick={() => setDir('mpp')}>Weave <ArrowRight size={13} /> MS Project</button>
            <button role="tab" aria-selected={dir === 'weave'} className="ph-chip" aria-pressed={dir === 'weave'} onClick={() => setDir('weave')}>MS Project <ArrowRight size={13} /> Weave</button>
          </div>
          {dir === 'mpp' ? (
            <div className="ph-sync-out">
              <p>Rencana Weave ditulis ke <b>file ini</b> (bukan file baru): hanya yang berbeda yang diubah, sisanya tetap persis seperti di MS Project.</p>
              <div className="ph-sync-opts">
                {([['dates', 'Tanggal & durasi'], ['deadline', 'Tenggat (finish baseline)'], ['people', 'PIC & jam'], ['tag', 'Kolom "Weave Tipe"'],
                  ['columns', 'Kolom Weave (Mulai, Selesai, PIC, Jam)']] as const).map(([k, l]) => (
                  <label key={k}><input type="checkbox" checked={opt[k]} onChange={e => setOpt(o => ({ ...o, [k]: e.target.checked }))} />{l}</label>
                ))}
              </div>
              <p className="ph-muted">Tugas yang sudah berjalan di MS Project (ada tanggal mulai aktual) tidak diubah jadwal dan PIC-nya, supaya progress-nya tidak hilang. Rencana Weave untuk tugas itu tetap terlihat di kolom Weave.</p>
              <button className="ph-btn ph-btn-primary" onClick={exportFile} disabled={busy || !readyCount}><ArrowDownToLine size={15} />Unduh XML untuk MS Project ({readyCount} proyek)</button>
              {!readyCount && <p className="ph-muted">Belum ada proyek di atas yang punya plan Weave.</p>}
              {done && <Done done={done} />}
            </div>
          ) : (
            <div className="ph-sync-out">
              <p>Proyek tanpa plan Weave mendapat plannya dari file ini (baseline R0 ikut). Proyek yang sudah punya plan: centang tipe yang mau diambil di tabel di atas, lalu <b>Ambil ke Weave</b> di proyek itu.</p>
              {!canPlan && <p className="ph-note">Hanya planner yang bisa mengubah plan Weave.</p>}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function ProjectBlock({ r, file, parts, projects, plan, mapping, team, nameOf, canPlan, dir, take, division, setTake, setRow, onRemove, onImport, onStatus, statusDate, busy }: {
  r: Row; file: MsFile; parts: ReturnType<typeof fileParts>; projects: WeaveProject[]; plan: Plan | null | undefined; mapping: MsMapping | null;
  team: Person[]; nameOf: Map<string, string>; canPlan: boolean; dir: 'mpp' | 'weave'; take: number[]; division: PhDiscipline; setTake: (s: number[]) => void;
  setRow: (p: Partial<Row>) => void; onRemove: () => void; onImport: () => void; onStatus: () => void; statusDate: string | null; busy: boolean;
}) {
  const typeNames = typesForDiscipline(division);
  const typeShort = PH_DISCIPLINES[division].shortTypes;
  const weave = plan ? weaveTypes(plan, team) : [];
  const project = projects.find(p => p.id === r.projectId);
  const under = useMemo(() => {
    if (r.root == null) return [];
    const byUid = new Map(file.tasks.map(t => [t.uid, t]));
    const inRoot = (uid: number) => { for (let p = byUid.get(uid)?.parent ?? null; p != null; p = byUid.get(p)?.parent ?? null) if (p === r.root) return true; return false; };
    return file.tasks.filter(t => inRoot(t.uid));
  }, [file, r.root]);
  const diffs = mapping ? mapping.types.map(t => ({ slot: t.slot, d: differs(t, weave.find(w => w.slot === t.slot), id => nameOf.get(id) ?? '') })) : [];
  const [editing, setEditing] = useState<number | null>(null);   // the type whose MS Project task is being changed
  const nDiff = diffs.filter(x => x.d.length).length;
  return (
    <div className="ph-sync-proj">
      <div className="ph-sync-proj-head">
        <label><span className="ph-muted">Bagian file</span>
          <select className="ph-select" value={r.root ?? ''} onChange={e => setRow({ root: e.target.value ? Number(e.target.value) : null, how: null })}>
            <option value="">Pilih…</option>
            {parts.map(p => <option key={p.uid} value={p.uid}>{'  '.repeat(p.outline - 1)}{p.name}</option>)}
          </select></label>
        <ArrowRight size={16} aria-hidden="true" className="ph-muted" />
        <label><span className="ph-muted">Proyek Weave</span>
          <select className="ph-select" value={r.projectId} onChange={e => setRow({ projectId: e.target.value, how: null })}>
            <option value="">Pilih…</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
          </select></label>
        {r.how && <span className="ph-sync-badge">{ROOT_HOW[r.how]}</span>}
        <span className="ph-sync-state">{!project ? '' : plan === undefined ? 'memuat plan…' : !plan?.plan ? 'belum ada plan Weave' : nDiff ? `${nDiff} tipe berbeda` : 'sama dengan Weave'}</span>
        <button className="ph-iconbtn" onClick={onRemove} aria-label="Hapus baris"><Trash2 size={14} /></button>
      </div>
      {mapping && (
        <div className="ph-table-wrap">
          <table className="ph-table ph-sync-table">
            <thead><tr>{dir === 'weave' && canPlan && plan?.plan && <th />}<th>Tipe</th><th>Di MS Project</th><th>Di Weave</th><th>Beda</th></tr></thead>
            <tbody>{mapping.types.map(t => {
              const w = weave.find(x => x.slot === t.slot), d = diffs.find(x => x.slot === t.slot)?.d ?? [];
              return (
                <tr key={t.slot} className={t.tasks.length ? undefined : 'ph-mpp-missing'}>
                  {dir === 'weave' && canPlan && plan?.plan && <td>{t.tasks.length > 0 && d.length > 0 &&
                    <input type="checkbox" aria-label={`Ambil ${typeNames[t.slot - 1]} dari MS Project`} checked={take.includes(t.slot)}
                      onChange={e => setTake(e.target.checked ? [...take, t.slot] : take.filter(x => x !== t.slot))} />}</td>}
                  <td><b>{t.slot}. {typeShort[t.slot - 1]}</b></td>
                  <td>
                    {t.tasks.length ? <>{t.fileNames.join(' + ')} {t.how && <span className={`ph-sync-how-tag ${t.how}`}>{HOW[t.how]}</span>}
                      {t.shared.length > 0 && <span className="ph-muted"> (bersama tipe {t.shared.join(', ')})</span>}
                      <div className="ph-muted">{range(t.start, t.finish)} · {fmtNum(t.hours)} j{t.people.length ? ` · ${t.people.map(id => nameOf.get(id) ?? '?').join(', ')}` : ''}{t.percent != null ? ` · ${fmtNum(t.percent)}% selesai` : ''}</div></>
                      : <span className="ph-muted">tidak ditemukan</span>}
                    {canPlan && editing !== t.slot && <button className="ph-sync-edit" onClick={() => setEditing(t.slot)}>{t.tasks.length ? 'ubah' : 'pilih task'}</button>}
                    {canPlan && editing === t.slot && <select className="ph-sync-pick" aria-label={`Task MS Project untuk ${typeNames[t.slot - 1]}`} value="" autoFocus
                      onBlur={() => setEditing(null)}
                      onChange={e => { const v = e.target.value; setEditing(null);
                        // "add": one type can be several tasks (Montreal's two skids in one Weave project, 9 Dec)
                        const add = v.startsWith('+'), uid = Number(v.replace('+', ''));
                        setRow({ picks: { ...r.picks, [t.slot]: v === 'none' ? [] : add ? [...new Set([...(r.picks[t.slot]?.length ? r.picks[t.slot] : t.tasks), uid])] : [uid] } }); }}>
                      <option value="">{t.tasks.length ? 'Ganti task…' : 'Pilih task…'}</option>
                      {(r.picks[t.slot]?.length ?? 0) > 0 && <option value="none">Pakai aturan nama lagi</option>}
                      {t.tasks.length > 0 && <optgroup label="Tambah task ke tipe ini">
                        {under.filter(x => !t.tasks.includes(x.uid)).map(x => <option key={`+${x.uid}`} value={`+${x.uid}`}>+ {'  '.repeat(Math.max(0, x.outline - 2))}{x.name}{x.summary ? ' (ringkasan)' : ''}</option>)}
                      </optgroup>}
                      <optgroup label="Ganti dengan">
                      {under.map(x => <option key={x.uid} value={x.uid}>{'  '.repeat(Math.max(0, x.outline - 2))}{x.name}{x.summary ? ' (ringkasan)' : ''}</option>)}
                      </optgroup>
                    </select>}
                  </td>
                  <td>{w && (w.start || w.hours) ? <>{range(w.start, w.finish)}<div className="ph-muted">{fmtNum(w.hours)} j{w.people.length ? ` · ${w.people.map(p => p.name).join(', ')}` : ''}{w.deadline ? ` · tenggat ${fmtDate(w.deadline)}` : ''}{w.progress ? ` · ${fmtNum(Math.round(w.progress * 100))}% (Log Harian)` : ''}</div></>
                    : <span className="ph-muted">{plan?.plan ? '–' : 'belum ada plan'}</span>}</td>
                  <td>{d.map(x => <span key={x} className="ph-sync-diff">{x}</span>)}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
      {dir === 'weave' && canPlan && mapping && project && (
        <div className="ph-mpp-actions">
          <button className="ph-btn ph-btn-sm ph-btn-primary" onClick={onImport} disabled={busy || (Boolean(plan?.plan) && !take.length)}>
            <GitPullRequestArrow size={14} />{plan?.plan ? `Ambil ke Weave (${take.length} tipe)` : 'Buat plan Weave dari file ini'}</button>
          <button className="ph-btn ph-btn-sm" onClick={onStatus} disabled={busy || !mapping.types.some(t => t.percent != null)}
            title="Simpan % selesai dari file (hasil rapat mingguan) sebagai status minggu ini, tanpa mengubah plan">
            Simpan progress rapat{statusDate ? ` (per ${fmtDate(statusDate)})` : ''}</button>
          <span className="ph-muted">Mengambil ke Weave juga menyimpan progress-nya.</span>
        </div>
      )}
    </div>
  );
}

function Done({ done }: { done: { name: string; changes: WriteChange[]; notes: string[] } }) {
  const by = new Map<string, WriteChange[]>();
  for (const c of done.changes) if (!['Weave Tipe'].includes(c.field)) by.set(`${c.project} · ${c.task}`, [...(by.get(`${c.project} · ${c.task}`) ?? []), c]);
  return (
    <div className="ph-sync-done">
      <div className="ph-note ok" role="status"><b>{done.name}</b> diunduh. {by.size ? `${by.size} task di MS Project berubah.` : 'Tidak ada jadwal yang berubah; kolom Weave diisi.'}</div>
      {by.size > 0 && (
        <ul className="ph-sync-changes">
          {[...by].slice(0, 40).map(([k, cs]) => <li key={k}><b>{k}</b>: {cs.map(c => `${c.field} ${c.from || '–'} → ${c.to}`).join('; ')}</li>)}
        </ul>
      )}
      {done.notes.length > 0 && <ul className="ph-sync-notes">{done.notes.map(n => <li key={n}>{n}</li>)}</ul>}
      <details open>
        <summary>Membuka di MS Project</summary>
        <ol>
          <li>Di MS Project: <b>File → Open</b>, ubah jenis file ke <b>XML Format</b>, pilih <b>{done.name}</b>.</li>
          <li>Bila ditanya cara membukanya, pilih <b>As a new project</b>.</li>
          <li>Untuk melihat rencana Weave di samping jadwal: klik kanan judul kolom → <b>Insert Column</b> → <i>Weave Mulai</i>, <i>Weave Selesai</i>, <i>Weave PIC</i>, <i>Weave Jam</i>, <i>Weave Tipe</i>.</li>
          <li>Periksa, lalu <b>File → Save As</b> sebagai .mpp dengan nama revisi berikutnya (mis. <i>…_R2.mpp</i>).</li>
        </ol>
      </details>
    </div>
  );
}
