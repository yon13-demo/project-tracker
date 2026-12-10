'use client';

// /proyek/mpp — MS Project ↔ Weave (Automation & Process): read the PM's XML, map the 8 work types, take the plan into Weave
// or write Weave's plan back into his file. Viewers can compare and download; planners can also change the plan.
import { Gate, Nav, useDivision, type PhAccess } from '@/components/proyek/Shell';
import MppSync from '@/components/proyek/MppSync';

export default function MppPage() {
  return <Gate need="view">{(access, name) => <MppBody access={access} name={name} />}</Gate>;
}

function MppBody({ access, name }: { access: PhAccess; name: string }) {
  const [division, setDivision, , divReady] = useDivision(access);
  return (
    <div className="ph-wrap">
      <Nav tab="mpp" name={name} access={access} division={division} onDivision={setDivision} />
      {divReady ? <MppSync key={division} canPlan={Boolean(access.can_plan)} division={division} /> : <div className="ph-skeleton" style={{ height: 320 }} />}
    </div>
  );
}
