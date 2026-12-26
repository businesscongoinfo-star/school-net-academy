/**
 * Clôture automatique de fin d'année (passage ou redoublement).
 *
 * Ne s'applique qu'aux établissements dont la direction a choisi le mode
 * « automatique » (`promotion_settings.mode`). La clôture est refusée tant que
 * des résultats annuels manquent : dans ce cas la direction reçoit un avis
 * listant les élèves concernés, et rien n'est modifié. Une année déjà clôturée
 * n'est jamais recalculée (les décisions sont définitives).
 *
 * L'année clôturée est l'année scolaire précédente : une année commencée le
 * 1er septembre se clôture à partir du 1er septembre suivant, comme le reste
 * du module de passage.
 */
import { all, get } from './db.js';
import { HttpError } from './helpers.js';
import { recordAudit } from './audit.js';
import { currentAcademicYear, academicYearRange } from './promotions.js';
import { notifyStaff, staffOf } from './notify.js';
import { closePromotionYear } from './routes/grades.js';

/** Année scolaire à clôturer à la date donnée (l'année précédant l'année en cours). */
export function yearToCloseOn(date = new Date()) {
  const current = currentAcademicYear(date);
  const start = Number(current.slice(0, 4)) - 1;
  return `${start}-${start + 1}`;
}

/** Établissements en mode automatique, avec la clé de l'année à clôturer. */
export function schoolsWithAutomaticPromotion() {
  return all(`SELECT school_id AS schoolId FROM promotion_settings WHERE mode = 'automatic' ORDER BY school_id`);
}

/**
 * Exécute la clôture pour chaque établissement concerné.
 * Retourne un compte rendu par établissement : clôturé, en attente ou ignoré.
 */
export async function runYearEndPromotionJob({ date = new Date() } = {}) {
  const academicYear = yearToCloseOn(date);
  const range = academicYearRange(academicYear, date);
  const report = [];
  for (const { schoolId } of schoolsWithAutomaticPromotion()) {
    if (get('SELECT id FROM promotion_closures WHERE school_id = ? AND academic_year = ?', schoolId, academicYear)) {
      report.push({ schoolId, academicYear, status: 'deja_cloturee' });
      continue;
    }
    // L'acteur enregistré est la direction de l'établissement : la décision est
    // attribuée à un compte réel, la mention « automatique » est dans le motif.
    const [admin] = staffOf(schoolId, ['admin']);
    if (!admin) {
      report.push({ schoolId, academicYear, status: 'sans_direction' });
      continue;
    }
    try {
      const closure = closePromotionYear({ schoolId, range, submitted: [], actorId: admin.id });
      recordAudit({
        schoolId, tenantId: schoolId, action: 'passage.annee_cloturee_auto',
        entity: 'promotion_closure', entityId: `${schoolId}:${academicYear}`,
        after: { academicYear, studentCount: closure.studentCount, automatic: true },
      });
      await notifyStaff({
        schoolId, roles: ['admin'], kind: 'scolarite', email: true,
        title: `Fin d’année ${academicYear} clôturée automatiquement`,
        body: `${closure.studentCount} élève(s) ont été traités selon la moyenne annuelle et le seuil de réussite de l’établissement.`,
        link: '/app/resultats',
      });
      report.push({ schoolId, academicYear, status: 'cloturee', studentCount: closure.studentCount });
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      // Résultats incomplets ou progression non définie : rien n'est écrit,
      // la direction est prévenue et le passage restera à faire.
      await notifyStaff({
        schoolId, roles: ['admin'], kind: 'scolarite', email: true,
        title: `Fin d’année ${academicYear} : clôture automatique bloquée`,
        body: `${error.message} Complétez les résultats ou la progression ; la clôture se fera automatiquement ensuite.`,
        link: '/app/resultats',
      });
      report.push({ schoolId, academicYear, status: 'bloquee', reason: error.message });
    }
  }
  return { academicYear, schools: report };
}
