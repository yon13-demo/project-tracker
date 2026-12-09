'use client';

// Our own task editor for the Rencana Gantt (GANTT_RESEARCH.md §8 #16, as DHTMLX's "custom task editor" demo), opened by
// a double click on a bar instead of the library's dialog. One planned work type: dates (working days counted live),
// allocated hours, PICs as chips with their load in this window, the constraint or the deadline lock, and health signals.
// "Terapkan" puts the change on the chart (unsaved, with the usual preview); Simpan above the chart saves it. Signals are
// separate: they are saved at once (ph_plan_signal_set / _clear, v21).
// With "Durasi ikut PIC" on (#17, effort-driven): more PICs → shorter, fewer → longer, more hours → longer, from the
// start; a finish typed by hand wins. "Bagian & jeda" (#18, v22): a type paused and continued later; the work stays, a
// pause pushes the finish on.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Lock, Pause, X } from 'lucide-react';
import { fmtDate } from '@/lib/projectHours/explorer';
import { isoDay, lastDay } from '@/lib/projectHours/rencana';
import { effortDays, type Loads } from '@/lib/projectHours/rencanaLoad';
import { cutAt, moveTo, pausesOf, removePause, resizeTo, withTotalDays, workDaysOf, type Seg } from '@/lib/projectHours/rencanaSplit';

export type Signal = { id: number; task_id: string; kind: string; note: string; set_by?: string | null; set_at?: string };
export const SIGNAL_LABEL: Record<string, string> = {
  blocker: 'Terhambat', menunggu_klien: 'Menunggu klien', keputusan: 'Perlu keputusan', material: 'Material', sdm: 'Kurang orang',
};
const CONSTRAINTS: [string, string][] = [
  ['asap', 'Secepatnya'], ['alap', 'Selambatnya'], ['snet', 'Mulai tidak sebelum'], ['snlt', 'Mulai tidak setelah'],
  ['fnet', 'Selesai tidak sebelum'], ['fnlt', 'Selesai tidak setelah'], ['mso', 'Harus mulai pada'], ['mfo', 'Harus selesai pada'],
];
const nf = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const local = (iso: string) => new Date(`${iso}T00:00:00`);

type Task = {
  id: string | number; text: string; project: string; slot?: number; task_id?: string; start_date?: Date; end_date?: Date; duration?: number;
  alloc?: number; actual?: number; assigned?: string[]; constraint_type?: string; constraint_date?: Date; deadline?: Date; kind?: string;
  unscheduled?: boolean; source?: string | null; anchor?: string; segments?: Seg[]; shares?: Record<string, number>;
  progress?: number; mpp?: { pct: number; date: string; prev: number | null } | null;
};
type GanttLike = { calculateDuration: (o: { start_date: Date; end_date: Date; task?: unknown }) => number };
type Props = {
  // from the chart (the wrapper clones this element with them)
  data?: Task; gantt?: GanttLike; onSave?: (t: Record<string, unknown>) => void; onCancel?: () => void;
  // ours
  members: { id: string; name: string }[]; colorOf: Map<string, string>; loads: Loads; hpd: number; wpw: number; holidays: Set<string>;
  canPlan: boolean; effortOn: boolean; signals: Signal[]; signalsOf?: (taskId: string) => Signal[];
  onSignalSet: (taskId: string, kind: string, note: string) => Promise<string | null>; onSignalClear: (id: number) => Promise<string | null>;
};

