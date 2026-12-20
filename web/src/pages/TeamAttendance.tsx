import { CalendarDays, UserCheck } from 'lucide-react';
import { PageHeader } from '../components/ui';
import { TeacherAttendancePanel } from '../components/teacher-attendance-panel';

export function TeamAttendance() {
  return (
    <>
      <PageHeader
        title={<span className="team-attendance-title"><UserCheck size={19} /> Présences du personnel</span>}
        subtitle="Cartes enseignants, pointages d’arrivée et de départ, congés et calendrier scolaire."
        actions={<span className="team-attendance-header-badge"><CalendarDays size={14} /> Gestion de l’équipe</span>}
      />
      <TeacherAttendancePanel />
    </>
  );
}
