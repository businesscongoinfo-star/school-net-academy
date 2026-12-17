import { useAuth } from '../lib/auth';
import { AdminDashboard } from './dashboard/admin-dashboard';
import { TeacherDashboard } from './dashboard/teacher-dashboard';
import { ParentDashboard } from './dashboard/parent-dashboard';
import { StaffDashboard } from './dashboard/staff-dashboard';
import { AcademicDashboard } from './dashboard/academic-dashboard';
import { institutionDashboardMode } from '../lib/institution-types';

/**
 * Tableau de bord — aiguillage par rôle.
 *
 * Chaque profil possède son propre écran, alimenté par le serveur avec les
 * seules données de son métier : la direction pilote l'établissement,
 * l'enseignant ses classes, le personnel ses domaines, le parent ses enfants.
 * Aucune vue n'emprunte les données d'une autre.
 */
export function Dashboard() {
  const { user } = useAuth();
  const mode = institutionDashboardMode(user?.tenant?.institutionType, user?.tenant?.kind);
  switch (user?.role) {
    case 'teacher': return <TeacherDashboard />;
    case 'parent': return <ParentDashboard />;
    case 'staff': return <StaffDashboard />;
    default:
      if (mode === 'university' || mode === 'institute' || mode === 'training') {
        return <AcademicDashboard mode={mode} />;
      }
      return <AdminDashboard />;
  }
}

export default Dashboard;
