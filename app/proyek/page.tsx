'use client';

// Project Hours Explorer (PROJECT_HOURS_DASHBOARD.md §7) for management: Ringkasan · Timeline · Proyek · Tim · Laporan.
// One call to ph_explorer() per "as of" date; the other filters work in the browser and live in the URL.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, Upload } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { Gate, Nav, TABS, type PhAccess, type TabId } from '@/components/proyek/Shell';
import { filterData, filtersFromParams, filtersToParams, NO_FILTERS, PERIODS, periodOf, periodRange, type Filters, type PeriodPreset, type PhData } from '@/lib/projectHours/explorer';
import { RingkasanTab } from '@/components/proyek/Ringkasan';
import { ProjectDrawer, ProyekTab } from '@/components/proyek/Proyek';
import { TimTab } from '@/components/proyek/Tim';
import { TimelineTab } from '@/components/proyek/Timeline';
import { LaporanTab } from '@/components/proyek/Laporan';

export default function ProyekPage() {
  return <Gate need="view">{(access, name) => <Explorer access={access} name={name} />}</Gate>;
}

function Explorer({ access, name }: { access: PhAccess; name: string }) {
  const [tab, setTab] = useState<TabId>('ringkasan');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [ready, setReady] = useState(false);
  const [data, setData] = useState<PhData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  // URL → state once, then state → URL.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const t = p.get('tab');
    if (TABS.some(x => x.id === t)) setTab(t as TabId);
    setFilters(filtersFromParams(p));
    setReady(true);
  }, []);
  useEffect(() => {
    if (!ready) return;
    const p = filtersToParams(filters);
    if (tab !== 'ringkasan') p.set('tab', tab);
    const qs = p.toString();
    window.history.replaceState(null, '', qs ? `?${qs}` : window.location.pathname);
  }, [tab, filters, ready]);

  const load = useCallback(async (asOf: string) => {
    setError(null);
    const { data: d, error: e } = await supabase.rpc('ph_explorer', { p: asOf ? { as_of: asOf } : {} });
    if (e) return setError(e.message);
    setData(d as PhData);
  }, []);
  useEffect(() => { if (ready) load(filters.asOf); }, [ready, filters.asOf, load]);

  const view = useMemo(() => (data ? filterData(data, filters) : null), [data, filters]);
  const set = (patch: Partial<Filters>) => setFilters(f => ({ ...f, ...patch }));
  const project = open != null ? data?.projects.find(p => p.slot === open) : undefined;

  return (
    <div className="ph-wrap">
      <Nav tab={tab} onTab={t => { setTab(t); window.scrollTo({ top: 0 }); }} name={name} access={access}>
        <label className="ph-search"><Search size={15} aria-hidden="true" /><input placeholder="Cari proyek" value={filters.q} onChange={e => set({ q: e.target.value })} aria-label="Cari proyek" /></label>
      </Nav>

      {error && <div className="ph-note error" role="alert" style={{ marginBottom: 16 }}>{error}</div>}
      {!data && !error && <div className="ph-grid ph-g4">{[0, 1, 2, 3].map(i => <div key={i} className="ph-skeleton" />)}</div>}
      {data && !data.upload && (
        <div className="ph-center"><div className="ph-card">
          <h1 className="ph-title" style={{ fontSize: 28 }}>Belum ada data</h1>
          <p className="ph-muted">Data muncul di sini dan di TV setelah workbook Project Hour Tracker di-upload.</p>
          {access.can_upload && <a className="ph-btn ph-btn-primary" style={{ justifyContent: 'center' }} href="/proyek/upload"><Upload size={15} />Upload workbook</a>}
        </div></div>
      )}

      {data?.upload && view && (
        <>
          <FilterBar data={data} filters={filters} set={set} tab={tab} />
          {tab === 'ringkasan' && <RingkasanTab data={view} onOpen={setOpen} />}
          {tab === 'proyek' && <ProyekTab data={view} all={data} canUpload={access.can_upload} health={filters.health} setHealth={h => set({ health: h })} onOpen={setOpen} />}
          {tab === 'tim' && <TimTab data={view} />}
          {tab === 'timeline' && <TimelineTab data={view} from={filters.from} to={filters.to} />}
          {tab === 'laporan' && <LaporanTab data={view} />}
        </>
      )}
      {project && data && <ProjectDrawer p={project} data={data} onClose={() => setOpen(null)} />}
    </div>
  );
}

function FilterBar({ data, filters, set, tab }: { data: PhData; filters: Filters; set: (p: Partial<Filters>) => void; tab: TabId }) {
  const one = (v: string) => (v ? [v] : []);
  const pics = data.pics.map(p => p.name);
  const active = filters.q || filters.project.length || filters.type.length || filters.pic.length || filters.health.length || filters.from || filters.to || filters.asOf;
  return (
    <div className="ph-filters" role="group" aria-label="Filter">
      <span className="ph-field"><label htmlFor="f-asof">Per tanggal</label>
        <input id="f-asof" type="date" value={filters.asOf || data.ref_date} onChange={e => set({ asOf: e.target.value === data.ref_date && !filters.asOf ? '' : e.target.value })} /></span>
      <span className="ph-field"><label htmlFor="f-period">Periode</label>
        <select id="f-period" value={periodOf(filters.from, filters.to, data.today)} onChange={e => set(e.target.value ? periodRange(e.target.value as PeriodPreset, data.today) : { from: '', to: '' })}>
          <option value="">{filters.from || filters.to ? 'Tanggal sendiri' : 'Semua'}</option>{PERIODS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select></span>
      <span className="ph-field"><label htmlFor="f-from">Dari</label><input id="f-from" type="date" value={filters.from} onChange={e => set({ from: e.target.value })} /></span>
      <span className="ph-field"><label htmlFor="f-to">Sampai</label><input id="f-to" type="date" value={filters.to} onChange={e => set({ to: e.target.value })} /></span>
      <span className="ph-field"><label htmlFor="f-project">Proyek</label>
        <select id="f-project" value={filters.project[0] ?? ''} onChange={e => set({ project: one(e.target.value).map(Number) })}>
          <option value="">Semua</option>{data.projects.map(p => <option key={p.slot} value={p.slot}>{p.name}</option>)}
        </select></span>
      <span className="ph-field"><label htmlFor="f-type">Tipe</label>
        <select id="f-type" value={filters.type[0] ?? ''} onChange={e => set({ type: one(e.target.value).map(Number) })}>
          <option value="">Semua</option>{data.work_types.map(t => <option key={t.slot} value={t.slot}>{t.name}</option>)}
        </select></span>
      <span className="ph-field"><label htmlFor="f-pic">PIC</label>
        <select id="f-pic" value={filters.pic[0] ?? ''} onChange={e => set({ pic: one(e.target.value) })}>
          <option value="">Semua</option>{pics.map(p => <option key={p} value={p}>{p}</option>)}
        </select></span>
      {tab !== 'proyek' && <span className="ph-field"><label htmlFor="f-health">HEALTH</label>
        <select id="f-health" value={filters.health[0] ?? ''} onChange={e => set({ health: one(e.target.value) })}>
          <option value="">Semua</option>{['KRITIS', 'WASPADA', 'ON TRACK', 'Belum mulai'].map(h => <option key={h} value={h}>{h}</option>)}
        </select></span>}
      {active && <button className="ph-chip" onClick={() => set(NO_FILTERS)}>Reset filter</button>}
    </div>
  );
}
