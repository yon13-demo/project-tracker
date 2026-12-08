'use client';

// Upload the Project Hour Tracker workbook (PROJECT_HOURS_DASHBOARD.md §5). The browser reads the input cells;
// ph_upload() recomputes every number in the database and returns the check table (workbook vs database).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, FileSpreadsheet, RotateCcw, UploadCloud, XCircle } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { Gate, Nav, type PhAccess } from '@/components/proyek/Shell';
import { Status, useToast } from '@/components/proyek/ui';
import { parseWorkbook } from '@/lib/projectHours/parse';
import type { PhIssue, PhParseResult } from '@/lib/projectHours/types';
import { activeSheetProjects, linkFor, notLinkedWarning, type SheetLink, type WeaveProject } from '@/lib/projectHours/upload';
import { fmtDate, fmtH, fmtIdx, fmtNum, fmtPctF } from '@/lib/projectHours/explorer';
import { jakartaToday } from '@/lib/attendanceSync';

const MAX_BYTES = 10 * 1024 * 1024;

type HistoryRow = { id: number; uploaded_at: string; uploaded_by: string | null; file_name: string; file_modified_at: string | null;
  mpp_export_date: string | null; counts: Record<string, number>; is_current: boolean; check_ok: boolean };
type CheckRow = { slot: number; name: string; active: boolean; ok: boolean; diff: string[];
  workbook: Record<string, number | string | null>; database: Record<string, number | string | null> };
type PageData = { history: HistoryRow[]; links: SheetLink[]; current: { id: number; check: CheckRow[] } | null };
type PlanRef = { slot: number; name: string; code: string | null };
// What the upload did to the plans (schema v12): new plans, plans that keep their dates (the upload is their proposal),
// projects whose 8 Weave tasks could not be found. Absent on a database without v12.
type Plans = { seeded: (PlanRef & { tasks: number; links: number; links_loop: boolean; dated: number })[]; proposed: PlanRef[]; missing_tasks: PlanRef[] };
type UploadResult = { check: CheckRow[]; check_ok: boolean; plans?: Plans };

const when = (iso: string) => new Date(iso).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export default function UploadPage() {
  return <Gate need="upload">{(access, name) => <UploadView access={access} name={name} />}</Gate>;
}

