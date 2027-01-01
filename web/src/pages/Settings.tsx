import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useEffect, useState, type ChangeEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, UserRound, ShieldCheck, Info, Save, KeyRound, Mail, Phone, BadgeCheck, GraduationCap,
  School, ExternalLink, MapPin, Bell, Download, Award, Database, HardDriveDownload, Loader2,
  CheckCircle2, RefreshCw, BellRing,
} from 'lucide-react';
import { patch, post, put, get, ApiError } from '../lib/api';
import { COUNTRIES } from '../lib/countries';
import type { User } from '../lib/types';
import { useAuth } from '../lib/auth';
import { ROLE_LABEL } from '../lib/labels';
import { Avatar, Badge, Button, Card, Field, Input, PageHeader, Select, Tabs, Textarea, TableSkeleton } from '../components/ui';
import { formatDate } from '../lib/format';
import { SecurityPanel } from '../components/SecurityPanel';
import { NotificationsPanel } from '../components/NotificationsPanel';
import { NotificationSoundCard } from '../components/notification-sound-card';
import { SchoolBrandingCard } from '../components/school-branding';
import { InstallAppCard } from '../components/install-app';
import { useToast } from '../components/toast';
import { compressImage } from '../lib/image';
import { mergeContent, useSiteContent } from '../lib/content';
import { StaticText } from '../components/static-text';


type Section = 'profil' | 'sonnerie' | 'etablissement' | 'bulletin' | 'notifications' | 'donnees' | 'securite' | 'application' | 'apropos';
const SETTINGS_SECTIONS: Section[] = ['profil', 'sonnerie', 'etablissement', 'bulletin', 'notifications', 'donnees', 'securite', 'application', 'apropos'];
const SCHOOL_ADMIN_SECTIONS: Section[] = ['etablissement', 'bulletin', 'notifications', 'donnees'];
const PLATFORM_SETTINGS_ROLE: Record<string, string> = {
  owner: 'Propriétaire plateforme', manager: 'Gestionnaire plateforme', support: 'Support plateforme',
  finance: 'Finance plateforme', marketing: 'Marketing plateforme', closer: 'Équipe commerciale plateforme',
};
function isSettingsSection(value: string | null): value is Section {
  return Boolean(value && SETTINGS_SECTIONS.includes(value as Section));
}

type SchoolProfile = {
  id: string; name: string; kind: string; city: string | null; country: string;
  email: string | null; phone: string | null; presentation: string | null;
  publicListing: boolean; admissionsOpen: boolean;
  testFee: number; testFeeNote: string | null;
  logo: string | null; signature: string | null; stamp: string | null;
  cardSignerName: string | null; cardSignerTitle: string | null;
};

