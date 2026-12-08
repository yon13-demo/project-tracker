'use client';

// Our own task editor for the Rencana Gantt (GANTT_RESEARCH.md §8 #16, as DHTMLX's "custom task editor" demo), opened by
// a double click on a bar instead of the library's dialog. One planned work type: dates (working days counted live),
// allocated hours, PICs as chips with their load in this window, the constraint or the deadline lock, and health signals.
// "Terapkan" puts the change on the chart (unsaved, with the usual preview); Simpan above the chart saves it. Signals are
// separate: they are saved at once (ph_plan_signal_set / _clear, v21).
// With "Durasi ikut PIC" on (#17, effort-driven): more PICs → shorter, fewer → longer, more hours → longer, from the
// start; a finish typed by hand wins.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Lock, X } from 'lucide-react';
import { fmtDate } from '@/lib/projectHours/explorer';
import { isoDay, lastDay } from '@/lib/projectHours/rencana';
import { addWorkdays, effortDays, workdayList, type Loads } from '@/lib/projectHours/rencanaLoad';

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
  unscheduled?: boolean; source?: string | null; anchor?: string;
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
  const origPeople = useMemo(() => [...(t.assigned ?? [])].sort(), [t]);
  const origAlloc = Number(t.alloc ?? 0);
  const origDays = origStart && origFinish ? workdayList(origStart, origFinish, wpw, holidays).length : 0;
  const deadlineDay = t.deadline ? lastDay(t.deadline) : null;

  const [start, setStart] = useState(origStart);
  const [finish, setFinish] = useState(origFinish);
  const [finishTyped, setFinishTyped] = useState(false);
  const [alloc, setAlloc] = useState(String(origAlloc));
  const [people, setPeople] = useState<string[]>(origPeople);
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

  // Effort-driven: the finish follows the PICs and the hours, until a finish is typed by hand.
  const effortFinish = useMemo(() => {
    if (!effortOn || finishTyped || !start || !origDays) return null;
    const n = effortDays(origDays, origPeople.length, people.length, origAlloc, Number(alloc) || 0);
    return addWorkdays(start, n, wpw, holidays);
  }, [effortOn, finishTyped, start, origDays, origPeople.length, people.length, origAlloc, alloc, wpw, holidays]);
  const fin = effortFinish ?? finish;
  const days = start && fin && fin >= start ? workdayList(start, fin, wpw, holidays).length : 0;
  const perPerson = people.length && days ? (Number(alloc) || 0) / people.length / days : 0;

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
  const moveStart = (v: string) => {
    // the same number of working days from the new start
    if (v && start && fin && !effortFinish) setFinish(addWorkdays(v, days || 1, wpw, holidays));
    setStart(v);
  };

  function apply() {
    if (!start || !fin || fin < start) { setErr('Tanggal selesai harus sama dengan atau setelah tanggal mulai.'); return; }
    const a = Number(alloc);
    if (!(a >= 0)) { setErr('Jam alokasi harus angka 0 atau lebih.'); return; }
    const s = local(start), e = local(addDays(fin, 1));
    const ct = lock ? 'fnlt' : ctype;
    const cd = lock ? t.deadline : ['asap', 'alap'].includes(ctype) ? undefined : cdate ? local(cdate) : undefined;
    if (!lock && !['asap', 'alap'].includes(ctype) && !cdate) { setErr('Constraint ini perlu tanggal.'); return; }
    onSave?.({
      start_date: s, end_date: e, duration: gantt ? gantt.calculateDuration({ start_date: s, end_date: e, task: t }) : days,
      alloc: a, hours: `${Math.round(Number(t.actual ?? 0))} / ${Math.round(a)} h`, assigned: people,
      // a type that only had its start anchored keeps that anchor unless a constraint was chosen
      constraint_type: ct === 'asap' && anchorOnly ? 'snet' : ct, constraint_date: ct === 'asap' && anchorOnly ? local(t.anchor!) : cd,
    });
  }
  async function addSignal() {
    if (!t.task_id) return;
    setBusy(true); setErr(await onSignalSet(t.task_id, kind, note)); setBusy(false); setNote('');
  }
  async function clearSignal(id: number) { setBusy(true); setErr(await onSignalClear(id)); setBusy(false); }

  const effortNote = effortFinish && effortFinish !== origFinish
    ? `${people.length} PIC${Number(alloc) !== origAlloc ? `, ${nf.format(Number(alloc) || 0)} j` : ''} → ${days} hari kerja (dari ${origDays})` : null;

  return (
    <div className="ph-te-back" onMouseDown={e => { if (e.target === e.currentTarget) onCancel?.(); }}>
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
          <label>Selesai<input type="date" value={fin} min={start} disabled={!edit} onChange={e => { setFinish(e.target.value); setFinishTyped(true); }} /></label>
          <label>Jam alokasi<input type="number" min={0} step={1} value={alloc} disabled={!edit} onChange={e => setAlloc(e.target.value)} /></label>
          <div className="ph-te-fact"><span>Durasi</span><b>{days} hari kerja</b>
            <small>{people.length ? `≈ ${nf.format(perPerson)} j/hari per orang` : 'belum ada PIC'} · tercatat {nf.format(Number(t.actual ?? 0))} j</small></div>
        </div>
        {effortNote && <p className="ph-te-effort">Durasi ikut PIC: {effortNote}. Ketik tanggal selesai untuk menentukannya sendiri.</p>}

        <div className="ph-te-sec">
          <h3>PIC</h3>
          <div className="ph-te-pics">
            {members.map(m => {
              const on = people.includes(m.id), b = busyIn(m.id), total = b + (on ? perPerson : 0);
              return (
                <button key={m.id} type="button" className={`ph-te-pic${on ? ' on' : ''}${total > hpd + 1e-9 ? ' over' : ''}`} aria-pressed={on} disabled={!edit} onClick={() => toggle(m.id)}
                  title={`${m.name}: sudah ${nf.format(b)} j/hari di periode ini${on ? `, dengan tipe ini ${nf.format(total)} j/hari` : ''}`}>
                  <span className="ph-av" style={{ background: colorOf.get(m.id) ?? '#64748b' }}>{m.name.slice(0, 1).toUpperCase()}</span>
                  {m.name}<small>{nf.format(on ? total : b)} j/hari</small>
                </button>
              );
            })}
          </div>
        </div>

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
    </div>
  );
}
