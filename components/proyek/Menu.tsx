'use client';

// A small menu for the selection bars of /proyek and Rencana (owner 8 Dec: "the selection seems messy"): one button that
// says what is chosen ("Proyek: IFF +1"), a panel with the choices. Closes on Escape, on a click outside, and keeps the
// focus on its button. Used for multi-select lists, single choices and groups of switches.
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

// a single choice closes the menu it is in
const CloseMenu = createContext<() => void>(() => {});

export function Menu({ label, value, active, children, align = 'left', wide }: {
  label: string; value?: string; active?: boolean; children: React.ReactNode; align?: 'left' | 'right'; wide?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null), btn = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus(); } };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="ph-menu" ref={box}>
      <button ref={btn} type="button" className={`ph-menu-btn${active ? ' on' : ''}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen(o => !o)}>
        <span className="l">{label}</span>{value && <span className="v">{value}</span>}<ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && <CloseMenu.Provider value={() => { setOpen(false); btn.current?.focus(); }}>
        <div id={id} className={`ph-menu-panel ${align}${wide ? ' wide' : ''}`} role="group" aria-label={label}>{children}</div>
      </CloseMenu.Provider>}
    </div>
  );
}

// A list of choices: several (checkboxes) or one (radio-like).
export function Choices<T extends string | number>({ items, chosen, onChange, multi = true, search, clear = true }: {
  items: { value: T; label: string; hint?: string }[]; chosen: T[]; onChange: (v: T[]) => void; multi?: boolean; search?: boolean;
  clear?: boolean;   // "Semua" to choose nothing (not for a choice that always has a value: zoom, grouping)
}) {
  const [q, setQ] = useState('');
  const close = useContext(CloseMenu);
  const shown = q ? items.filter(i => i.label.toLowerCase().includes(q.toLowerCase())) : items;
  return (
    <div className="ph-choices">
      {search && items.length > 7 && <input className="ph-choices-q" value={q} onChange={e => setQ(e.target.value)} placeholder="Cari…" aria-label="Cari pilihan" autoFocus />}
      <ul role="listbox" aria-multiselectable={multi}>
        {shown.map(i => {
          const on = chosen.includes(i.value);
          return (
            <li key={String(i.value)} role="option" aria-selected={on}>
              <button type="button" onClick={() => {
                if (multi) { onChange(on ? chosen.filter(x => x !== i.value) : [...chosen, i.value]); return; }
                onChange(on && clear ? [] : [i.value]); close();
              }}>
                <span className={`box${multi ? '' : ' round'}${on ? ' on' : ''}`} aria-hidden="true">{on && <Check size={12} />}</span>
                <span className="t">{i.label}</span>{i.hint && <span className="h">{i.hint}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {clear && chosen.length > 0 && <button type="button" className="ph-choices-clear" onClick={() => { onChange([]); if (!multi) close(); }}>Semua</button>}
    </div>
  );
}

// "IFF", "IFF +2", or "Semua"
export const summary = (labels: string[]) => (labels.length ? `${labels[0]}${labels.length > 1 ? ` +${labels.length - 1}` : ''}` : 'Semua');

// A switch inside a menu (layers, tools).
export function Switch({ on, onChange, label, hint, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <button type="button" className="ph-switch" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)} title={hint}>
      <span className={`track${on ? ' on' : ''}`} aria-hidden="true"><span className="knob" /></span>
      <span className="t">{label}{hint && <small>{hint}</small>}</span>
    </button>
  );
}