export function Settings({ platformContext = false }: { platformContext?: boolean }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { user, setUser, refresh } = useAuth();
  const toast = useToast();
  const site = useSiteContent();
  const siteContent = mergeContent(site.data);
  // La page des cartes renvoie ici avec `?section=etablissement` : la direction
  // tombe directement sur le dépôt du logo et de la signature.
  const [searchParams] = useSearchParams();
  const requested = searchParams.get('section');
  // Le contexte de route prévaut sur le rattachement éventuel du compte à une école :
  // /plateforme/parametres ne doit jamais exposer les réglages d'un établissement.
  const isPlatformOnly = platformContext || Boolean(user?.platformRole && !user?.tenantId);
  const isSchoolAdmin = user?.role === 'admin' && !isPlatformOnly && Boolean(user?.tenantId || user?.tenant?.id);
  const [section, setSection] = useState<Section>(() => (
    isSettingsSection(requested) && (!SCHOOL_ADMIN_SECTIONS.includes(requested) || isSchoolAdmin) ? requested : 'profil'
  ));
  useEffect(() => {
    if (isSettingsSection(requested) && (!SCHOOL_ADMIN_SECTIONS.includes(requested) || isSchoolAdmin)) {
      setSection(requested);
    } else if (SCHOOL_ADMIN_SECTIONS.includes(section) && !isSchoolAdmin) {
      setSection('profil');
    }
  }, [requested, section, isSchoolAdmin]);

  const [profile, setProfile] = useState({
    name: user?.name ?? '',
    email: user?.email ?? '',
    phone: user?.phone ?? '',
    title: user?.title ?? '',
  });
  const [photoBusy, setPhotoBusy] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [passwords, setPasswords] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const profileMutation = useMutation({
    mutationFn: (payload: typeof profile) => patch<{ user: User }>('/auth/profile', payload),
    onSuccess: (data) => {
      setUser({ ...user!, ...data.user });
      toast.success('Profil mis à jour', 'Vos informations ont été enregistrées.');
      setProfileError(null);
    },
    onError: (error: ApiError) => setProfileError(error.message),
  });

  const passwordMutation = useMutation({
    mutationFn: () => post('/auth/password', {
      currentPassword: passwords.currentPassword,
      newPassword: passwords.newPassword,
    }),
    onSuccess: () => {
      setPasswords({ currentPassword: '', newPassword: '', confirm: '' });
      setPasswordError(null);
      toast.success('Mot de passe modifié', 'Utilisez-le lors de votre prochaine connexion.');
    },
    onError: (error: ApiError) => setPasswordError(error.message),
  });

  async function updatePhoto(file?: File, remove = false) {
    if (!file && !remove) return;
    setPhotoBusy(true);
    try {
      let photo: string | null = null;
      if (file) {
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Choisissez une photo JPG, PNG ou WebP.');
        photo = await compressImage(file, { maxSize: 320, quality: 0.75 });
      }
      await put('/auth/profile/photo', { photo });
      await refresh();
      toast.success(remove ? 'Photo retirée' : 'Photo de profil enregistrée');
    } catch (error) { toast.error('Photo non enregistrée', error instanceof Error ? error.message : 'Réessayez.'); }
    finally { setPhotoBusy(false); }
  }

  if (!user) return null;

  return (
    <div className={`settings-page${platformContext ? ' platform-settings-page' : ''}`}>
      <PageHeader
        title={platformContext ? 'Paramètres de la plateforme' : __snaT("Paramètres")}
        subtitle={platformContext
          ? 'Gérez votre profil et la sécurité de votre compte de super-administration.'
          : 'Profil, sécurité et informations sur la plateforme.'}
        actions={platformContext ? (
          <Link className="btn btn-secondary platform-settings-back" to="/plateforme">
            <ArrowLeft size={15} />{<StaticText source={" Retour à la plateforme"} />}</Link>
        ) : undefined}
      />

      <div className="settings-grid">
        <Card className={`card-pad settings-profile-card${platformContext ? ' platform-profile-card' : ''}`}>
          {platformContext && (
            <div className="platform-settings-context">
              <span className="platform-settings-context-icon"><ShieldCheck size={16} /></span>
              <div><strong>{<StaticText source={"Compte plateforme"} />}</strong><span>{<StaticText source={"Préférences personnelles et sécurité"} />}</span></div>
            </div>
          )}
          <div className="stack" style={{ alignItems: 'center', textAlign: 'center', paddingBottom: 16 }}>
            <Avatar name={user.name} color={user.avatarColor} src={user.profilePhoto} size="lg" />
            <label className="small strong" style={{ marginTop: 8 }}>{<StaticText source={"Changer ma photo"} />}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={photoBusy} style={{ display: 'block', maxWidth: 220, marginTop: 6 }} onChange={(event) => { void updatePhoto(event.target.files?.[0]); event.target.value = ''; }} />
            </label>
            {user.profilePhoto && <Button size="sm" variant="ghost" disabled={photoBusy} onClick={() => void updatePhoto(undefined, true)}>{<StaticText source={"Retirer ma photo"} />}</Button>}
            <div className="strong mt-8">{user.name}</div>
            <Badge tone="primary">
              {platformContext
                ? __snaT(PLATFORM_SETTINGS_ROLE[user.platformRole ?? ''] ?? 'Équipe plateforme')
                : __snaT(ROLE_LABEL[user.role])}
            </Badge>
            <div className="tiny muted">{user.email}</div>
          </div>
          <div className="settings-nav">
            <button className={section === 'profil' ? 'active' : ''} onClick={() => setSection('profil')}>
              <UserRound size={15} />{<StaticText source={" Mon profil"} />}</button>
            <button className={section === 'sonnerie' ? 'active' : ''} onClick={() => setSection('sonnerie')}>
              <BellRing size={15} />{<StaticText source={" Sonnerie"} />}</button>
            {isSchoolAdmin && (
              <button className={section === 'etablissement' ? 'active' : ''} onClick={() => setSection('etablissement')}>
                <School size={15} />{<StaticText source={" Établissement"} />}</button>
            )}
            {isSchoolAdmin && (
              <button className={section === 'bulletin' ? 'active' : ''} onClick={() => setSection('bulletin')}>
                <Award size={15} />{<StaticText source={" Bulletin"} />}</button>
            )}
            {isSchoolAdmin && (
              <button className={section === 'notifications' ? 'active' : ''} onClick={() => setSection('notifications')}>
                <Bell size={15} />{<StaticText source={" Notifications"} />}</button>
            )}
            {isSchoolAdmin && (
              <button className={section === 'donnees' ? 'active' : ''} onClick={() => setSection('donnees')}>
                <Database size={15} />{<StaticText source={" Données & sauvegardes"} />}</button>
            )}
            <button className={section === 'securite' ? 'active' : ''} onClick={() => setSection('securite')}>
              <ShieldCheck size={15} />{<StaticText source={" Sécurité"} />}</button>
            <button className={section === 'application' ? 'active' : ''} onClick={() => setSection('application')}>
              <Download size={15} />{<StaticText source={" Application"} />}</button>
            <button className={section === 'apropos' ? 'active' : ''} onClick={() => setSection('apropos')}>
              <Info size={15} />{<StaticText source={" À propos"} />}</button>
          </div>
        </Card>

        {/* Un seul élément par section : la grille n'a que deux colonnes (menu, contenu). */}
        {section === 'donnees' && isSchoolAdmin && (
          <div className="stack gap-16">
            <ContinuityCard />
            <DataPanel />
          </div>
        )}

        {section === 'profil' && (
          <Card>
            <div className="card-head">
              <div>
                <h3>{<StaticText source={"Informations personnelles"} />}</h3>
                <p className="card-sub">{<StaticText source={"Ces informations apparaissent dans la plateforme."} />}</p>
              </div>
            </div>
            <div className="card-body">
              <div className="form-grid">
                <Field label={__snaT("Nom complet")} htmlFor="pName">
                  <Input id="pName" value={profile.name} onChange={(event) => setProfile({ ...profile, name: event.target.value })} />
                </Field>
                <Field label={<StaticText source={"Fonction"} />} htmlFor="pTitle">
                  <Input id="pTitle" value={profile.title} onChange={(event) => setProfile({ ...profile, title: event.target.value })} placeholder="Directrice générale" data-sna-i18n-placeholder={"Directrice générale"} />
                </Field>
                <Field label={__snaT("Adresse e-mail")} htmlFor="pEmail">
                  <Input id="pEmail" type="email" value={profile.email} onChange={(event) => setProfile({ ...profile, email: event.target.value })} />
                </Field>
                <Field label={__snaT("Téléphone")} htmlFor="pPhone">
                  <Input id="pPhone" value={profile.phone} onChange={(event) => setProfile({ ...profile, phone: event.target.value })} />
                </Field>
              </div>
              {profileError && <div className="error-text mt-16">{profileError}</div>}
              <div className="row gap-8 mt-16">
                <Button variant="primary" icon={Save} loading={profileMutation.isPending} onClick={() => profileMutation.mutate(profile)}>{<StaticText source={"Enregistrer"} />}</Button>
                <Button
                  variant="ghost"
                  onClick={() => setProfile({
                    name: user.name, email: user.email, phone: user.phone ?? '', title: user.title ?? '',
                  })}
                >{<StaticText source={"Réinitialiser"} />}</Button>
              </div>
            </div>
            <div className="card-head" style={{ borderTop: '1px solid var(--line)', borderBottom: 'none' }}>
              <h3>Rôle & accès</h3>
            </div>
            <div className="card-body">
              <div className="row gap-12" style={{ alignItems: 'flex-start' }}>
                <span className="stat-icon info" style={{ flex: 'none' }}><BadgeCheck size={18} /></span>
                <div>
                  <div className="strong">{__snaT(ROLE_LABEL[user.role])}</div>
                  <p className="small muted mt-4">
                    {user.role === 'admin' && 'Accès complet : élèves, classes, enseignants, inscriptions, paiements, résultats, cours et annonces.'}
                    {user.role === 'teacher' && 'Accès à la scolarité, aux résultats, aux cours en ligne et aux annonces destinées aux enseignants.'}
                    {user.role === 'parent' && 'Accès aux fiches de vos enfants, à leurs paiements et à leurs résultats. Aucune modification possible.'}
                  </p>
                </div>
              </div>
            </div>
          </Card>
        )}

        {section === 'etablissement' && isSchoolAdmin && (
          <div className="stack gap-16">
            <SchoolProfileCard />
            <SchoolBrandingCard />
          </div>
        )}

        {section === 'securite' && (
          <div className="stack gap-16">
          <Card>
            <div className="card-head">
              <div>
                <h3>{__snaT("Mot de passe")}</h3>
                <p className="card-sub">{<StaticText source={"Choisissez un mot de passe d'au moins 8 caractères."} />}</p>
              </div>
            </div>
            <div className="card-body">
              <div className="form-grid">
                <Field label={<StaticText source={"Mot de passe actuel"} />} htmlFor="curPass" className="span-2">
                  <Input id="curPass" type="password" autoComplete="current-password" value={passwords.currentPassword} onChange={(event) => setPasswords({ ...passwords, currentPassword: event.target.value })} />
                </Field>
                <Field label={__snaT("Nouveau mot de passe")} htmlFor="newPass">
                  <Input id="newPass" type="password" autoComplete="new-password" value={passwords.newPassword} onChange={(event) => setPasswords({ ...passwords, newPassword: event.target.value })} />
                </Field>
                <Field label={<StaticText source={"Confirmation"} />} htmlFor="confPass">
                  <Input id="confPass" type="password" autoComplete="new-password" value={passwords.confirm} onChange={(event) => setPasswords({ ...passwords, confirm: event.target.value })} />
                </Field>
              </div>
              {passwordError && <div className="error-text mt-16">{passwordError}</div>}
              <div className="mt-16">
                <Button
                  variant="primary"
                  icon={KeyRound}
                  loading={passwordMutation.isPending}
                  onClick={() => {
                    if (passwords.newPassword.length < 8) { setPasswordError('Le nouveau mot de passe doit contenir au moins 8 caractères.'); return; }
                    if (passwords.newPassword !== passwords.confirm) { setPasswordError('Les deux mots de passe ne correspondent pas.'); return; }
                    passwordMutation.mutate();
                  }}
                >{<StaticText source={"Mettre à jour le mot de passe"} />}</Button>
              </div>
            </div>
            <div className="card-head" style={{ borderTop: '1px solid var(--line)', borderBottom: 'none' }}>
              <h3>{<StaticText source={"Session"} />}</h3>
            </div>
            <div className="card-body">
              <div className="row gap-12">
                <span className="stat-icon" style={{ flex: 'none' }}><Mail size={17} /></span>
                <div className="grow">
                  <div className="small strong">{<StaticText source={"Connecté en tant que "} />}{user.email}</div>
                  <div className="tiny muted">{<StaticText source={"Session sécurisée · expiration automatique après 30 jours"} />}</div>
                </div>
                <Badge tone="success" dot>{<StaticText source={"Active"} />}</Badge>
              </div>
            </div>
          </Card>

          <SecurityPanel />
          </div>
        )}

        {section === 'bulletin' && isSchoolAdmin && <ReportModelCard />}

        {section === 'sonnerie' && <NotificationSoundCard />}

        {section === 'notifications' && isSchoolAdmin && <NotificationsPanel />}

        {section === 'application' && (
          <div className="stack gap-16">
            <InstallAppCard />
            <Card className="card-pad">
              <h3 style={{ fontSize: 15 }}>{<StaticText source={"Ce que l’installation apporte"} />}</h3>
              <p className="small muted" style={{ marginTop: 6, lineHeight: 1.7 }}>{<StaticText source={"School Net Academy devient une application à part entière : icône sur l’écran d’accueil ou le bureau, ouverture en plein écran, démarrage plus rapide et consultation des dernières pages même avec un réseau instable. Les données restent identiques à celles du site : rien à réinstaller quand l’équipe met à jour la plateforme."} />}</p>
              <div className="grid grid-3 mt-16">
                <div className="tag-block"><strong>{__snaT("Téléphone")}</strong><span className="tiny muted">{<StaticText source={"Android et iPhone"} />}</span></div>
                <div className="tag-block"><strong>{<StaticText source={"Tablette"} />}</strong><span className="tiny muted">{<StaticText source={"iPad, Android"} />}</span></div>
                <div className="tag-block"><strong>{<StaticText source={"Ordinateur"} />}</strong><span className="tiny muted">{<StaticText source={"Windows, macOS, Linux"} />}</span></div>
              </div>
            </Card>
          </div>
        )}

        {section === 'apropos' && (
          <div className="stack gap-16">
            <Card className="card-pad">
              <div className="row gap-12">
                <span className="stat-icon" style={{ width: 46, height: 46, borderRadius: 13 }}><GraduationCap size={22} /></span>
                <div>
                  <h3 style={{ fontSize: 16 }}>{<StaticText source={"School Net Academy"} />}</h3>
                  <p className="small muted">{<StaticText source={"Plateforme de gestion scolaire · Brazzaville, République du Congo"} />}</p>
                </div>
              </div>
              <p className="small muted mt-16" style={{ lineHeight: 1.7 }}>{<StaticText source={"School Net Academy centralise les inscriptions, la scolarité, les paiements, les résultats, les cours en ligne et la communication entre l'école, les parents, les enseignants et les élèves. Chaque profil dispose d'un accès adapté à ses responsabilités."} />}</p>
            </Card>

            <InstallAppCard />

            <Card className="card-pad">
              <div className="row gap-8" style={{ marginBottom: 10 }}>
                <Phone size={15} style={{ color: 'var(--primary)' }} />
                <h3 style={{ fontSize: 14.5 }}>{__snaT("Support")}</h3>
              </div>
              <div className="small muted" style={{ lineHeight: 1.8 }}>
                {siteContent.secretariat.phone && <div>{<StaticText source={"Secrétariat : "} />}<a href={`tel:${siteContent.secretariat.phone.replace(/[^+\d]/g, '')}`}>{siteContent.secretariat.phone}</a></div>}
                {siteContent.secretariat.email && <div>{<StaticText source={"E-mail : "} />}<a href={`mailto:${siteContent.secretariat.email}`}>{siteContent.secretariat.email}</a></div>}
                {siteContent.secretariat.hours && <div>{<StaticText source={"Horaires : "} />}{siteContent.secretariat.hours}</div>}
                {site.isError && <div role="status">{<StaticText source={"Coordonnées par défaut affichées. Réessayez plus tard pour vérifier leur mise à jour."} />}</div>}
              </div>
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}

/* -------------------------- Modèle de bulletin ---------------------------- */

type ReportProfilePayload = {
  profile: {
    code: string; country: string; ministry: string; division: string;
    scale: number; passing: number; periodLabel: string; periods: number;
    from: 'pays' | 'plateforme' | 'établissement' | 'base'; usesGenericBase: boolean;
    validation?: 'valide' | 'en_attente';
  };
  settings: { country_code: string | null; scale: number; passing_score: number | null; period_label: string | null; periods: number; ministry: string | null; division: string | null } | null;
  modelRequests?: ModelRequestItem[];
  countries: { code: string; country: string; ministry: string; scale: number; passing: number; periodLabel: string; periods: number }[];
};

/**
 * Le bulletin d'un établissement n'est pas le même à Kinshasa et à Brazzaville :
 * en-tête officiel, échelle de notation et découpage de l'année se règlent ici.
 * Le modèle du pays sert de point de départ, tout reste modifiable.
 */
function ReportModelCard() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['school', 'report-profile'],
    queryFn: () => get<ReportProfilePayload>('/school/report-profile'),
  });

  const [form, setForm] = useState({
    countryCode: '', scale: '20', passingScore: '10', periodLabel: '', periods: '3', ministry: '', division: '',
  });

  useEffect(() => {
    if (!data) return;
    setForm({
      countryCode: data.settings?.country_code ?? data.profile.code,
      scale: String(data.settings?.scale ?? data.profile.scale),
      passingScore: String(data.settings?.passing_score ?? data.profile.passing),
      periodLabel: data.settings?.period_label ?? data.profile.periodLabel,
      periods: String(data.settings?.periods ?? data.profile.periods),
      ministry: data.settings?.ministry ?? data.profile.ministry,
      division: data.settings?.division ?? data.profile.division,
    });
  }, [data]);

  const save = useMutation({
    mutationFn: () => put<{ ok: boolean }>('/school/report-profile', {
      countryCode: form.countryCode || null,
      scale: Number(form.scale),
      passingScore: Number(form.passingScore),
      periodLabel: form.periodLabel || null,
      periods: Number(form.periods) || 3,
      ministry: form.ministry || null,
      division: form.division || null,
    }),
    onSuccess: () => {
      toast.success('Modèle de bulletin enregistré', 'Les prochains bulletins utilisent ce modèle.');
      queryClient.invalidateQueries({ queryKey: ['school', 'report-profile'] });
      queryClient.invalidateQueries({ queryKey: ['report'] });
    },
    onError: (error: ApiError) => toast.error('Enregistrement impossible', error.message),
  });

  const applyCountry = (code: string) => {
    const model = data?.countries.find((entry) => entry.code === code);
    const scale = Number(model?.scale) || 20;
    setForm((current) => ({
      ...current,
      countryCode: code,
      scale: String(scale),
      passingScore: String(model?.passing ?? scale / 2),
      periodLabel: model?.periodLabel || 'Période',
      periods: String(Number(model?.periods) || 3),
      ministry: model?.ministry ?? '',
    }));
  };

  const changeScale = (value: string) => setForm((current) => {
    const previous = Number(current.scale) || 20;
    const next = Number(value);
    const threshold = Number(current.passingScore);
    return {
      ...current,
      scale: value,
      passingScore: Number.isFinite(next) && next > 0 && Number.isFinite(threshold)
        ? String(Math.round((threshold * next / previous) * 100) / 100)
        : current.passingScore,
    };
  });
  const selectedCountryLabel = data?.countries.find((entry) => entry.code === form.countryCode)?.country
    ?? COUNTRIES.find((entry) => entry.code === form.countryCode)?.name
    ?? data?.profile.country ?? '—';

  if (isLoading) return <Card className="card-pad"><div className="skeleton" style={{ height: 180 }} /></Card>;

  return (
    <Card>
      <div className="card-head">
        <div>
          <h3>{<StaticText source={"Modèle du bulletin"} />}</h3>
          <p className="small muted">Choisissez un pays, puis adaptez l’échelle, le seuil et les périodes. Les valeurs préconfigurées sont indicatives : vérifiez et ajustez les usages auprès de l’autorité compétente.</p>
        </div>
        <Badge tone="primary">{selectedCountryLabel} · /{form.scale}</Badge>
      </div>
      <div className="card-body stack gap-14">
        <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: '1.2fr repeat(3, minmax(100px, 1fr))', gap: 14 }}>
          <Field label={<StaticText source={"Pays du modèle"} />}>
            <Select value={form.countryCode} onChange={(event) => applyCountry(event.target.value)}>
              {form.countryCode && !COUNTRIES.some((entry) => entry.code === form.countryCode) && (
                <option value={form.countryCode}>{data?.profile.country ?? form.countryCode}</option>
              )}
              {COUNTRIES.map((entry) => (
                <option key={entry.code} value={entry.code}>{entry.name}</option>
              ))}
            </Select>
          </Field>
          <Field label={<StaticText source={"Échelle de notation"} />}>
            <Input type="number" min="1" max="100" step="0.5" value={form.scale}
              onChange={(event) => changeScale(event.target.value)} />
          </Field>
          <Field label={<StaticText source={"Seuil de réussite"} />}>
            <Input type="number" min="0" max={Number(form.scale) || 100} step="0.5" value={form.passingScore}
              onChange={(event) => setForm({ ...form, passingScore: event.target.value })} />
          </Field>
          <Field label={<StaticText source={"Périodes par an"} />}>
            <Input type="number" min="1" max="12" step="1" value={form.periods}
              onChange={(event) => setForm({ ...form, periods: event.target.value })} />
          </Field>
        </div>
        <Field label={<StaticText source={"Libellé de la période"} />}>
          <Input value={form.periodLabel} onChange={(event) => setForm({ ...form, periodLabel: event.target.value })} placeholder="Trimestre, Semestre, Période…" data-sna-i18n-placeholder={"Trimestre, Semestre, Période…"} maxLength={24} />
        </Field>

        <Field label="En-tête administratif ou éducatif (facultatif)" hint="Texte personnalisé, imprimé en haut du bulletin au-dessus du nom de l’établissement.">
          <Input value={form.ministry} onChange={(event) => setForm({ ...form, ministry: event.target.value })} maxLength={220} />
        </Field>
        <Field label={<StaticText source={"Direction / division de rattachement"} />} hint="Facultatif : ajoutez la dénomination utilisée par votre établissement ou votre autorité de tutelle.">
          <Input value={form.division} onChange={(event) => setForm({ ...form, division: event.target.value })} maxLength={160} />
        </Field>

        <div className="row gap-10 wrap">
          <Button variant="primary" icon={Save} loading={save.isPending}
            disabled={!Number.isFinite(Number(form.scale)) || Number(form.scale) < 1 || Number(form.scale) > 100
              || !Number.isFinite(Number(form.passingScore)) || Number(form.passingScore) < 0
              || Number(form.passingScore) > Number(form.scale) || !Number.isInteger(Number(form.periods))
              || Number(form.periods) < 1 || Number(form.periods) > 12}
            onClick={() => save.mutate()}>{<StaticText source={"Enregistrer le modèle"} />}</Button>
          <span className="small muted">Seuil configuré : <strong>{form.passingScore}</strong> / {form.scale} · {' '}
            {data?.profile.usesGenericBase ? 'base générale à personnaliser et vérifier'
              : data?.profile.from === 'établissement' ? 'réglage de l’établissement'
                : data?.profile.from === 'plateforme' ? 'modèle réglé par la super-administration' : 'profil prédéfini indicatif'}
          </span>
        </div>
        <OfficialModelSection
          requests={data?.modelRequests ?? []}
          validation={data?.profile.validation}
          countryLabel={selectedCountryLabel}
        />
      </div>
    </Card>
  );
}