function UploadView({ access, name }: { access: PhAccess; name: string }) {
  const [page, setPage] = useState<PageData | null>(null);
  const [weave, setWeave] = useState<WeaveProject[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<PhParseResult | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'reading' | 'uploading' | null>(null);
  const [result, setResult] = useState<UploadResult | null>(null);
  const [over, setOver] = useState(false);
  const [toast, say] = useToast();
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const [{ data, error }, { data: projects }] = await Promise.all([
      supabase.rpc('ph_upload_page'),
      supabase.from('projects').select('id,project_code,name,company').order('project_code'),
    ]);
    if (error) return say(error.message);
    setPage(data as PageData);
    setWeave((projects ?? []) as WeaveProject[]);
  }, [say]);
  useEffect(() => { load(); }, [load]);

  async function read(f: File) {
    setFile(f); setParsed(null); setResult(null); setReadError(null);
    if (!/\.xlsx$/i.test(f.name)) return setReadError('Pilih file .xlsx (Project Hour Tracker).');
    if (f.size > MAX_BYTES) return setReadError('File lebih dari 10 MB.');
    setBusy('reading');
    await new Promise(r => setTimeout(r, 30));   // let "Membaca…" show before the browser is busy
    try {
      const { default: ExcelJS } = await import('exceljs');
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await f.arrayBuffer());
      setParsed(parseWorkbook(wb, { name: f.name, modifiedAt: new Date(f.lastModified), size: f.size }, jakartaToday()));
    } catch (e) {
      setReadError(`File tidak bisa dibaca: ${(e as Error).message}`);
    } finally { setBusy(null); }
  }

  const active = useMemo(() => (parsed ? activeSheetProjects(parsed.payload) : []), [parsed]);
  const links = page?.links ?? [];
  const warnings: PhIssue[] = useMemo(() => {
    if (!parsed) return [];
    const nl = notLinkedWarning(active, links, weave);
    return nl ? [...parsed.warnings, nl] : parsed.warnings;
  }, [parsed, active, links, weave]);

  async function link(sheetName: string, projectId: string) {
    const { error } = await supabase.rpc('ph_link_project', { p_sheet_name: sheetName, p_project: projectId || null });
    if (error) return say(error.message);
    say(projectId ? `${sheetName} disambungkan` : `Sambungan ${sheetName} dihapus`);
    load();
  }

  async function upload() {
    if (!parsed) return;
    setBusy('uploading');
    const { data, error } = await supabase.rpc('ph_upload', { p: { ...parsed.payload, warnings, counts: parsed.counts } });
    setBusy(null);
    if (error) return say(error.message);
    const r = data as UploadResult;
    setResult(r);
    say(r.check_ok ? 'Upload selesai — semua angka cocok dengan workbook' : 'Upload selesai — ada angka yang berbeda, lihat tabel cek');
    load();
  }

  async function makeCurrent(id: number) {
    const { error } = await supabase.rpc('ph_set_current', { p_upload: id });
    if (error) return say(error.message);
    say('Upload itu sekarang yang tampil di TV dan Explorer');
    load();
  }

  const c = parsed?.counts;
  return (
    <div className="ph-wrap">
      <Nav tab="upload" name={name} access={access} />
      <header className="ph-head">
        <div>
          <h1 className="ph-title">Upload workbook</h1>
          <p className="ph-sub">Project Hour Tracker v23 / v24. Hanya sel input yang dikirim; semua angka dihitung ulang di database. 10 upload terakhir disimpan.</p>
        </div>
      </header>

      <div className="ph-grid ph-g-main" style={{ alignItems: 'start' }}>
        <section className="ph-card">
          <div className={`ph-drop${over ? ' over' : ''}`}
            onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
            onDrop={e => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files?.[0]; if (f) read(f); }}>
            <FileSpreadsheet size={34} strokeWidth={1.5} />
            <div>
              <strong style={{ fontSize: 16 }}>{file ? file.name : 'Tarik file ke sini'}</strong>
              <p className="ph-muted">{file ? `${fmtNum(file.size / 1024)} KB · disimpan ${new Date(file.lastModified).toLocaleString('id-ID')}` : 'atau pilih dari komputer — .xlsx, maks 10 MB'}</p>
            </div>
            <button className="ph-btn" onClick={() => input.current?.click()} disabled={busy !== null}>{file ? 'Pilih file lain' : 'Pilih file'}</button>
            <input ref={input} type="file" accept=".xlsx" hidden onChange={e => { const f = e.target.files?.[0]; if (f) read(f); e.target.value = ''; }} />
          </div>
          {busy === 'reading' && <p className="ph-muted" style={{ marginTop: 14 }} role="status">Membaca workbook… (beberapa detik)</p>}
          {readError && <div className="ph-note error" style={{ marginTop: 14 }} role="alert">{readError}</div>}

          {parsed && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 16 }}>
              {parsed.errors.length > 0 && (
                <div className="ph-note error" role="alert"><strong>Upload diblokir — perbaiki dulu di workbook:</strong>
                  <ul>{parsed.errors.map((e, i) => <li key={i}>{e.message}</li>)}</ul></div>
              )}
              {warnings.length > 0 && (
                <div className="ph-note warn"><strong>Perlu dicek ({warnings.length})</strong>
                  <ul>{warnings.map((w, i) => <li key={i}>{w.message}</li>)}</ul></div>
              )}
              {parsed.errors.length === 0 && warnings.length === 0 && <div className="ph-note ok">Tidak ada masalah di workbook.</div>}

              <div>
                <div className="ph-card-title" style={{ marginBottom: 8 }}>Project Weave</div>
                <p className="ph-muted" style={{ marginBottom: 8 }}>Sambungkan sekali; nama diingat untuk upload berikutnya. Kode & klien tampil di Explorer.</p>
                <div className="ph-table-wrap">
                  <table className="ph-table">
                    <thead><tr><th>Di workbook</th><th>Project Weave</th><th /></tr></thead>
                    <tbody>{active.map(p => {
                      const l = linkFor(p.name, links, weave);
                      return (
                        <tr key={p.slot}>
                          <td><strong>{p.name}</strong></td>
                          <td>
                            <select className="ph-select" value={l.project?.id ?? ''} onChange={e => link(p.name, e.target.value)} aria-label={`Project Weave untuk ${p.name}`}>
                              <option value="">— belum disambungkan —</option>
                              {weave.map(w => <option key={w.id} value={w.id}>{w.project_code} · {w.name}</option>)}
                            </select>
                          </td>
                          <td>{l.kind === 'auto' ? <span className="ph-tag">otomatis dari kode</span> : l.kind === 'linked' ? <span className="ph-tag">tersimpan</span> : null}</td>
                        </tr>
                      );
                    })}</tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </section>

        <aside className={`ph-card${parsed && !parsed.errors.length ? ' ph-hero' : ''}`} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="ph-card-title" style={{ marginBottom: 0 }}>Isi workbook</div>
          {c ? (
            <div className="ph-grid ph-g2" style={{ gap: 8 }}>
              {[['Baris log', fmtNum(c.log_rows)], ['Proyek aktif', fmtNum(c.active_projects)], ['PIC', fmtNum(c.pics)],
                ['Task MPP', fmtNum(c.mpp_tasks)], ['Mapping OK', `${c.mapping_ok} / ${c.mapping_rows}`], ['Export MPP', fmtDate(c.mpp_export_date)],
                ['Link antar tipe', fmtNum(c.links ?? 0)]]
                .map(([k, v]) => <div key={k} className="ph-card-2"><div className="ph-muted" style={{ fontSize: 12 }}>{k}</div><div style={{ fontSize: 20, fontWeight: 600 }} className="ph-num">{v}</div></div>)}
            </div>
          ) : <p className="ph-muted">Pilih file untuk melihat isinya sebelum upload.</p>}
          {parsed?.payload.check_ref_date && <p className="ph-muted" style={{ fontSize: 13 }}>Angka Excel di file ini dihitung per {fmtDate(parsed.payload.check_ref_date, 'long')}; tabel cek memakai tanggal itu.</p>}
          <button className="ph-btn ph-btn-primary" style={{ justifyContent: 'center', height: 46, ...(parsed && !parsed.errors.length ? { background: 'var(--ph-on-ink)', color: 'var(--ph-ink)' } : {}) }}
            onClick={upload} disabled={!parsed || parsed.errors.length > 0 || busy !== null}>
            <UploadCloud size={17} />{busy === 'uploading' ? 'Mengupload…' : 'Upload ke Weave'}
          </button>
        </aside>
      </div>

      {result?.plans && <PlansCard plans={result.plans} />}

      {(result || page?.current) && (
        <section className="ph-card" style={{ marginTop: 16 }}>
          <div className="ph-card-title">
            <span>{result ? 'Cek: workbook vs database' : 'Cek upload yang aktif'}</span>
            {result && (result.check_ok ? <span className="ph-tag ink">semua cocok</span> : <span className="ph-tag" style={{ color: 'var(--ph-red)' }}>ada yang berbeda</span>)}
          </div>
          <CheckTable rows={(result?.check ?? page?.current?.check ?? []).filter(r => r.active)} />
        </section>
      )}

      <HoursSource onChanged={() => say('Sumber jam aktual diganti; TV dan Explorer langsung mengikuti')} onError={say} />

      <section className="ph-card" style={{ marginTop: 16 }}>
        <div className="ph-card-title">Riwayat upload</div>
        {!page ? <p className="ph-muted">Memuat…</p> : page.history.length === 0 ? <p className="ph-muted">Belum ada upload. Upload pertama langsung tampil di TV dan Explorer.</p> : (
          <div className="ph-list">
            {page.history.map(h => (
              <div key={h.id} className="ph-row">
                <div className="ph-row-main">
                  <strong>{h.file_name}</strong>
                  <span className="ph-muted" style={{ fontSize: 13 }}>
                    {when(h.uploaded_at)} · {h.uploaded_by ?? '–'} · {fmtNum(h.counts.log_rows ?? 0)} baris log · {fmtNum(h.counts.active_projects ?? 0)} proyek · MPP {fmtDate(h.mpp_export_date)}
                  </span>
                </div>
                {h.check_ok ? <CheckCircle2 size={18} color="var(--ph-green)" aria-label="Cek cocok" /> : <XCircle size={18} color="var(--ph-red)" aria-label="Cek berbeda" />}
                {h.is_current ? <span className="ph-tag ink">Aktif</span>
                  : <button className="ph-btn ph-btn-sm" onClick={() => makeCurrent(h.id)}><RotateCcw size={13} />Jadikan aktif</button>}
              </div>
            ))}
          </div>
        )}
      </section>
      {toast}
    </div>
  );
}

