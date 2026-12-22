import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Info, Mail, ShieldCheck } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { ApiError, get, post } from '../lib/api';
import { Logo } from '../components/logo';
import { Button, Field, Input, Select } from '../components/ui';
import { useLanguage, translate } from '../lib/language';
import { StaticText } from '../components/static-text';


type PublicSchool = { id: string; name: string; city: string | null; country: string };
type PublicSchoolsResponse = { items: PublicSchool[] };
type JoinRole = 'parent' | 'teacher' | 'staff';
type JoinResult = {
  emailCodeRequired?: boolean;
  pendingApproval?: boolean;
  schoolName?: string;
  message?: string;
};

export function JoinSchool() {
  const language = useLanguage();
  const t = (text: string) => translate(language, text);
  const navigate = useNavigate();
  const [role, setRole] = useState<JoinRole>('parent');
  const [schoolId, setSchoolId] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirmation, setPasswordConfirmation] = useState('');
  const [studentName, setStudentName] = useState('');
  const [studentCode, setStudentCode] = useState('');
  const [subject, setSubject] = useState('');
  const [requestedTitle, setRequestedTitle] = useState('');
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState<JoinResult | null>(null);

  const schoolsQuery = useQuery({
    queryKey: ['public', 'schools', 'join'],
    queryFn: () => get<PublicSchoolsResponse>('/public/schools'),
    staleTime: 60_000,
  });
  const schools = schoolsQuery.data?.items ?? [];

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!schoolId) {
      setError(t('Choisissez l’établissement que vous souhaitez rejoindre.'));
      return;
    }
    if (password !== passwordConfirmation) {
      setError(t('Les deux mots de passe ne correspondent pas.'));
      return;
    }
    if (!consent) {
      setError(t('Veuillez accepter la transmission de votre demande à l’établissement.'));
      return;
    }

    setPending(true);
    try {
      const result = await post<JoinResult>('/public/join', {
        schoolId,
        role,
        name: name.trim(),
        email: email.trim().toLowerCase(),
        phone: phone.trim() || null,
        password,
        ...(role === 'parent' ? {
          studentName: studentName.trim(),
          studentCode: studentCode.trim() || null,
        } : {}),
        ...(role === 'teacher' ? { subject: subject.trim() } : {}),
        ...(role === 'staff' ? { requestedTitle: requestedTitle.trim() || null } : {}),
        consent: true,
      });
      if (result.emailCodeRequired) {
        // Le serveur place un ticket de vérification dans un cookie HttpOnly.
        // La page de connexion reprend ce ticket et n'ouvre aucun accès avant le code.
        navigate('/connexion?verification=email', { replace: true });
        return;
      }
      setSent(result);
    } catch (requestError) {
      setError(requestError instanceof ApiError
        ? requestError.message
        : t('Votre demande n’a pas pu être envoyée. Vérifiez votre connexion et réessayez.'));
    } finally {
      setPending(false);
    }
  }

  const schoolOptions = schools.map((school) => ({
    ...school,
    label: `${school.name}${school.city ? ` · ${school.city}` : ''}`,
  }));

  return (
    <div className="pub">
      <header className="pub-nav">
        <Link to="/" className="row gap-10"><Logo /></Link>
        <nav className="pub-links">
          <Link to="/">{t('Accueil')}</Link>
          <Link to="/ecoles">{t('Écoles & universités')}</Link>
        </nav>
        <div className="pub-nav-actions">
          <Link to="/connexion" className="btn btn-ghost">{t('Se connecter')}</Link>
          <Link to="/ecoles" className="btn btn-secondary">{t('Voir les établissements')}</Link>
        </div>
      </header>

      <main className="pub-body" style={{ maxWidth: 900 }}>
        <div className="pub-hero" style={{ maxWidth: 'none', paddingLeft: 0, paddingRight: 0 }}>
          <span className="pub-eyebrow"><ShieldCheck size={14} />{t('Demande d’accès sécurisée')}</span>
          <h1>{t('Rejoindre mon établissement')}</h1>
          <p className="pub-lead">
            {t('Créez votre compte parent, enseignant ou membre du personnel. Votre adresse e-mail doit être confirmée; toute demande nécessitant une vérification sera examinée par la direction.')}
          </p>
        </div>

        {sent?.pendingApproval ? (
          <section className="pub-done" role="status" aria-live="polite">
            <CheckCircle2 size={28} />
            <h2>{t('Votre demande est déjà en attente')}</h2>
            <p>{t(sent.message ?? 'Votre adresse est confirmée. La direction doit valider votre demande avant l’ouverture de l’accès.')}</p>
            {sent.schoolName && <p className="small muted">{sent.schoolName}</p>}
            <Link className="btn btn-primary" to="/connexion">{t('Aller à la connexion')} <ArrowRight size={15} /></Link>
          </section>
        ) : (
          <form className="pub-form" onSubmit={submit}>
            <h2>{t('Vos renseignements')}</h2>
            <div className="form-grid">
              <Field label={t('Établissement')} required>
                <Select
                  value={schoolId}
                  onChange={(event) => setSchoolId(event.target.value)}
                  required
                  disabled={schoolsQuery.isLoading || schools.length === 0}
                >
                  <option value="">{schoolsQuery.isLoading ? t('Chargement des établissements…') : t('Choisir un établissement')}</option>
                  {schoolOptions.map((school) => <option key={school.id} value={school.id}>{school.label}</option>)}
                </Select>
              </Field>
              <Field label={t('Type d’accès')} required>
                <Select value={role} onChange={(event) => setRole(event.target.value as JoinRole)}>
                  <option value="parent">{t('Parent / tuteur')}</option>
                  <option value="teacher">{t('Enseignant')}</option>
                  <option value="staff">{t('Membre du personnel')}</option>
                </Select>
              </Field>
              <Field label={t('Nom complet')} required>
                <Input autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} minLength={3} maxLength={120} required />
              </Field>
              <Field label={t('Adresse e-mail')} hint={t('Vous recevrez un code à usage unique à cette adresse.')} required>
                <Input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={160} required />
              </Field>
              <Field label={t('Téléphone')}>
                <Input type="tel" autoComplete="tel" value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={40} />
              </Field>
              {role === 'parent' && (
                <>
                  <Field label={t('Nom de l’enfant')} hint={t('La direction s’en servira pour vérifier le bon dossier scolaire.')} required>
                    <Input value={studentName} onChange={(event) => setStudentName(event.target.value)} maxLength={120} required />
                  </Field>
                  <Field label={t('Matricule de l’enfant')} hint={t('Facultatif — il aide à retrouver le dossier.') }>
                    <Input value={studentCode} onChange={(event) => setStudentCode(event.target.value)} maxLength={50} />
                  </Field>
                </>
              )}
              {role === 'teacher' && (
                <Field label={t('Matière ou discipline')} required>
                  <Input value={subject} onChange={(event) => setSubject(event.target.value)} maxLength={80} required />
                </Field>
              )}
              {role === 'staff' && (
                <Field label={t('Poste demandé (facultatif)')} hint={t('La direction attribuera elle-même le rôle et les permissions.') }>
                  <Input value={requestedTitle} onChange={(event) => setRequestedTitle(event.target.value)} maxLength={80} />
                </Field>
              )}
              <Field label={t('Mot de passe')} hint={t('Au moins 8 caractères.')} required>
                <Input type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} minLength={8} maxLength={120} required />
              </Field>
              <Field label={t('Confirmer le mot de passe')} required>
                <Input type="password" autoComplete="new-password" value={passwordConfirmation} onChange={(event) => setPasswordConfirmation(event.target.value)} minLength={8} maxLength={120} required />
              </Field>
            </div>

            <label className="checkbox" style={{ alignItems: 'flex-start' }}>
              <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} required />
              <span>{t('J’autorise School Net Academy à transmettre ces renseignements à l’établissement choisi afin de vérifier et traiter ma demande.')}</span>
            </label>

            {schoolsQuery.isError && (
              <div className="form-alert" role="alert"><Info size={15} />{t('Impossible de charger les établissements. Actualisez la page ou consultez l’annuaire.')}</div>
            )}
            {!schoolsQuery.isLoading && schools.length === 0 && !schoolsQuery.isError && (
              <div className="form-alert" role="status"><Info size={15} />{t('Aucun établissement public ne figure dans l’annuaire pour le moment. Consultez la liste plus tard.')}{' '}
                <Link className="link-inline" to="/ecoles">{t('Ouvrir l’annuaire')}</Link>
              </div>
            )}
            {error && <div className="form-alert" role="alert">{error}</div>}

            <div className="pub-note">
              <Mail size={17} />
              <div>
                <strong>{t('Aucun accès avant les vérifications')}</strong>
                <p className="small">{role === 'parent'
                  ? t('Un rattachement automatique n’est possible qu’après confirmation de l’e-mail et correspondance dans cet établissement. Sinon, la direction doit sélectionner et valider les élèves.')
                  : role === 'teacher'
                    ? t('Un rattachement automatique exige une fiche enseignant active correspondant à votre e-mail dans cet établissement. Sinon, la direction approuvera la demande et choisira vos permissions.')
                    : t('La direction approuvera votre demande et attribuera elle-même votre rôle. Aucun rôle administratif ou plateforme n’est proposé ici.')}</p>
              </div>
            </div>

            <div className="row gap-10" style={{ justifyContent: 'space-between', flexWrap: 'wrap', marginTop: 4 }}>
              <Link to="/connexion" className="small link-inline">{t('J’ai déjà un accès — me connecter')}</Link>
              <Button type="submit" variant="primary" icon={ArrowRight} loading={pending} disabled={schools.length === 0}>
                {t('Envoyer ma demande')}
              </Button>
            </div>
          </form>
        )}
      </main>

      <footer className="pub-foot">
        <span>© {new Date().getFullYear()} <StaticText source="School Net Academy" /></span>
        <span className="row gap-14">
          <Link to="/conditions">{t('Conditions')}</Link>
          <Link to="/confidentialite">{t('Confidentialité')}</Link>
          <Link to="/ecoles">{t('Annuaire')}</Link>
        </span>
      </footer>
    </div>
  );
}
