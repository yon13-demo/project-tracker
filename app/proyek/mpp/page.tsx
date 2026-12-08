'use client';

// /proyek/mpp — MS Project ↔ Weave (owner 8 Dec 2026): read the PM's XML, map the 8 work types, take the plan into Weave
// or write Weave's plan back into his file. Viewers can compare and download; planners can also change the plan.
import { Gate, Nav } from '@/components/proyek/Shell';
import MppSync from '@/components/proyek/MppSync';

export default function MppPage() {
  return (
    <Gate need="view">{(access, name) => (
      <div className="ph-wrap">
        <Nav tab="mpp" name={name} access={access} />
        <MppSync canPlan={Boolean(access.can_plan)} />
      </div>
    )}</Gate>
  );
}
