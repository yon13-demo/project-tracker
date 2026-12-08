'use client';

// /proyek/[kode]: one project's page (REWORK-PLAN step H2). Open for Project Hours viewers and Weave admins, as ph_project.
import { useParams } from 'next/navigation';
import { Gate, Nav } from '@/components/proyek/Shell';
import { ProjectPage } from '@/components/proyek/ProjectPage';

export default function ProyekKodePage() {
  const params = useParams<{ kode: string }>();
  const kode = decodeURIComponent(String(params?.kode ?? '')).trim();
  return (
    <Gate need="project">{(access, name) => (
      <div className="ph-wrap">
        <Nav tab="proyek" name={name} access={access} />
        <ProjectPage code={kode} canPlan={Boolean(access.can_plan)} />
      </div>
    )}</Gate>
  );
}