const FIELDS: { key: string; label: string; fmt: (v: number | string | null) => string }[] = [
  { key: 'allocated', label: 'Allocated', fmt: v => (typeof v === 'number' ? fmtH(v) : '–') },
  { key: 'actual', label: 'Actual', fmt: v => (typeof v === 'number' ? fmtH(v) : '–') },
  { key: 'progress', label: 'Progress', fmt: v => (typeof v === 'number' ? fmtPctF(v) : '–') },
  { key: 'index', label: 'Indeks', fmt: v => (typeof v === 'number' ? fmtIdx(v) : '–') },
  { key: 'health', label: 'HEALTH', fmt: v => (v == null ? '–' : String(v)) },
  { key: 'alarms', label: 'Alarm', fmt: v => (v == null ? '–' : String(v)) },
];

function CheckTable({ rows }: { rows: CheckRow[] }) {
  if (!rows.length) return <p className="ph-muted">Workbook ini tidak membawa hasil Ringkasan untuk dibandingkan.</p>;
  return (
    <div className="ph-table-wrap">
      <table className="ph-table">
        <thead><tr><th>Project</th>{FIELDS.map(f => <th key={f.key} className={f.key === 'health' ? '' : 'r'}>{f.label}</th>)}<th /></tr></thead>
        <tbody>{rows.map(r => (
          <tr key={r.slot}>
            <td><strong>{r.name}</strong></td>
            {FIELDS.map(f => {
              const bad = r.diff.includes(f.key);
              return (
                <td key={f.key} className={f.key === 'health' ? '' : 'r'}>
                  {f.key === 'health' && !bad ? <Status value={String(r.database.health)} />
                    : bad ? <span className="bad" title="workbook → database">{f.fmt(r.workbook[f.key])} → {f.fmt(r.database[f.key])}</span>
                    : f.fmt(r.database[f.key])}
                </td>
              );
            })}
            <td>{r.ok ? <CheckCircle2 size={17} color="var(--ph-green)" aria-label="cocok" /> : <XCircle size={17} color="var(--ph-red)" aria-label="berbeda" />}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

// Phase 6 (PROJECT_HOURS_DASHBOARD.md §13.5): the first upload of a linked project creates its plan in Weave;
// later uploads leave the plan as it is.
function PlansCard({ plans }: { plans: Plans }) {
  const { seeded, proposed, missing_tasks: missing } = plans;
  if (!seeded.length && !proposed.length && !missing.length) return null;
  const label = (p: PlanRef) => (p.code ? `${p.code} · ${p.name}` : p.name);
  return (
    <section className="ph-card" style={{ marginTop: 16 }}>
      <div className="ph-card-title">Plan di Weave</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {seeded.length > 0 && (
          <div className="ph-note ok"><strong>Plan baru dibuat dari upload ini ({seeded.length})</strong>
            <ul>{seeded.map(p => (
              <li key={p.slot}>{label(p)}: {p.tasks} tipe ({p.dated} bertanggal), {p.links} link
                {p.links_loop ? ' (link berputar: tidak ada link yang dipakai, perbaiki kolom P)' : ''}. Baseline pertama disimpan.</li>
            ))}</ul></div>
        )}
        {proposed.length > 0 && (
          <div className="ph-note"><strong>Plan sudah ada, tidak diubah ({proposed.length})</strong>
            <p style={{ margin: '4px 0 0' }}>Plan di Weave yang dipakai. Tanggal MPP dari upload ini disimpan untuk dibandingkan (Sync dari MPP menyusul): {proposed.map(label).join(', ')}.</p></div>
        )}
        {missing.length > 0 && (
          <div className="ph-note warn"><strong>Plan belum bisa dibuat ({missing.length})</strong>
            <p style={{ margin: '4px 0 0' }}>8 tipe pekerjaan Automation tidak ditemukan di project Weave: {missing.map(label).join(', ')}.</p></div>
        )}
      </div>
    </section>
  );
}

// Where the actual hours come from (ph_config.log_source, schema v13): Weave's worklog (live) or the workbook's Log Harian.
type SourceSide = { rows: number; hours: number; first: string | null; last: string | null };
type SourceInfo = { source: 'weave' | 'upload'; updated_at: string | null; updated_by: string | null; weave: SourceSide; upload: SourceSide };
function HoursSource({ onChanged, onError }: { onChanged: () => void; onError: (m: string) => void }) {
  const [info, setInfo] = useState<SourceInfo | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    supabase.rpc('ph_log_source_get').then(({ data, error }) => {
      if (error) setMissing(true); else setInfo(data as SourceInfo);
    });
  }, []);
  async function set(source: 'weave' | 'upload') {
    setBusy(true);
    const { data, error } = await supabase.rpc('ph_log_source_set', { p_source: source });
    setBusy(false);
    if (error) return onError(error.message);
    setInfo(data as SourceInfo);
    onChanged();
  }
  if (missing) return null;   // database without v13
  const side = (k: 'weave' | 'upload', title: string, sub: string) => {
    const v = info?.[k];
    return (
      <button type="button" className="ph-card-2 ph-src" aria-pressed={info?.source === k} disabled={busy || !info} onClick={() => info?.source !== k && set(k)}>
        <div style={{ fontWeight: 600 }}>{title}{info?.source === k && <span className="ph-chip" style={{ marginLeft: 8 }}>dipakai</span>}</div>
        <div className="ph-muted" style={{ fontSize: 13 }}>{sub}</div>
        {v && <div className="ph-num" style={{ marginTop: 6 }}>{fmtNum(v.rows)} baris · {fmtH(v.hours)}{v.first ? ` · ${fmtDate(v.first)} – ${fmtDate(v.last)}` : ''}</div>}
      </button>
    );
  };
  return (
    <section className="ph-card" style={{ marginTop: 16 }}>
      <div className="ph-card-title">Sumber jam aktual</div>
      <p className="ph-muted" style={{ marginTop: 0 }}>Jam aktual, progress dan Selesai? per proyek × tipe. Tabel cek upload selalu membandingkan workbook dengan workbook.</p>
      <div className="ph-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
        {side('weave', 'Weave (langsung)', 'Entri kerja tim Automation di Weave, dibagi per tugas; progress dari langkah yang disetujui PM. Hanya proyek yang tertaut.')}
        {side('upload', 'Log Harian workbook', 'Sheet Log Harian dari upload terakhir.')}
      </div>
      {info?.updated_by && <p className="ph-muted" style={{ fontSize: 12, marginBottom: 0 }}>Terakhir diganti oleh {info.updated_by}, {info.updated_at ? when(info.updated_at) : ''}.</p>}
    </section>
  );
}
