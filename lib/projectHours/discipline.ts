// Multi-discipline metadata for Project Hours (/proyek, Rencana, MS Project sync, and TV).
// Automation ('electrical_automation') stays the default; Process ('process') runs 100% Weave-native + MS Project XML.

export type PhDiscipline = 'electrical_automation' | 'process';

export type DisciplineMeta = {
  key: PhDiscipline;
  slug: 'automation' | 'process';
  label: string;
  shortLabel: string;
  types: readonly string[];
  shortTypes: readonly string[];
  usesExcel: boolean;
};

export const PH_DISCIPLINES: Record<PhDiscipline, DisciplineMeta> = {
  electrical_automation: {
    key: 'electrical_automation',
    slug: 'automation',
    label: 'Electrical & Automation',
    shortLabel: 'Automation',
    types: [
      'Panel Arrangement & Wiring Diagram',
      'IO List & Load List',
      'Item List & Automation Configuration',
      'Function Analysis',
      'PLC Programming',
      'HMI Programming',
      'FAT',
      'Test and Commissioning',
    ],
    shortTypes: ['Panel', 'IO List', 'Item List', 'FA', 'PLC', 'HMI', 'FAT', 'T&C'],
    usesExcel: true,
  },
  process: {
    key: 'process',
    slug: 'process',
    label: 'Process',
    shortLabel: 'Process',
    types: [
      'P&ID',
      'Process Description',
      'Item List',
      'Calculation',
      'Item Specification',
      'P&ID Approval',
      'Procurement Technical Support',
      'Commissioning & Validation',
    ],
    shortTypes: ['P&ID', 'Proc. Desc', 'Item List', 'Calc', 'Item Spec', 'P&ID Appr', 'Proc. Sup', 'Comm & Val'],
    usesExcel: false,
  },
};

export const PH_DISCIPLINE_LIST: PhDiscipline[] = ['electrical_automation', 'process'];

export function normDiscipline(v: string | null | undefined): PhDiscipline {
  const s = (v ?? '').trim().toLowerCase();
  return s === 'process' ? 'process' : 'electrical_automation';
}

export function disciplineSlug(d: PhDiscipline): 'automation' | 'process' {
  return PH_DISCIPLINES[d].slug;
}

const STORAGE_KEY = 'ph-discipline';

export function readStoredDiscipline(): PhDiscipline {
  if (typeof window === 'undefined') return 'electrical_automation';
  try {
    const q = new URLSearchParams(window.location.search).get('div');
    if (q) return normDiscipline(q);
    return normDiscipline(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return 'electrical_automation';
  }
}

export function writeStoredDiscipline(d: PhDiscipline): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, d);
  } catch {
    // ignore storage quota / private mode errors
  }
}

export function withDivisionParam(href: string, d: PhDiscipline): string {
  const [withoutHash, hash = ''] = href.split('#');
  const qIdx = withoutHash.indexOf('?');
  const path = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
  const params = new URLSearchParams(qIdx >= 0 ? withoutHash.slice(qIdx + 1) : '');
  if (d === 'process') params.set('div', 'process');
  else params.delete('div');
  const qs = params.toString();
  return `${path}${qs ? `?${qs}` : ''}${hash ? `#${hash}` : ''}`;
}