export default function TaskEditor({ data, gantt, onSave, onCancel, members, colorOf, loads, hpd, wpw, holidays, canPlan, effortOn, signals: given, signalsOf, onSignalSet, onSignalClear }: Props) {
  const t = data!;
  const signals = t.task_id && signalsOf ? signalsOf(t.task_id) : given;
  const planned = !!t.task_id && t.source === 'plan';
  const edit = canPlan && planned;
  const origStart = isoDay(t.start_date) ?? '', origFinish = lastDay(t.end_date) ?? '';
  const origSegs = useMemo(() => (t.segments?.length ?? 0) >= 2 ? t.segments! : [], [t]);
  const origPeople = useMemo(() => [...(t.assigned ?? [])].sort(), [t]);
  const origAlloc = Number(t.alloc ?? 0);
  const origDays = origStart && origFinish ? workDaysOf(origStart, origFinish, origSegs, wpw, holidays).length : 0;
  const deadlineDay = t.deadline ? lastDay(t.deadline) : null;

  // The schedule as the planner shapes it (start, finish, parts); effort-driven works on top of it.
  const [base, setBase] = useState<{ start: string; finish: string; segs: Seg[] }>({ start: origStart, finish: origFinish, segs: origSegs });
  const [finishTyped, setFinishTyped] = useState(false);
  const [pauseAt, setPauseAt] = useState('');
  const [pauseDays, setPauseDays] = useState('5');
  const [alloc, setAlloc] = useState(String(origAlloc));
  const [people, setPeople] = useState<string[]>(origPeople);
  // The split of the hours (v26): a % for some PICs; the others share the rest equally. Empty for all = equal.
  const [pct, setPct] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(t.shares ?? {}).map(([k, v]) => [k, String(Math.round(v * 1000) / 10)])));
  const lockedNow = t.constraint_type === 'fnlt' && !!t.deadline && isoDay(t.constraint_date) === isoDay(t.deadline);
  const [lock, setLock] = useState(lockedNow);
  const anchorOnly = !!t.anchor && t.constraint_type === 'snet' && isoDay(t.constraint_date) === t.anchor;
  const [ctype, setCtype] = useState(lockedNow || anchorOnly ? 'asap' : t.constraint_type ?? 'asap');
  const [cdate, setCdate] = useState(lockedNow || anchorOnly ? '' : isoDay(t.constraint_date) ?? '');
  const [kind, setKind] = useState('blocker');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel?.(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onCancel]);

  // Effort-driven: the length follows the PICs and the hours, until a finish is typed by hand.
  const plan = useMemo(() => {
    if (!effortOn || finishTyped || !base.start || !origDays) return base;
    const n = effortDays(origDays, origPeople.length, people.length, origAlloc, Number(alloc) || 0);
    return n === workDaysOf(base.start, base.finish, base.segs, wpw, holidays).length ? base : withTotalDays(base.start, base.finish, base.segs, n, wpw, holidays);
  }, [effortOn, finishTyped, base, origDays, origPeople.length, people.length, origAlloc, alloc, wpw, holidays]);
  const start = plan.start, fin = plan.finish;
  const days = start && fin && fin >= start ? workDaysOf(start, fin, plan.segs, wpw, holidays).length : 0;
  const typed = people.filter(id => (pct[id] ?? '').trim() !== '');
  const typedSum = typed.reduce((a, id) => a + (Number(pct[id]) || 0), 0);
  const restPct = people.length > typed.length ? Math.max(0, 100 - typedSum) / (people.length - typed.length) : 0;
  const pctOf = (id: string) => (typed.includes(id) ? Number(pct[id]) || 0 : restPct);
  const splitErr = people.length < 2 || !typed.length ? null
    : typed.some(id => !(Number(pct[id]) > 0 && Number(pct[id]) <= 100)) ? 'Bagian tiap PIC harus lebih dari 0% dan paling banyak 100%.'
    : typedSum > 100.05 ? `Bagian PIC berjumlah ${nf.format(typedSum)}%, lebih dari 100%.`
    : typed.length === people.length && Math.abs(typedSum - 100) > 0.05 ? `Bagian PIC berjumlah ${nf.format(typedSum)}%, harus 100%.`
    : typed.length < people.length && typedSum >= 99.95 ? 'Sisakan bagian untuk PIC yang dikosongkan, atau isi semuanya sampai 100%.' : null;
  const perDayOf = (id: string) => (people.includes(id) && days ? (Number(alloc) || 0) * (people.length === 1 ? 1 : pctOf(id) / 100) / days : 0);
  const perPerson = people.length ? Math.max(...people.map(perDayOf)) : 0;
  const even = !typed.length || people.length < 2;
  const pauses = pausesOf(plan.segs);

  // A person's highest planned day inside this window, without this type (what they already carry).
  const busyIn = (pid: string) => {
    let p = 0;
    for (const [d, c] of loads.get(pid) ?? []) {
      if (d < start || d > fin) continue;
      p = Math.max(p, c.hours - (c.items.find(i => i.id === String(t.id))?.hours ?? 0));
    }
    return p;
  };
  const toggle = (pid: string) => setPeople(ps => (ps.includes(pid) ? ps.filter(x => x !== pid) : [...ps, pid].sort()));
  // A new start moves the whole type (its parts too); a new finish trims or extends the last part.
  const moveStart = (v: string) => { if (v && start && fin) setBase(moveTo(start, fin, plan.segs, v, wpw, holidays)); };
  const moveFinish = (v: string) => { if (v && start && fin && v >= start) { setBase(resizeTo(start, fin, plan.segs, v, wpw, holidays)); setFinishTyped(true); } };
  const addPause = () => {
    const r = pauseAt ? cutAt(start, fin, plan.segs, pauseAt, Math.max(1, Math.round(Number(pauseDays) || 0)), wpw, holidays) : null;
    if (!r) { setErr('Jeda harus mulai di dalam bar, setelah hari pertamanya, dan lamanya minimal 1 hari kerja.'); return; }
    setErr(null); setBase(r); setFinishTyped(true); setPauseAt('');
  };
  const dropPause = (i: number) => { const r = removePause(plan.segs, i, wpw, holidays); if (r) { setBase(r); setFinishTyped(true); } };

  function apply() {
    if (!start || !fin || fin < start) { setErr('Tanggal selesai harus sama dengan atau setelah tanggal mulai.'); return; }
    const a = Number(alloc);
    if (!(a >= 0)) { setErr('Jam alokasi harus angka 0 atau lebih.'); return; }
    const s = local(start), e = local(addDays(fin, 1));
    const ct = lock ? 'fnlt' : ctype;
    const cd = lock ? t.deadline : ['asap', 'alap'].includes(ctype) ? undefined : cdate ? local(cdate) : undefined;
    if (!lock && !['asap', 'alap'].includes(ctype) && !cdate) { setErr('Constraint ini perlu tanggal.'); return; }
    if (splitErr) { setErr(splitErr); return; }
    // always an object (empty = equal), as the rows carry it: an undone split must not linger on the chart
    const shares: Record<string, number> = people.length >= 2 && typed.length ? Object.fromEntries(typed.map(id => [id, Math.round((Number(pct[id]) || 0) * 10) / 1000])) : {};
    onSave?.({
      start_date: s, end_date: e, duration: gantt ? gantt.calculateDuration({ start_date: s, end_date: e, task: t }) : days,
      segments: plan.segs.length >= 2 ? plan.segs : undefined,
      alloc: a, hours: `${Math.round(Number(t.actual ?? 0))} / ${Math.round(a)} h`, assigned: people, shares,
      // a type that only had its start anchored keeps that anchor unless a constraint was chosen
      constraint_type: ct === 'asap' && anchorOnly ? 'snet' : ct, constraint_date: ct === 'asap' && anchorOnly ? local(t.anchor!) : cd,
    });
  }
  async function addSignal() {
    if (!t.task_id) return;
    setBusy(true); setErr(await onSignalSet(t.task_id, kind, note)); setBusy(false); setNote('');
  }
  async function clearSignal(id: number) { setBusy(true); setErr(await onSignalClear(id)); setBusy(false); }

  const effortNote = plan !== base && fin !== base.finish
    ? `${people.length} PIC${Number(alloc) !== origAlloc ? `, ${nf.format(Number(alloc) || 0)} j` : ''} → ${days} hari kerja (dari ${origDays})` : null;

  // On <body>: the chart's box may be hidden (the PERT view opens the editor too).
  return createPortal(
    <div className="ph-te-back ph" onMouseDown={e => { if (e.target === e.currentTarget) onCancel?.(); }}>
      <section className="ph-te" role="dialog" aria-modal="true" aria-labelledby="ph-te-title">
        <header className="ph-te-head">
          <div>
            <span className="ph-te-eyebrow">{t.project}{t.slot ? ` · tipe ${t.slot}` : ''}{planned ? '' : ' · tanggal MS Project'}</span>
            <h2 id="ph-te-title">{t.text.replace(/^\d+\.\s*/, '')}</h2>
          </div>
          <button className="ph-iconbtn" onClick={onCancel} aria-label="Tutup"><X size={16} /></button>
        </header>
        {!planned && <p className="ph-note">Tipe ini belum punya plan Weave: tanggalnya dari MS Project (upload terakhir) dan tidak bisa diubah di sini.</p>}
        {planned && !canPlan && <p className="ph-note">Hanya planner yang bisa mengubah plan.</p>}

        <div className="ph-te-grid">
          <label>Mulai<input ref={first} type="date" value={start} disabled={!edit} onChange={e => moveStart(e.target.value)} /></label>
          <label>Selesai<input type="date" value={fin} min={start} disabled={!edit} onChange={e => moveFinish(e.target.value)} /></label>
          <label>Jam alokasi<input type="number" min={0} step={1} value={alloc} disabled={!edit} onChange={e => setAlloc(e.target.value)} /></label>
          <div className="ph-te-fact"><span>Durasi</span><b>{days} hari kerja</b>
            <small>{people.length ? `≈ ${nf.format(perPerson)} j/hari ${even ? 'per orang' : 'paling banyak per orang'}` : 'belum ada PIC'} · tercatat {nf.format(Number(t.actual ?? 0))} j</small>
            <small>Progress {Math.round((t.progress ?? 0) * 100)}% (Log Harian){t.mpp ? ` · rapat MS Project ${Math.round(t.mpp.pct * 100)}% per ${new Date(`${t.mpp.date}T00:00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })}` : ''}</small></div>
        </div>
        {effortNote && <p className="ph-te-effort">Durasi ikut PIC: {effortNote}. Ketik tanggal selesai untuk menentukannya sendiri.</p>}

        <div className="ph-te-sec">
          <h3>PIC</h3>
          <div className="ph-te-pics">
            {members.map(m => {
              const on = people.includes(m.id), b = busyIn(m.id), total = b + (on ? perDayOf(m.id) : 0);
              return (
                <button key={m.id} type="button" className={`ph-te-pic${on ? ' on' : ''}${total > hpd + 1e-9 ? ' over' : ''}`} aria-pressed={on} disabled={!edit} onClick={() => toggle(m.id)}
                  title={`${m.name}: sudah ${nf.format(b)} j/hari di periode ini${on ? `, dengan tipe ini ${nf.format(total)} j/hari` : ''}`}>
                  <span className="ph-av" style={{ background: colorOf.get(m.id) ?? '#64748b' }}>{m.name.slice(0, 1).toUpperCase()}</span>
                  {m.name}<small>{nf.format(on ? total : b)} j/hari</small>
                </button>
              );
            })}
          </div>
          {people.length >= 2 && (
            <div className="ph-te-split" role="group" aria-label="Pembagian jam antar PIC">
              <div className="ph-te-split-head"><b>Pembagian jam</b><small>kosong = rata dari sisanya</small>
                {typed.length > 0 && edit && <button type="button" className="ph-chip" onClick={() => setPct({})}>Rata semua</button>}</div>
              {people.map(id => {
                const m = members.find(x => x.id === id), share = pctOf(id), hours = (Number(alloc) || 0) * share / 100;
                return (
                  <label key={id} className="ph-te-split-row">
                    <span className="ph-av" style={{ background: colorOf.get(id) ?? '#64748b' }}>{(m?.name ?? '?').slice(0, 1).toUpperCase()}</span>
                    <span className="nm">{m?.name ?? '?'}</span>
                    <span className="in"><input type="number" min={1} max={100} step={5} inputMode="decimal" value={pct[id] ?? ''} disabled={!edit}
                      placeholder={nf.format(Math.round(restPct * 10) / 10)} aria-label={`Bagian jam ${m?.name ?? ''} (%)`}
                      onChange={e => setPct(p => ({ ...p, [id]: e.target.value }))} />%</span>
                    <span className="h">{nf.format(Math.round(hours * 10) / 10)} j · {nf.format(perDayOf(id))} j/hari</span>
                  </label>
                );
              })}
              {splitErr && <p className="ph-te-split-err" role="alert">{splitErr}</p>}
            </div>
          )}
        </div>

        {planned && (
          <div className="ph-te-sec">
            <h3>Bagian &amp; jeda <small>jam kerja tetap; jeda menggeser selesai</small></h3>
            {plan.segs.length >= 2 ? (
              <ol className="ph-te-parts">
                {plan.segs.map((g, i) => (
                  <li key={`${g.start}-${i}`}>
                    <span><b>Bagian {i + 1}</b> {fmtDate(g.start)} – {fmtDate(g.finish)}</span>
                    {i < pauses.length && <span className="pause"><Pause size={12} aria-hidden="true" />jeda {fmtDate(pauses[i].start)} – {fmtDate(pauses[i].finish)}
                      {edit && <button className="ph-chip" onClick={() => dropPause(i)}>Hapus jeda</button>}</span>}
                  </li>
                ))}
              </ol>
            ) : <p className="ph-muted">Satu bagian, tanpa jeda.</p>}
            {edit && (
              <div className="ph-te-addsig">
                <label className="inline">Jeda mulai<input type="date" value={pauseAt} min={start} max={fin} onChange={e => setPauseAt(e.target.value)} /></label>
                <label className="inline">selama<input type="number" min={1} max={120} value={pauseDays} onChange={e => setPauseDays(e.target.value)} style={{ width: 76 }} /></label>
                <span className="ph-muted">hari kerja</span>
                <button className="ph-chip" disabled={!pauseAt} onClick={addPause}><Pause size={13} />Tambah jeda</button>
              </div>
            )}
          </div>
        )}

        <div className="ph-te-sec">
          <h3>Jadwal</h3>
          {deadlineDay && (
            <label className="ph-te-check"><input type="checkbox" checked={lock} disabled={!edit} onChange={e => setLock(e.target.checked)} />
              <Lock size={13} /> Kunci tenggat: tidak boleh selesai setelah {fmtDate(deadlineDay)} (finish baseline)</label>
          )}
          {!lock && (
            <div className="ph-te-grid two">
              <label>Constraint<select value={ctype} disabled={!edit} onChange={e => setCtype(e.target.value)}>
                {CONSTRAINTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
              {!['asap', 'alap'].includes(ctype) && <label>Tanggal constraint<input type="date" value={cdate} disabled={!edit} onChange={e => setCdate(e.target.value)} /></label>}
            </div>
          )}
        </div>

        {planned && (
          <div className="ph-te-sec">
            <h3>Sinyal <small>tersimpan langsung</small></h3>
            {signals.length === 0 && <p className="ph-muted">Belum ada sinyal.</p>}
            <ul className="ph-te-signals">
              {signals.map(s => (
                <li key={s.id}><span className={`ph-sig ph-sig-${s.kind}`}>{SIGNAL_LABEL[s.kind] ?? s.kind}</span>
                  <span className="note">{s.note || '–'}<small>{s.set_by ? `${s.set_by}, ` : ''}{s.set_at ? new Date(s.set_at).toLocaleDateString('id-ID') : ''}</small></span>
                  {canPlan && <button className="ph-chip" disabled={busy} onClick={() => clearSignal(s.id)}>Selesai</button>}</li>
              ))}
            </ul>
            {canPlan && (
              <div className="ph-te-addsig">
                <select value={kind} onChange={e => setKind(e.target.value)} aria-label="Jenis sinyal">
                  {Object.entries(SIGNAL_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                <input value={note} onChange={e => setNote(e.target.value)} placeholder="Catatan singkat" aria-label="Catatan sinyal" maxLength={500} />
                <button className="ph-chip" disabled={busy} onClick={addSignal}>Tambah sinyal</button>
              </div>
            )}
          </div>
        )}

        {err && <p className="ph-note error" role="alert">{err}</p>}
        <footer className="ph-te-foot">
          <button className="ph-chip" onClick={onCancel}>Batal</button>
          {edit && <button className="ph-btn ph-btn-primary ph-btn-sm" onClick={apply}>Terapkan ke Gantt</button>}
        </footer>
      </section>
    </div>, document.body);
}
