'use client';

// /proyek/[kode]: one project's page (Automation & Process). Open for Project Hours viewers and Weave admins, as ph_project.
import { useParams } from 'next/navigation';
import { Gate, Nav, useDivision, type PhAccess } from '@/components/proyek/Shell';
import { ProjectPage } from '@/components/proyek/ProjectPage';

export default function ProyekKodePage() {
  const params = useParams<{ kode: string }>();
  const kode = decodeURIComponent(String(params?.kode ?? '')).trim();
  return <Gate need="project">{(access, name) => <KodeBody kode={kode} access={access} name={name} />}</Gate>;
}

function KodeBody({ kode, access, name }: { kode: string; access: PhAccess; name: string }) {
  const [division, setDivision] = useDivision(access);
  return (
    <div className="ph-wrap">
      <Nav tab="proyek" name={name} access={access} division={division} onDivision={setDivision} />
      <ProjectPage code={kode} canPlan={Boolean(access.can_plan)} division={division} />
    </div>
  );
}
