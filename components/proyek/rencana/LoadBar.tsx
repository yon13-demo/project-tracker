'use client';

// Above the chart while "Beban orang" is on (GANTT_RESEARCH.md §8 #10–#12):
//   - the team: one card per Automation person with their highest planned day from today; planners drag a card onto a
//     work type's row to make that person a PIC (as DHTMLX's team planner demo);
//   - the bottlenecks: runs of days where someone has more planned than hours/day, one at a time, with the work behind
//     it; "Lihat" scrolls the chart there and marks those bars.
import { ChevronLeft, ChevronRight, Crosshair } from 'lucide-react';
import { fmtDate } from '@/lib/projectHours/explorer';
import { peak, type Bottleneck, type Loads } from '@/lib/projectHours/rencanaLoad';

type Member = { id: string; name: string };
type Props = {
  members: Member[]; colorOf: Map<string, string>; loads: Loads; hpd: number; today: string; canPlan: boolean;
  bottlenecks: Bottleneck[]; focus: number | null; onFocus: (i: number | null) => void; labelOf: (id: string) => string;
  onShow?: (id: string, bottleneckIndex: number, atIso: string) => void;   // scroll the chart to one work type of the clash
};
const nf = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });
const initials = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('');

export default function LoadBar({ members, colorOf, loads, hpd, today, canPlan, bottlenecks, focus, onFocus, labelOf, onShow }: Props) {
  const nameOf = new Map(members.map(m => [m.id, m.name]));
  const i = focus ?? 0;
  const b = bottlenecks[i];
  return (
    <div className="ph-rg-load">
      <div className="ph-rg-team" role="list" aria-label="Tim Automation">
        {members.map(m => {
          const p = peak(loads, m.id, today), over = p > hpd;
          return (
            <div key={m.id} role="listitem" className={`ph-rg-person${over ? ' over' : ''}${canPlan ? ' drag' : ''}`} draggable={canPlan}
              onDragStart={e => { e.dataTransfer.setData('text/x-ph-person', m.id); e.dataTransfer.effectAllowed = 'copy'; }}
              title={canPlan ? `Tarik ${m.name} ke baris tipe pekerjaan untuk menjadikannya PIC` : undefined}>
              <span className="ph-av" style={{ background: colorOf.get(m.id) ?? '#64748b' }}>{initials(m.name)}</span>
              <span className="nm">{m.name}</span>
              <span className="pk">{p ? `${nf.format(p)} j/hari` : 'kosong'}</span>
              <span className="bar" aria-hidden="true"><i style={{ width: `${Math.min(1, p / hpd) * 100}%` }} /></span>
            </div>
          );
        })}
      </div>
      <div className={`ph-rg-bneck${b ? ' on' : ''}`} role="status">
        {!b ? <span>Tidak ada bentrok dari hari ini: rencana tiap orang ≤ {nf.format(hpd)} jam per hari kerja.</span> : <>
          <span className="ph-rg-seg">
            <button className="ph-iconbtn" aria-label="Bentrok sebelumnya" disabled={i === 0} onClick={() => onFocus(i - 1)}><ChevronLeft size={15} /></button>
            <b>Bentrok {i + 1}/{bottlenecks.length}</b>
            <button className="ph-iconbtn" aria-label="Bentrok berikutnya" disabled={i >= bottlenecks.length - 1} onClick={() => onFocus(i + 1)}><ChevronRight size={15} /></button>
          </span>
          <span className="txt">
            <b>{nameOf.get(b.person) ?? b.person}</b> · {b.start === b.end ? fmtDate(b.start) : `${fmtDate(b.start)} – ${fmtDate(b.end)}`}
            {' '}({b.days} hari kerja) · puncak <b className="ph-rg-late">{nf.format(b.peak)} j</b> dari {nf.format(hpd)} j/hari ·{' '}
            {b.items.map((id, k) => <span key={id}>{k > 0 && ', '}<button type="button" className="ph-rg-bn-item" onClick={() => onShow?.(id, i, b.start)}
              title="Tampilkan tugas ini di Gantt">{labelOf(id)}</button></span>)}
          </span>
          <button className="ph-chip" aria-pressed={focus != null} onClick={() => onFocus(focus == null ? i : null)}><Crosshair size={13} />{focus == null ? 'Lihat' : 'Tutup'}</button>
        </>}
      </div>
    </div>
  );
}
