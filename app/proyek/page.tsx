'use client';

// Project Hours Explorer (PROJECT_HOURS_DASHBOARD.md §7) for management: Ringkasan · Timeline · Proyek · Tim · Laporan.
// One call to ph_explorer() per "as of" date; the other filters work in the browser and live in the URL.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, Upload } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { Gate, Nav, TABS, useDivision, type PhAccess, type TabId } from '@/components/proyek/Shell';
import { PH_DISCIPLINES, withDivisionParam, type PhDiscipline } from '@/lib/projectHours/discipline';
import { allLogPics, filterData, filtersFromParams, filtersToParams, fmtDate, NO_FILTERS, PERIODS, periodOf, periodRange, type Filters, type PeriodPreset, type PhData } from '@/lib/projectHours/explorer';
import { Choices, Menu, summary } from '@/components/proyek/Menu';
import { readScope, writeScope } from '@/lib/projectHours/scope';
import { RingkasanTab } from '@/components/proyek/Ringkasan';
import { LogJamTab } from '@/components/proyek/LogJam';
import { ProjectDrawer, ProyekTab } from '@/components/proyek/Proyek';
import { TimTab } from '@/components/proyek/Tim';
import { TimelineTab } from '@/components/proyek/Timeline';
import { LaporanTab } from '@/components/proyek/Laporan';

export default function ProyekPage() {
  return <Gate need="view">{(access, name) => <Explorer access={access} name={name} />}</Gate>;
}

function Explorer({ access, name }: { access: PhAccess; name: string }) {
  const [division, setDivision, , divReady] = useDivision(access);
  const [tab, setTab] = useState<TabId>('ringkasan');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [ready, setReady] = useState(false);
  const [data, setData] = useState<PhData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  // URL → state once division has settled (avoids wiping ?div=process or bleeding Automation scope into Process).
  useEffect(() => {
    if (!divReady || ready) return;
    const p = new URLSearchParams(window.location.search);
    const t = p.get('tab');
    if (TABS.some(x => x.id === t)) setTab(t as TabId);
    const fromUrl = filtersFromParams(p);
    const kept = readScope(division);
    const empty = !fromUrl.project.length && !fromUrl.type.length && !fromUrl.pic.length && !fromUrl.from && !fromUrl.to;
    setFilters(empty && kept ? { ...fromUrl, project: kept.project, type: kept.type, pic: kept.pic, from: kept.from, to: kept.to } : fromUrl);
    setReady(true);
  }, [divReady, division, ready]);
  useEffect(() => {
    if (!ready || !divReady) return;
    const p = filtersToParams(filters);
    if (tab !== 'ringkasan') p.set('tab', tab);
    if (division === 'process') p.set('div', 'process');
    const qs = p.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
    writeScope({ project: filters.project, type: filters.type, pic: filters.pic, from: filters.from, to: filters.to }, division);
  }, [tab, filters, division, ready, divReady]);

  const load = useCallback(async (asOf: string, div: PhDiscipline) => {
    setError(null);
    const payload: Record<string, string> = {};
    if (asOf) payload.as_of = asOf;
    if (div !== 'electrical_automation') payload.discipline = div;
    const { data: d, error: e } = await supabase.rpc('ph_explorer', { p: payload });
    if (e) return setError(e.message);
    setData(d as PhData);
  }, []);
  useEffect(() => {
    if (!ready || !divReady) return;
    setOpen(null);
    setData(null);
    load(filters.asOf, division);
  }, [ready, divReady, filters.asOf, division, load]);

  const onDivision = (next: PhDiscipline) => {
    if (next === division) return;
    const kept = readScope(next);
    setFilters(f => kept
      ? { ...NO_FILTERS, q: f.q, project: kept.project, type: kept.type, pic: kept.pic, from: kept.from, to: kept.to }
      : { ...NO_FILTERS, q: f.q });
    setDivision(next);
  };

  const view = useMemo(() => (data ? filterData(data, filters) : null), [data, filters]);
  const set = (patch: Partial<Filters>) => setFilters(f => ({ ...f, ...patch }));
  const project = open != null ? data?.projects.find(p => p.slot === open) : undefined;

  return (
    <div className="ph-wrap">
      <Nav tab={tab} onTab={t => { setTab(t); window.scrollTo({ top: 0 }); }} name={name} access={access} division={division} onDivision={onDivision}>
        <label className="ph-search"><Search size={15} aria-hidden="true" /><input placeholder="Cari proyek" value={filters.q} onChange={e => set({ q: e.target.value })} aria-label="Cari proyek" /></label>
      </Nav>

      {error && <div className="ph-note error" role="alert" style={{ marginBottom: 16 }}>{error}</div>}
      {!data && !error && <div className="ph-grid ph-g4">{[0, 1, 2, 3].map(i => <div key={i} className="ph-skeleton" />)}</div>}
      {data && (!data.upload || (division === 'process' && !data.projects.length)) && (
        <div className="ph-center"><div className="ph-card">
          <h1 className="ph-title" style={{ fontSize: 28 }}>Belum ada data {PH_DISCIPLINES[division].shortLabel}</h1>
          {division === 'process' ? (
            <>
              <p className="ph-muted">Divisi Process berjalan langsung di Weave tanpa file Excel. Buat plan di Rencana atau impor jadwal dari MS Project XML.</p>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                <a className="ph-btn ph-btn-primary" href={withDivisionParam('/proyek/rencana', division)}>Buka Rencana Process</a>
                <a className="ph-btn" href={withDivisionParam('/proyek/mpp', division)}>Impor MS Project</a>
              </div>
            </>
          ) : (
            <>
              <p className="ph-muted">Data muncul di sini dan di TV setelah workbook Project Hour Tracker di-upload.</p>
              {access.can_upload && <a className="ph-btn ph-btn-primary" style={{ justifyContent: 'center' }} href="/proyek/upload"><Upload size={15} />Upload workbook</a>}
            </>
          )}
        </div></div>
      )}

      {data?.upload && (division !== 'process' || data.projects.length > 0) && view && (
        <>
          <FilterBar data={data} filters={filters} set={set} tab={tab} />
          {tab === 'ringkasan' && <RingkasanTab data={view} onOpen={setOpen} onShowLog={() => { setTab('log'); window.scrollTo({ top: 0 }); }} />}
          {tab === 'log' && <LogJamTab data={view} onOpenProject={setOpen} onFilterPic={pic => set({ pic: filters.pic.includes(pic) ? [] : [pic] })} />}
          {tab === 'proyek' && <ProyekTab data={view} all={data} canUpload={access.can_upload && division === 'electrical_automation'} health={filters.health} setHealth={h => set({ health: h })} onOpen={setOpen} />}
          {tab === 'tim' && <TimTab data={view} />}
          {tab === 'timeline' && <TimelineTab data={view} from={filters.from} to={filters.to} />}
          {tab === 'laporan' && <LaporanTab data={view} />}
        </>
      )}
      {project && data && <ProjectDrawer p={project} data={data} onClose={() => setOpen(null)} />}
    </div>
  );
}