type ModelRequestItem = {
  id: string; status: 'pending' | 'approved' | 'rejected'; referenceName: string | null;
  requestedAt: string; reviewNote: string | null;
};

const MODEL_REQUEST_LABEL: Record<ModelRequestItem['status'], string> = {
  pending: 'En attente', approved: 'Validé', rejected: 'Refusé',
};

/**
 * La direction envoie la photo ou le scan du bulletin officiel de son pays. La super-administration
 * le valide ; tant qu'il ne l'est pas, le bulletin reste sur le modèle générique, signalé comme tel.
 */
function OfficialModelSection({ requests, validation, countryLabel }: {
  requests: ModelRequestItem[]; validation: 'valide' | 'en_attente' | undefined; countryLabel: string;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [picture, setPicture] = useState<{ dataUrl: string; name: string } | null>(null);
  const [note, setNote] = useState('');
  const [preparing, setPreparing] = useState(false);
  const pending = requests.some((request) => request.status === 'pending');

  const send = useMutation({
    mutationFn: () => post('/school/report-profile/model-requests', {
      reference: picture?.dataUrl, referenceName: picture?.name || null, note: note.trim() || null,
    }),
    onSuccess: () => {
      toast.success('Demande envoyée', 'La super-administration va vérifier votre bulletin officiel.');
      setPicture(null);
      setNote('');
      queryClient.invalidateQueries({ queryKey: ['school', 'report-profile'] });
    },
    onError: (error: ApiError) => toast.error('Envoi impossible', error.message),
  });

  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setPreparing(true);
    try {
      // Le bulletin doit rester lisible : 1600 px, JPEG, sous la limite côté serveur.
      const dataUrl = await compressImage(file, { maxSize: 1600, quality: 0.8 });
      setPicture({ dataUrl, name: file.name });
    } catch (error) {
      toast.error('Image refusée', error instanceof Error ? error.message : 'Cette image ne peut pas être utilisée.');
    } finally {
      setPreparing(false);
    }
  };

  return (
    <div className="stack gap-10" style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
      <div>
        <strong>{<StaticText source={"Modèle officiel du pays"} />}</strong>
        <p className="small muted" style={{ margin: '4px 0 0' }}>
          <StaticText source={"Envoyez une photo ou un scan lisible de votre bulletin officiel. La super-administration le valide ; d’ici là, votre bulletin utilise le modèle générique, signalé comme tel."} />
          {' '}<span>{countryLabel}</span>
        </p>
      </div>
      {validation === 'valide'
        ? <Badge tone="success">{<StaticText source={"Modèle du pays validé"} />}</Badge>
        : <Badge tone="warning">{<StaticText source={"Modèle en attente de validation"} />}</Badge>}

      {pending ? (
        <p className="small muted" style={{ margin: 0 }}>Une demande est déjà en attente de validation.</p>
      ) : (
        <div className="stack gap-8">
          <input type="file" accept="image/png,image/jpeg,image/webp" onChange={pick} disabled={preparing || send.isPending}
            aria-label="Choisir le bulletin officiel" />
          {picture && <img src={picture.dataUrl} alt="Aperçu du bulletin officiel" style={{ maxWidth: 260, borderRadius: 8, border: '1px solid var(--border)' }} />}
          <Field label={<StaticText source={"Précision facultative"} />}>
            <Textarea rows={2} value={note} maxLength={500} onChange={(event) => setNote(event.target.value)}
              placeholder="Ex. : bulletin officiel de l’année 2026-2027, deuxième cycle" />
          </Field>
          <div className="row gap-10 wrap">
            <Button variant="primary" icon={Save} loading={send.isPending} disabled={!picture || preparing}
              onClick={() => send.mutate()}>{<StaticText source={"Envoyer le bulletin officiel"} />}</Button>
          </div>
        </div>
      )}

      {requests.length > 0 && (
        <div className="stack gap-4">
          {requests.slice(0, 5).map((request) => (
            <div key={request.id} className="small muted">
              {formatDate(request.requestedAt)} · {request.referenceName ?? 'Bulletin officiel'} · {MODEL_REQUEST_LABEL[request.status]}
              {request.status === 'rejected' && request.reviewNote ? ` · ${request.reviewNote}` : ''}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* --------------------- Fiche publique de l'établissement ------------------ */

/**
 * La direction pilote ici ce que les familles voient dans l'annuaire :
 * coordonnées, présentation, présence dans la liste et ouverture aux
 * demandes d'inscription en ligne.
 */
function SchoolProfileCard() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const toast = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['school', 'profile'],
    queryFn: () => get<{ school: SchoolProfile }>('/school/profile'),
  });

  const [form, setForm] = useState<SchoolProfile | null>(null);
  useEffect(() => { if (data?.school) setForm(data.school); }, [data]);

  const save = useMutation({
    mutationFn: (payload: SchoolProfile) => patch<{ school: SchoolProfile }>('/school/profile', {
      name: payload.name,
      city: payload.city || null,
      phone: payload.phone || null,
      email: payload.email || null,
      presentation: payload.presentation || null,
      publicListing: payload.publicListing,
      admissionsOpen: payload.admissionsOpen,
      testFee: Number(payload.testFee ?? 0),
      testFeeNote: payload.testFeeNote || null,
    }),
    onSuccess: ({ school }) => {
      setForm(school);
      queryClient.invalidateQueries({ queryKey: ['school', 'profile'] });
      queryClient.invalidateQueries({ queryKey: ['public'] });
      toast.success('Fiche mise à jour', 'L’annuaire public est à jour.');
    },
    onError: (error: ApiError) => toast.error('Enregistrement impossible', error.message),
  });

  if (isLoading || !form) {
    return <Card className="card-pad"><div className="skeleton" style={{ height: 220, borderRadius: 12 }} /></Card>;
  }

  return (
    <Card>
      <div className="card-head">
        <div>
          <h3>{<StaticText source={"Fiche publique de l’établissement"} />}</h3>
          <p className="card-sub">{<StaticText source={"Ces informations apparaissent dans l’annuaire « Écoles & universités » où les familles déposent leurs demandes d’inscription."} />}</p>
        </div>
        <Link to={`/ecoles/${form.id}`} target="_blank" className="btn btn-secondary">
          <ExternalLink size={14} />{<StaticText source={" Voir ma fiche"} />}</Link>
      </div>

      <div className="card-body stack gap-16">
        <div className="form-grid">
          <Field label={__snaT("Nom de l’établissement")}>
            <Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
          </Field>
          <Field label={__snaT("Ville")} hint="Aide les familles à trouver l’établissement le plus proche.">
            <Input
              value={form.city ?? ''}
              onChange={(event) => setForm({ ...form, city: event.target.value })}
              placeholder="Ex. Brazzaville" data-sna-i18n-placeholder={"Ex. Brazzaville"}
            />
          </Field>
          <Field label={<StaticText source={"Téléphone public"} />}>
            <Input value={form.phone ?? ''} onChange={(event) => setForm({ ...form, phone: event.target.value })} placeholder="+242 06 000 00 00" />
          </Field>
          <Field label={<StaticText source={"E-mail public"} />}>
            <Input type="email" value={form.email ?? ''} onChange={(event) => setForm({ ...form, email: event.target.value })} />
          </Field>
        </div>

        <Field label={<StaticText source={"Présentation"} />} hint="Quelques lignes sur l’établissement, ses niveaux et ses atouts.">
          <Textarea
            rows={3}
            value={form.presentation ?? ''}
            onChange={(event) => setForm({ ...form, presentation: event.target.value })}
            placeholder="Ex. École primaire et collège, 480 élèves, classes à effectif réduit, cantine et transport scolaire." data-sna-i18n-placeholder={"Ex. École primaire et collège, 480 élèves, classes à effectif réduit, cantine et transport scolaire."}
          />
        </Field>

        <div className="stack gap-10">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={form.publicListing}
              onChange={(event) => setForm({ ...form, publicListing: event.target.checked })}
            />
            <span>
              <strong>{<StaticText source={"Apparaître dans l’annuaire public."} />}</strong>{' '}{<StaticText source={"Les familles peuvent trouver l’établissement et voir sa fiche."} />}</span>
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={form.admissionsOpen}
              onChange={(event) => setForm({ ...form, admissionsOpen: event.target.checked })}
            />
            <span>
              <strong>{<StaticText source={"Recevoir les demandes d’inscription en ligne."} />}</strong>{' '}{<StaticText source={"Chaque demande arrive dans Inscriptions, où vous l’acceptez ou la refusez."} />}</span>
          </label>
        </div>

        <div className="divider" />

        <div>
          <h3 style={{ fontSize: 14.5, marginBottom: 4 }}>{<StaticText source={"Frais de test d’admission"} />}</h3>
          <p className="small muted" style={{ marginBottom: 12 }}>{<StaticText source={"Si votre établissement organise un test ou un entretien payant, indiquez le montant : la famille le voit sur la fiche et peut le régler par Mobile Money ou sur place. Laissez 0 si aucun frais n’est demandé."} />}</p>
          <div className="form-grid">
            <Field label={__snaT("Montant (FCFA)")} hint="0 = aucun frais de test.">
              <Input
                type="number"
                min={0}
                step={500}
                value={form.testFee ?? 0}
                onChange={(event) => setForm({ ...form, testFee: Number(event.target.value || 0) })}
              />
            </Field>
            <Field label={<StaticText source={"Précision affichée aux familles"} />}>
              <Input
                value={form.testFeeNote ?? ''}
                onChange={(event) => setForm({ ...form, testFeeNote: event.target.value })}
                placeholder="Ex. Test de niveau le samedi matin, à régler avant l’entretien." data-sna-i18n-placeholder={"Ex. Test de niveau le samedi matin, à régler avant l’entretien."}
              />
            </Field>
          </div>
        </div>

        <div className="callout">
          <MapPin size={16} />
          <div>
            <strong>{<StaticText source={"Ce que voient les familles"} />}</strong>
            <p className="small">{<StaticText source={"Le nom, la ville, le pays, le type d’établissement, la présentation, les effectifs agrégés et vos coordonnées publiques. Jamais les données des élèves, des notes ou des paiements."} />}</p>
          </div>
        </div>

        <div className="row gap-8">
          <Button variant="primary" icon={Save} loading={save.isPending} onClick={() => save.mutate(form)}>{<StaticText source={"Enregistrer la fiche"} />}</Button>
        </div>
      </div>
    </Card>
  );
}

/**
 * Panneau « Données & sauvegardes » : la direction voit quand ses données ont
 * été enregistrées pour la dernière fois et peut télécharger une copie complète
 * de son établissement. Aucune suppression n'est proposée ici : la plateforme
 * n'efface jamais de données scolaires.
 */
type SelfDiagnostic = {
  build: string | null;
  user: { id: string; email: string; role: string; staffRole: string | null; platformRole: string | null; tenantId: string | null; status: string };
  tenant: { id: string; name: string; plan: string | null; owner_id: string | null } | null;
  schema: { usersColumns: string[]; hasStaffRole: boolean; canteenTables: string[]; missingTables: string[] };
  counts: Record<string, number | string>;
  modules: { code: string; label: string; enabled: boolean }[] | null;
  mail?: { configured: boolean; provider: string | null; from: string | null; canDeliver: boolean; advice: string };
};

type ProofCount = { label: string; rows: number | null };
type DataProof = {
  checkedAt: string;
  mode: string;
  savedAt: string | null;
  pending: boolean;
  lastError: string | null;
  counts: Record<string, ProofCount>;
  total: number;
  published: boolean;
  guard: string;
};
type ReloadCheck = {
  checkedAt: string;
  mode: string;
  reloaded: boolean;
  version: number | string | null;
  savedAt: string | null;
  identical: boolean;
  reloadError?: string | null;
  changed: { key: string; label: string; before: number; after: number; contentChanged: boolean }[];
  counts: Record<string, ProofCount>;
  total: number;
  message: string;
};

type DataStatus = {
  mode: string;
  savedAt: string | null;
  pending: boolean;
  lastError: string | null;
  backups: { copies: number; retention: string };
  school: { id: string | null; counts: Record<string, number> };
};

type ContinuityReport = { id: string; periodStart: string; periodEnd: string; createdAt: string;
  metrics: { students?: number; newStudents?: number; attendanceMarks?: number; absences?: number;
    paymentsReceived?: number; amountReceived?: number; lastBackupDay?: string | null } };
type ContinuityBackup = { id: string; day: string; createdAt: string; rowCounts: Record<string, number>; status: string; delivered: number; recipients: number };

const BACKUP_STATUS_LABEL: Record<string, string> = {
  envoyee: 'Envoyée par e-mail',
  en_attente: 'En attente d’envoi',
  en_cours: 'Envoi en cours',
  echec: 'Échec de l’envoi, nouvelle tentative prévue',
  sans_transport: 'Non envoyée : aucun service d’e-mail avec pièce jointe n’est configuré',
};

/** Bilans hebdomadaires et sauvegardes quotidiennes, consultables sans e-mail. */
function ContinuityCard() {
  const continuity = useQuery({
    queryKey: ['school-continuity'],
    queryFn: () => get<{ reports: ContinuityReport[]; backups: ContinuityBackup[]; note: string }>('/school/continuity'),
  });
  const reports = continuity.data?.reports ?? [];
  const backups = continuity.data?.backups ?? [];
  return (
    <Card className="continuity-card">
      <div className="card-head">
        <div>
          <h3>Bilans et sauvegardes</h3>
          <p className="card-sub">{continuity.data?.note ?? 'Une sauvegarde est envoyée chaque jour par e-mail. Un bilan couvre chaque semaine.'}</p>
        </div>
      </div>
      <div className="card-body">
        {continuity.isLoading ? (
          <TableSkeleton rows={2} cols={3} />
        ) : continuity.isError ? (
          <div className="callout warning">Impossible de charger les bilans. Actualisez la page.</div>
        ) : (
          <>
            <h4>Bilans hebdomadaires</h4>
            {!reports.length ? (
              <p className="tiny muted">Le premier bilan apparaîtra après la première semaine complète.</p>
            ) : (
              <ul className="plain-list">
                {reports.map((report) => (
                  <li key={report.id}>
                    <span className="tiny muted">
                      <StaticText
                        source="Semaine du {start} au {end} · {students} élève(s) · {newStudents} nouvel(le)(s) · {attendanceMarks} pointage(s), {absences} absence(s) · {payments} paiement(s) reçu(s)"
                        values={{
                          start: formatDate(report.periodStart),
                          end: formatDate(report.periodEnd),
                          students: report.metrics.students ?? 0,
                          newStudents: report.metrics.newStudents ?? 0,
                          attendanceMarks: report.metrics.attendanceMarks ?? 0,
                          absences: report.metrics.absences ?? 0,
                          payments: report.metrics.paymentsReceived ?? 0,
                        }}
                      />
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <h4>Sauvegardes quotidiennes</h4>
            {!backups.length ? (
              <p className="tiny muted">La première sauvegarde sera créée dans l’heure.</p>
            ) : (
              <ul className="plain-list">
                {backups.slice(0, 14).map((backup) => (
                  <li key={backup.id}>
                    <strong>{formatDate(backup.day)}</strong>
                    <span className="tiny muted"> · <StaticText source="{students} élève(s) · {payments} paiement(s)" values={{ students: backup.rowCounts.students ?? 0, payments: backup.rowCounts.payments ?? 0 }} /></span>
                    <span className="tiny muted"> · <StaticText source={BACKUP_STATUS_LABEL[backup.status] ?? 'Statut inconnu'} /></span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

function DataPanel() {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [diagnostic, setDiagnostic] = useState<SelfDiagnostic | null>(null);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);
  const [proof, setProof] = useState<DataProof | null>(null);
  const [reloadCheck, setReloadCheck] = useState<ReloadCheck | null>(null);
  const [proofError, setProofError] = useState<string | null>(null);

  const status = useQuery({
    queryKey: ['data-status'],
    queryFn: () => get<DataStatus>('/export/status'),
    refetchInterval: 60_000,
  });

  async function download(kind: 'backup' | 'students') {
    setBusy(kind);
    try {
      const path = kind === 'backup' ? '/api/export/backup.json' : '/api/export/students.csv';
      const response = await fetch(path, { credentials: 'same-origin' });
      if (!response.ok) throw new Error(`Téléchargement impossible (${response.status}).`);
      const blob = await response.blob();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = kind === 'backup' ? 'sauvegarde-etablissement.json' : 'eleves.csv';
      link.click();
      URL.revokeObjectURL(link.href);
      toast.success('Copie téléchargée', 'Conservez ce fichier en lieu sûr.');
    } catch (error) {
      toast.error('Téléchargement impossible', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(null);
    }
  }

  async function runDiagnostic() {
    setBusy('diagnostic');
    setDiagnosticError(null);
    try {
      setDiagnostic(await get<SelfDiagnostic>('/diagnostics/self'));
    } catch (error) {
      setDiagnosticError(error instanceof ApiError ? `${error.message} (code ${error.status})` : 'Diagnostic indisponible.');
    } finally {
      setBusy(null);
    }
  }

  async function runProof(mode: 'check' | 'reload') {
    setBusy(mode === 'check' ? 'proof' : 'reload');
    setProofError(null);
    try {
      if (mode === 'check') {
        setProof(await get<DataProof>('/export/proof'));
      } else {
        setReloadCheck(await post<ReloadCheck>('/export/reload-check'));
        setProof(null);
      }
    } catch (error) {
      setProofError(error instanceof ApiError ? `${error.message} (code ${error.status})` : 'Vérification impossible.');
    } finally {
      setBusy(null);
    }
  }

  const saved = status.data?.savedAt
    ? new Date(status.data.savedAt).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' })
    : null;
  const counts = status.data?.school.counts ?? {};

  return (
    <Card>
      <div className="card-head">
        <div>
          <h3>{<StaticText source={"Données & sauvegardes"} />}</h3>
          <p className="card-sub">{<StaticText source={"Vos données sont enregistrées automatiquement à chaque modification."} />}</p>
        </div>
        <Button variant="ghost" icon={status.isFetching ? Loader2 : Database} onClick={() => status.refetch()}>{<StaticText source={"Actualiser"} />}</Button>
      </div>
      <div className="card-body stack gap-16">
        <div className="callout">
          <HardDriveDownload size={16} />
          <div>
            <strong>{<StaticText source={"Enregistrement automatique, sans effacement"} />}</strong>
            <p className="small">{<StaticText source={"Chaque saisie (élève, classe, note, présence, paiement) est sauvegardée immédiatement. La plateforme conserve "} />}{status.data?.backups.copies ?? 10} copies de secours
              ({status.data?.backups.retention ?? 'les dernières versions publiées'}{<StaticText source={"). Aucune donnée scolaire n'est supprimée automatiquement : seule une action de votre part peut retirer une fiche."} />}</p>
          </div>
        </div>

        <div className="form-grid">
          <Field label={<StaticText source={"Dernière sauvegarde"} />}>
            <div className="strong">{saved ?? '—'} </div>
            <div className="tiny muted">
              {status.data?.mode === 'supabase' ? 'Stockage Supabase' : 'Stockage local'}
              {status.data?.pending ? ' · enregistrement en cours…' : ' · à jour'}
            </div>
          </Field>
          <Field label={<StaticText source={"Effectifs enregistrés"} />}>
            <div className="row gap-10" style={{ flexWrap: 'wrap' }}>
              {[['Élèves', 'students'], ['Classes', 'classes'], ['Enseignants', 'teachers'],
                ['Paiements', 'payments'], ['Notes', 'grades'], ['Présences', 'attendance']].map(([label, key]) => (
                <span key={key} className="pill-soft">{label} : <strong>{counts[key] ?? 0}</strong></span>
              ))}
            </div>
          </Field>
        </div>

        {status.data?.lastError && (
          <div className="callout" style={{ borderColor: 'var(--warning, #f59e0b)' }}>
            <Info size={16} />
            <div>
              <strong>{<StaticText source={"Dernier incident d'enregistrement"} />}</strong>
              <p className="small">{status.data.lastError}</p>
            </div>
          </div>
        )}

        <div className="row gap-8" style={{ flexWrap: 'wrap' }}>
          <Button variant="primary" icon={Download} loading={busy === 'backup'} onClick={() => download('backup')}>{<StaticText source={"Télécharger la sauvegarde complète"} />}</Button>
          <Button variant="ghost" icon={Download} loading={busy === 'students'} onClick={() => download('students')}>{<StaticText source={"Exporter les élèves (CSV)"} />}</Button>
        </div>
        <p className="tiny muted">{<StaticText source={"La sauvegarde réunit les données scolaires, financières, documents et réglages de votre établissement. Les mots de passe, secrets MFA, sessions, jetons d’accès, liens de paiement actifs, codes de vérification, identifiants OAuth et corps des messages sortants sont exclus par sécurité."} />}</p>

        <div className="callout" style={{ borderColor: 'var(--primary, #1d4390)' }}>
          <Database size={16} />
          <div className="grow">
            <strong>{<StaticText source={"Mes données sont-elles vraiment enregistrées ?"} />}</strong>
            <p className="small">
              Contrôlez-le vous-même : l'application compare ce que vous voyez avec l'instantané
              publié sur le serveur. Un enregistrement n'est confirmé qu'une fois publié.
            </p>
            <div className="row gap-8" style={{ marginTop: 8, flexWrap: 'wrap' }}>
              <Button variant="ghost" icon={ShieldCheck} loading={busy === 'proof'} onClick={() => runProof('check')}>
                Vérifier l'enregistrement
              </Button>
              <Button variant="ghost" icon={RefreshCw} loading={busy === 'reload'} onClick={() => runProof('reload')}>{<StaticText source={"Recharger depuis le serveur et comparer"} />}</Button>
            </div>
            {proofError && <p className="small" style={{ color: 'var(--danger)', marginTop: 8 }}>{proofError}</p>}
            {proof && (
              <div className="stack" style={{ marginTop: 12 }}>
                <div className="row gap-6" style={{ flexWrap: 'wrap' }}>
                  <span className="pill-soft tiny">{proof.published ? 'Publié sur le serveur' : 'En attente de publication'}</span>
                  <span className="pill-soft tiny">{<StaticText source={"Stockage : "} />}{proof.mode}</span>
                  {proof.savedAt && (
                    <span className="pill-soft tiny">{<StaticText source={"Dernière publication : "} />}{new Date(proof.savedAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'medium' })}
                    </span>
                  )}
                  <span className="pill-soft tiny">{<StaticText source={"Total de lignes : "} />}{proof.total}</span>
                </div>
                <div className="tiny muted">
                  {Object.entries(proof.counts)
                    .filter(([, value]) => value.rows !== null)
                    .map(([key, value]) => `${value.label} : ${value.rows}`)
                    .join(' · ')}
                </div>
                {proof.lastError && <p className="tiny" style={{ color: 'var(--warning, #b45309)' }}>{proof.lastError}</p>}
              </div>
            )}
            {reloadCheck && (
              <div className="stack" style={{ marginTop: 12 }}>
                <div className="callout" style={{ borderColor: reloadCheck.identical ? 'var(--success, #15803d)' : 'var(--warning, #b45309)' }}>
                  <CheckCircle2 size={16} />
                  <div>
                    <strong>{reloadCheck.identical ? 'Vérifié : tout est bien enregistré' : 'Écart corrigé'}</strong>
                    <p className="small">{reloadCheck.message}</p>
                    {reloadCheck.savedAt && (
                      <p className="tiny muted">{<StaticText source={"Instantané serveur du "} />}{new Date(reloadCheck.savedAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'medium' })}
                        {' · '}{reloadCheck.total}{<StaticText source={" lignes"} />}</p>
                    )}
                  </div>
                </div>
                {reloadCheck.reloadError && <p className="tiny" style={{ color: 'var(--warning, #b45309)' }}>{reloadCheck.reloadError}</p>}
                {reloadCheck.changed.length > 0 && (
                  <p className="tiny muted">
                    {reloadCheck.changed.map((row) => row.contentChanged && row.before === row.after
                      ? `${row.label} : contenu différent (${row.after} lignes)`
                      : `${row.label} : ${row.before} → ${row.after} lignes`).join(' · ')}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="callout">
          <Info size={16} />
          <div className="grow">
            <strong>Diagnostic de l'espace</strong>
            <p className="small">
              Si un écran reste vide (Équipe, Cantine…), lancez ce contrôle : il indique votre rôle réel,
              l'établissement rattaché, les fonctionnalités installées et les compteurs. Aucune donnée
              personnelle d'élève n'y figure.
            </p>
            <div className="row gap-8" style={{ marginTop: 8, flexWrap: 'wrap' }}>
              <Button variant="ghost" icon={Database} loading={busy === 'diagnostic'} onClick={runDiagnostic}>{<StaticText source={"Lancer le diagnostic"} />}</Button>
            </div>
            {diagnosticError && <p className="small" style={{ color: 'var(--danger)', marginTop: 8 }}>{diagnosticError}</p>}
            {diagnostic && (
              <div className="stack" style={{ marginTop: 12 }}>
                <div className="row gap-6" style={{ flexWrap: 'wrap' }}>
                  <span className="pill-soft tiny">{<StaticText source={"Build : "} />}{diagnostic.build ?? '—'}</span>
                  <span className="pill-soft tiny">{<StaticText source={"Rôle : "} />}{diagnostic.user.role}{diagnostic.user.staffRole ? ` (${diagnostic.user.staffRole})` : ''}</span>
                  <span className="pill-soft tiny">{<StaticText source={"École : "} />}{diagnostic.tenant?.name ?? 'aucune'}</span>
                  <span className="pill-soft tiny">{<StaticText source={"Plan : "} />}{diagnostic.tenant?.plan ?? '—'}</span>
                  <span className="pill-soft tiny">{<StaticText source={"staff_role : "} />}{diagnostic.schema.hasStaffRole ? 'installé' : 'MANQUANT'}</span>
                  <span className="pill-soft tiny">{<StaticText source={"Cantine : "} />}{diagnostic.schema.canteenTables.length}{<StaticText source={"/3 tables"} />}</span>
                  {diagnostic.mail && (
                    <span className="pill-soft tiny">{<StaticText source={"E-mail : "} />}{diagnostic.mail.canDeliver ? 'opérationnel' : 'non délivré'}
                    </span>
                  )}
                </div>
                <div className="tiny muted">
                  {Object.entries(diagnostic.counts).map(([key, value]) => `${key} : ${value}`).join(' · ')}
                </div>
                {diagnostic.mail && !diagnostic.mail.canDeliver && (
                  <p className="tiny" style={{ color: 'var(--warning, #b45309)' }}>{<StaticText source={"E-mail non délivré ("} />}{diagnostic.mail.provider ?? 'aucun fournisseur'}) — {diagnostic.mail.advice}
                    {' '}En attendant : les identifiants s'affichent une fois dans Équipe, à transmettre par WhatsApp.
                  </p>
                )}
                {diagnostic.modules && (
                  <div className="tiny muted">{<StaticText source={"Modules actifs : "} />}{diagnostic.modules.filter((module) => module.enabled).map((module) => module.label).join(' · ') || 'aucun'}
                  </div>
                )}
                {diagnostic.schema.missingTables.length > 0 && (
                  <p className="small" style={{ color: 'var(--danger)' }}>{<StaticText source={"Tables manquantes : "} />}{diagnostic.schema.missingTables.join(', ')}{<StaticText source={" — un redéploiement les recrée au démarrage."} />}</p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}
