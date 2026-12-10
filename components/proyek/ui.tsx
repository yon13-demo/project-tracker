'use client';

// Small shared pieces of the Project Hours pages (Talmo format, PROJECT_HOURS_DASHBOARD.md §7.1).
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { fmtPctF, initials, stage, type Dot, type PhProject } from '@/lib/projectHours/explorer';

export const HEALTH_CLASS: Record<string, string> = {
  KRITIS: 'ph-s-kritis', WASPADA: 'ph-s-waspada', 'ON TRACK': 'ph-s-ok', 'Belum mulai': 'ph-s-none', 'Tidak aktif': 'ph-s-none',
  'OVER QUOTA': 'ph-s-kritis', Kritis: 'ph-s-kritis', Waspada: 'ph-s-waspada', Aman: 'ph-s-ok',
  Selesai: 'ph-s-ok', Berjalan: 'ph-s-waspada', 'Belum Mulai': 'ph-s-none',
  'BENTROK (overload)': 'ph-s-kritis', BENTROK: 'ph-s-kritis', 'Multi-task': 'ph-s-waspada', OK: 'ph-s-ok', 'Tanpa PIC': 'ph-s-none',
  'Beban tinggi': 'ph-s-waspada', Normal: 'ph-s-ok',
};

export function Status({ value, label }: { value: string; label?: string }) {
  const v = value ?? '';
  return <span className={`ph-status ${HEALTH_CLASS[v] ?? 'ph-s-none'}`}>{label ?? v}</span>;
}

export function Ring({ value, size = 64, stroke = 6, label }: { value: number; size?: number; stroke?: number; label?: string }) {
  const r = (size - stroke) / 2;
  const len = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value || 0));
  return (
    <span className="ph-ring" style={{ width: size, height: size }} role="img" aria-label={`Progress ${fmtPctF(value)}`}>
      <svg width={size} height={size}>
        <circle className="ph-ring-track" cx={size / 2} cy={size / 2} r={r} strokeWidth={stroke} />
        <circle className="ph-ring-fill" cx={size / 2} cy={size / 2} r={r} strokeWidth={stroke}
          strokeDasharray={len} strokeDashoffset={len * (1 - v)} style={{ ['--ph-ring-len' as string]: len }} />
      </svg>
      <span style={{ fontSize: size * 0.24 }}>{label ?? fmtPctF(value)}</span>
    </span>
  );
}

const DOT_TITLE: Record<Dot, string> = { done: 'selesai', run: 'berjalan', todo: 'belum mulai', none: 'tanpa allocated' };
export function Dots({ project }: { project: PhProject }) {
  const s = stage(project);
  return (
    <span className="ph-dots" aria-label={`${s.dots.filter(d => d === 'done').length} dari ${s.dots.length} tipe selesai`}>
      {s.dots.map((d, i) => <i key={i} className={`ph-dot ${d}`} title={`${project.types[i]?.name}: ${DOT_TITLE[d]}`} />)}
    </span>
  );
}

// A thin bar; `marker` draws a tick (e.g. progress against hours used).
export function Bar({ value, tone, marker, label }: { value: number; tone?: 'over' | 'warn'; marker?: number; label?: string }) {
  const w = Math.max(0, Math.min(1, value || 0)) * 100;
  return (
    <div className="ph-bar" role="img" aria-label={label ?? fmtPctF(value)}>
      <i className={tone ?? ''} style={{ width: `${w}%` }} />
      {marker != null && <b style={{ left: `calc(${Math.max(0, Math.min(1, marker)) * 100}% - 1px)` }} />}
    </div>
  );
}

export function Avatars({ names = [], max = 4 }: { names?: string[]; max?: number }) {
  const list = names ?? [];
  const shown = list.slice(0, max);
  return (
    <span className="ph-avatars" aria-label={list.join(', ')}>
      {shown.map(n => <span key={n} className="ph-avatar" title={n}>{initials(n)}</span>)}
      {list.length > max && <span className="ph-avatar" title={list.slice(max).join(', ')}>+{list.length - max}</span>}
    </span>
  );
}

export function Drawer({ onClose, children, label }: { onClose: () => void; children: React.ReactNode; label: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [onClose]);
  return (
    <>
      <div className="ph-scrim" onClick={onClose} />
      <aside className="ph-drawer" role="dialog" aria-modal="true" aria-label={label}>
        <button className="ph-iconbtn" style={{ position: 'absolute', top: 16, right: 16 }} onClick={onClose} aria-label="Tutup"><X size={16} /></button>
        {children}
      </aside>
    </>
  );
}

export function useToast(): [React.ReactNode, (msg: string) => void] {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(null), 3500); return () => clearTimeout(t); }, [msg]);
  return [msg ? <div className="ph-toast" role="status">{msg}</div> : null, setMsg];
}