// One selection bar for every tab (owner 8 Dec: "the selection seems messy"): Periode (presets, own dates, "data per"),
// Proyek, Tipe, PIC and Health as compact menus that take several values; what is chosen shows on the button. The same
// choice is kept for Rencana (scope.ts).
function FilterBar({ data, filters, set, tab }: { data: PhData; filters: Filters; set: (p: Partial<Filters>) => void; tab: TabId }) {
  const active = filters.project.length || filters.type.length || filters.pic.length || filters.health.length || filters.from || filters.to || filters.asOf;
  const preset = periodOf(filters.from, filters.to, data.today);
  const periodText = preset ? PERIODS.find(x => x.id === preset)!.label : filters.from || filters.to ? `${filters.from ? fmtDate(filters.from) : '…'} – ${filters.to ? fmtDate(filters.to) : '…'}` : 'Semua';
  return (
    <div className="ph-scope" role="group" aria-label="Pilihan">
      <Menu label="Periode" value={periodText + (filters.asOf ? ` · per ${fmtDate(filters.asOf)}` : '')} active={Boolean(filters.from || filters.to || filters.asOf)} wide>
        <h4>Periode</h4>
        <Choices multi={false} items={PERIODS.map(x => ({ value: x.id, label: x.label }))} chosen={preset ? [preset] : []}
          onChange={v => set(v[0] ? periodRange(v[0] as PeriodPreset, data.today) : { from: '', to: '' })} />
        <h4>Tanggal sendiri</h4>
        <div className="row">
          <label className="f">Dari<input type="date" value={filters.from} onChange={e => set({ from: e.target.value })} /></label>
          <label className="f">Sampai<input type="date" value={filters.to} onChange={e => set({ to: e.target.value })} /></label>
        </div>
        <h4>Data per tanggal</h4>
        <div className="row">
          <label className="f">Angka dihitung per<input type="date" value={filters.asOf || data.ref_date}
            onChange={e => set({ asOf: e.target.value === data.ref_date && !filters.asOf ? '' : e.target.value })} /></label>
        </div>
      </Menu>
      <Menu label="Proyek" value={summary(filters.project.map(sl => data.projects.find(x => x.slot === sl)?.name ?? String(sl)))} active={filters.project.length > 0}>
        <Choices search items={data.projects.map(x => ({ value: x.slot, label: x.name, hint: x.code ?? undefined }))} chosen={filters.project} onChange={v => set({ project: v })} />
      </Menu>
      <Menu label="Tipe" value={summary(filters.type.map(sl => data.work_types.find(x => x.slot === sl)?.name ?? String(sl)))} active={filters.type.length > 0}>
        <Choices items={data.work_types.map(x => ({ value: x.slot, label: `${x.slot}. ${x.name}` }))} chosen={filters.type} onChange={v => set({ type: v })} />
      </Menu>
      <Menu label="PIC" value={summary(filters.pic)} active={filters.pic.length > 0}>
        <Choices search items={allLogPics(data).map(x => ({ value: x.name, label: x.name }))} chosen={filters.pic} onChange={v => set({ pic: v })} />
      </Menu>
      {tab !== 'proyek' && <Menu label="Health" value={summary(filters.health)} active={filters.health.length > 0}>
        <Choices items={['KRITIS', 'WASPADA', 'ON TRACK', 'Belum mulai'].map(h => ({ value: h, label: h }))} chosen={filters.health} onChange={v => set({ health: v })} />
      </Menu>}
      {active ? <button className="ph-chip" onClick={() => set({ ...NO_FILTERS, q: filters.q })}>Reset</button> : null}
    </div>
  );
}
