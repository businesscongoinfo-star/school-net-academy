import { AlertTriangle, Printer } from 'lucide-react';
import { formatAverage, formatDate, formatMoney } from '../lib/format';
import { ATTENDANCE_STATUS, PAYMENT_STATUS, STUDENT_STATUS, labelOf } from '../lib/labels';
import type { StudentHistoryResponse } from '../lib/types';
import { Button, Card, EmptyState, TableSkeleton } from './ui';
import { StaticText } from './static-text';

function formatHistoryMoney(value: number | null | undefined, currency?: string | null) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const code = String(currency ?? 'XAF').trim().toUpperCase();
  const isoCurrency = ['FCFA', 'CFA'].includes(code) ? 'XAF' : code;
  try {
    return new Intl.NumberFormat('fr-FR', { style: 'currency', currency: isoCurrency }).format(Number(value));
  } catch {
    return `${formatMoney(Number(value))}${code && code !== 'FCFA' ? ` · ${code}` : ''}`;
  }
}

export function StudentHistoryReport({ data, isLoading, isError, onRetry }: {
  data?: StudentHistoryResponse; isLoading: boolean; isError: boolean; onRetry: () => void;
}) {
  if (isLoading) return <Card className="card-pad"><TableSkeleton rows={7} cols={4} /></Card>;
  if (isError || !data) return <Card className="card-pad"><EmptyState icon={AlertTriangle}
    title={<StaticText source={"Dossier indisponible"} />}
    description={<StaticText source={"Impossible de charger l’historique complet. Réessayez."} />}
    action={<Button onClick={onRetry}>{<StaticText source={"Réessayer"} />}</Button>} /></Card>;

  const { student, schooling, grades, attendance, payments, documents, permissions } = data;
  const printReport = () => {
    document.body.classList.add('printing-student-record');
    let fallback: number | undefined;
    const cleanup = () => {
      document.body.classList.remove('printing-student-record');
      window.removeEventListener('afterprint', cleanup);
      if (fallback !== undefined) window.clearTimeout(fallback);
    };
    window.addEventListener('afterprint', cleanup);
    // Certains navigateurs mobiles omettent `afterprint` après le dialogue natif.
    fallback = window.setTimeout(cleanup, 120_000);
    window.print();
  };

  return <div className="student-history-print stack gap-12">
    <div className="row gap-8 wrap no-print" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
      <span className="small muted">{<StaticText source={"Le rapport regroupe les données du dossier; les originaux restent séparés."} />}</span>
      <Button icon={Printer} variant="primary" onClick={printReport}>{<StaticText source={"Imprimer / PDF"} />}</Button>
    </div>
    <header className="student-history-title">
      <div><h2>{<StaticText source={"Rapport complet du dossier"} />}</h2>
        <p>{schooling.schoolName ?? 'School Net Academy'} · {student.firstName} {student.lastName} · {student.matricule}</p>
      </div>
      <span>{<StaticText source={"Édité le "} />}{formatDate(new Date().toISOString(), true)}</span>
    </header>

    <section className="student-history-block">
      <h3>{<StaticText source={"Identité"} />}</h3>
      <div className="student-history-grid">
        <div><span>{<StaticText source={"Nom complet"} />}</span><strong>{student.firstName} {student.lastName}</strong></div>
        <div><span>{<StaticText source={"Matricule"} />}</span><strong>{student.matricule}</strong></div>
        <div><span>{<StaticText source={"Profil"} />}</span><strong>{student.studentType === 'etudiant' ? 'Étudiant universitaire' : 'Élève'}</strong></div>
        <div><span>{<StaticText source={"Sexe"} />}</span><strong>{student.gender === 'F' ? 'Féminin' : 'Masculin'}</strong></div>
        <div><span>{<StaticText source={"Date de naissance"} />}</span><strong>{formatDate(student.birthDate, true)}</strong></div>
        <div><span>{<StaticText source={"Tuteur / parent"} />}</span><strong>{student.guardianName ?? '—'}</strong></div>
        <div><span>{<StaticText source={"Téléphone du tuteur"} />}</span><strong>{student.guardianPhone ?? '—'}</strong></div>
        <div><span>{<StaticText source={"E-mail du tuteur"} />}</span><strong>{student.guardianEmail ?? '—'}</strong></div>
        {student.studentEmail && <div><span>{<StaticText source={"E-mail étudiant"} />}</span><strong>{student.studentEmail}</strong></div>}
        <div><span>{<StaticText source={"Adresse"} />}</span><strong>{student.address ?? '—'}</strong></div>
      </div>
      {student.restrictedScopes?.length ? <p className="tiny muted">{<StaticText source={"Certaines données personnelles sont masquées selon votre rôle."} />}</p> : null}
    </section>

    <section className="student-history-block">
      <h3>{<StaticText source={"Scolarité"} />}</h3>
      <div className="student-history-grid">
        <div><span>{<StaticText source={"Établissement"} />}</span><strong>{schooling.schoolName ?? '—'}</strong></div>
        <div><span>{student.studentType === 'etudiant' ? 'Filière' : 'Classe'}</span><strong>{schooling.programName ?? schooling.className ?? 'Non affecté'}</strong></div>
        <div><span>{student.studentType === 'etudiant' ? 'Niveau universitaire' : 'Niveau'}</span><strong>{schooling.level ?? '—'}</strong></div>
        {schooling.facultyName && <div><span>{<StaticText source={"Faculté"} />}</span><strong>{schooling.facultyName}</strong></div>}
        {schooling.degree && <div><span>{<StaticText source={"Diplôme préparé"} />}</span><strong>{schooling.degree}</strong></div>}
        <div><span>{<StaticText source={"Statut du dossier"} />}</span><strong>{<StaticText source={labelOf(STUDENT_STATUS, schooling.status)} />}</strong></div>
        <div><span>{<StaticText source={"Inscrit le"} />}</span><strong>{formatDate(schooling.enrolledAt, true)}</strong></div>
        {permissions.canViewFinance && <div><span>{<StaticText source={"Frais annuels estimés"} />}</span><strong>{formatHistoryMoney(schooling.annualFee, schooling.currency)}</strong></div>}
      </div>
    </section>

    <section className="student-history-block">
      <h3>{<StaticText source={"Notes"} />} <small>({grades.length})</small></h3>
      {grades.length ? <div className="table-wrap"><table className="table student-history-table"><thead><tr>
        <th>{<StaticText source={"Période"} />}</th><th>{<StaticText source={"Matière"} />}</th><th>{<StaticText source={"Évaluation"} />}</th>
        <th>{<StaticText source={"Note"} />}</th><th>{<StaticText source={"Coef."} />}</th><th>{<StaticText source={"Date"} />}</th>
      </tr></thead><tbody>{grades.map((grade) => <tr key={grade.id}>
        <td>{grade.term}</td><td>{grade.subject}</td><td>{grade.kind || '—'}</td>
        <td>{formatAverage(grade.score)} / {formatAverage(grade.maxScore)}</td><td>{grade.coefficient}</td><td>{formatDate(grade.evaluatedAt)}</td>
      </tr>)}</tbody></table></div> : <p className="small muted">{<StaticText source={"Aucune note enregistrée."} />}</p>}
    </section>

    <section className="student-history-block">
      <h3>{<StaticText source={"Présences"} />} <small>({attendance.length})</small></h3>
      {attendance.length ? <div className="table-wrap"><table className="table student-history-table"><thead><tr>
        <th>{<StaticText source={"Date"} />}</th><th>{<StaticText source={"Séance"} />}</th><th>{<StaticText source={"Statut"} />}</th><th>{<StaticText source={"Classe / filière"} />}</th><th>{<StaticText source={"Note"} />}</th>
      </tr></thead><tbody>{attendance.map((record) => <tr key={record.id}>
        <td>{formatDate(record.date)}</td><td>{record.session || 'Journée'}</td><td>{<StaticText source={labelOf(ATTENDANCE_STATUS, record.status)} />}</td>
        <td>{record.className ?? record.programName ?? '—'}</td><td>{record.note ?? '—'}</td>
      </tr>)}</tbody></table></div> : <p className="small muted">{<StaticText source={"Aucun pointage enregistré."} />}</p>}
    </section>

    <section className="student-history-block">
      <h3>{<StaticText source={"Paiements"} />} {permissions.canViewFinance && <small>({payments.length})</small>}</h3>
      {permissions.canViewFinance && <div className="student-history-grid student-history-payment-summary">
        <div><span>{<StaticText source={"Total réglé"} />}</span><strong>{formatHistoryMoney(student.paidTotal, schooling.currency)}</strong></div>
        <div><span>{<StaticText source={"Solde à régler"} />}</span><strong>{formatHistoryMoney(student.outstanding, schooling.currency)}</strong></div>
      </div>}
      {permissions.canViewFinance ? (payments.length ? <div className="table-wrap"><table className="table student-history-table"><thead><tr>
        <th>{<StaticText source={"Référence"} />}</th><th>{<StaticText source={"Objet / période"} />}</th><th>{<StaticText source={"Méthode"} />}</th><th>{<StaticText source={"Statut"} />}</th><th>{<StaticText source={"Date"} />}</th><th>{<StaticText source={"Montant"} />}</th>
      </tr></thead><tbody>{payments.map((payment) => {
        const paymentStatusLabel = PAYMENT_STATUS[payment.status]?.label;
        return <tr key={payment.id}>
          <td>{payment.reference}</td><td>{payment.type}{payment.term ? ` · ${payment.term}` : ''}</td><td>{payment.method}</td>
          <td>{paymentStatusLabel ? <StaticText source={paymentStatusLabel} /> : payment.status}</td><td>{formatDate(payment.paidAt ?? payment.dueDate ?? payment.createdAt)}</td><td>{formatHistoryMoney(payment.amount, payment.currency ?? schooling.currency)}</td>
        </tr>;
      })}</tbody></table></div> : <p className="small muted">{<StaticText source={"Aucun paiement enregistré."} />}</p>)
        : <p className="small muted">{<StaticText source={"Les données financières sont réservées aux profils autorisés."} />}</p>}
    </section>

    <section className="student-history-block">
      <h3>{<StaticText source={"Documents associés"} />} {permissions.canViewDocuments && <small>({documents.length})</small>}</h3>
      {!permissions.canViewDocuments ? <p className="small muted">{<StaticText source={"L’inventaire et les originaux sont réservés à la direction, au personnel habilité et à la famille autorisée."} />}</p>
        : documents.length ? <div className="table-wrap"><table className="table student-history-table"><thead><tr>
          <th>{<StaticText source={"Document"} />}</th><th>{<StaticText source={"Catégorie / origine"} />}</th><th>{<StaticText source={"Fichier"} />}</th><th>{<StaticText source={"Format / taille"} />}</th><th>{<StaticText source={"Ajouté le"} />}</th><th className="no-print">{<StaticText source={"Original"} />}</th>
        </tr></thead><tbody>{documents.map((document) => <tr key={`${document.source}-${document.id}`}>
          <td>{document.title}</td><td>{document.kind} · {document.source === 'admission' ? 'Admission' : 'Portail étudiant'}</td>
          <td>{document.fileName}</td><td>{document.mime} · {Math.max(1, Math.ceil(document.size / 1024))} Ko</td><td>{formatDate(document.createdAt)}</td>
          <td className="no-print"><a href={document.url} target="_blank" rel="noreferrer">{<StaticText source={"Consulter / imprimer séparément"} />}</a></td>
        </tr>)}</tbody></table></div>
          : <p className="small muted">{<StaticText source={"Aucun document associé à cette fiche."} />}</p>}
      {permissions.canViewDocuments && <p className="tiny muted">{<StaticText source={"Les fichiers originaux s’ouvrent séparément et ne sont pas intégrés à ce rapport."} />}</p>}
    </section>
    <footer className="student-history-footer">{<StaticText source={"Rapport de synthèse imprimé depuis School Net Academy. Les originaux restent des fichiers indépendants."} />}</footer>
  </div>;
}

