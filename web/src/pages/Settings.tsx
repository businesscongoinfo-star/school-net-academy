import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, UserRound, ShieldCheck, Info, Save, KeyRound, Mail, Phone, BadgeCheck, GraduationCap,
  School, ExternalLink, MapPin, Bell, Download, Award, Database, HardDriveDownload, Loader2,
  CheckCircle2, RefreshCw,
} from 'lucide-react';
import { patch, post, put, get, ApiError } from '../lib/api';
import type { User } from '../lib/types';
import { useAuth } from '../lib/auth';
import { ROLE_LABEL } from '../lib/labels';
import { Avatar, Badge, Button, Card, Field, Input, PageHeader, Select, Tabs, Textarea } from '../components/ui';
import { SecurityPanel } from '../components/SecurityPanel';
import { NotificationsPanel } from '../components/NotificationsPanel';
import { SchoolBrandingCard } from '../components/school-branding';
import { InstallAppCard } from '../components/install-app';
import { useToast } from '../components/toast';
import { compressImage } from '../lib/image';
import { mergeContent, useSiteContent } from '../lib/content';

type Section = 'profil' | 'etablissement' | 'bulletin' | 'notifications' | 'donnees' | 'securite' | 'application' | 'apropos';
const SETTINGS_SECTIONS: Section[] = ['profil', 'etablissement', 'bulletin', 'notifications', 'donnees', 'securite', 'application', 'apropos'];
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
            <ArrowLeft size={15} /> Retour à la plateforme
          </Link>
        ) : undefined}
      />

      <div className="settings-grid">
        <Card className={`card-pad settings-profile-card${platformContext ? ' platform-profile-card' : ''}`}>
          {platformContext && (
            <div className="platform-settings-context">
              <span className="platform-settings-context-icon"><ShieldCheck size={16} /></span>
              <div><strong>Compte plateforme</strong><span>Préférences personnelles et sécurité</span></div>
            </div>
          )}
          <div className="stack" style={{ alignItems: 'center', textAlign: 'center', paddingBottom: 16 }}>
            <Avatar name={user.name} color={user.avatarColor} src={user.profilePhoto} size="lg" />
            <label className="small strong" style={{ marginTop: 8 }}>Changer ma photo
              <input type="file" accept="image/jpeg,image/png,image/webp" disabled={photoBusy} style={{ display: 'block', maxWidth: 220, marginTop: 6 }} onChange={(event) => { void updatePhoto(event.target.files?.[0]); event.target.value = ''; }} />
            </label>
            {user.profilePhoto && <Button size="sm" variant="ghost" disabled={photoBusy} onClick={() => void updatePhoto(undefined, true)}>Retirer ma photo</Button>}
            <div className="strong mt-8">{user.name}</div>
            <Badge tone="primary">
              {platformContext
                ? PLATFORM_SETTINGS_ROLE[user.platformRole ?? ''] ?? 'Équipe plateforme'
                : ROLE_LABEL[user.role]}
            </Badge>
            <div className="tiny muted">{user.email}</div>
          </div>
          <div className="settings-nav">
            <button className={section === 'profil' ? 'active' : ''} onClick={() => setSection('profil')}>
              <UserRound size={15} /> Mon profil
            </button>
            {isSchoolAdmin && (
              <button className={section === 'etablissement' ? 'active' : ''} onClick={() => setSection('etablissement')}>
                <School size={15} /> Établissement
              </button>
            )}
            {isSchoolAdmin && (
              <button className={section === 'bulletin' ? 'active' : ''} onClick={() => setSection('bulletin')}>
                <Award size={15} /> Bulletin
              </button>
            )}
            {isSchoolAdmin && (
              <button className={section === 'notifications' ? 'active' : ''} onClick={() => setSection('notifications')}>
                <Bell size={15} /> Notifications
              </button>
            )}
            {isSchoolAdmin && (
              <button className={section === 'donnees' ? 'active' : ''} onClick={() => setSection('donnees')}>
                <Database size={15} /> Données &amp; sauvegardes
              </button>
            )}
            <button className={section === 'securite' ? 'active' : ''} onClick={() => setSection('securite')}>
              <ShieldCheck size={15} /> Sécurité
            </button>
            <button className={section === 'application' ? 'active' : ''} onClick={() => setSection('application')}>
              <Download size={15} /> Application
            </button>
            <button className={section === 'apropos' ? 'active' : ''} onClick={() => setSection('apropos')}>
              <Info size={15} /> À propos
            </button>
          </div>
        </Card>

        {section === 'donnees' && isSchoolAdmin && <DataPanel />}

        {section === 'profil' && (
          <Card>
            <div className="card-head">
              <div>
                <h3>Informations personnelles</h3>
                <p className="card-sub">Ces informations apparaissent dans la plateforme.</p>
              </div>
            </div>
            <div className="card-body">
              <div className="form-grid">
                <Field label={__snaT("Nom complet")} htmlFor="pName">
                  <Input id="pName" value={profile.name} onChange={(event) => setProfile({ ...profile, name: event.target.value })} />
                </Field>
                <Field label="Fonction" htmlFor="pTitle">
                  <Input id="pTitle" value={profile.title} onChange={(event) => setProfile({ ...profile, title: event.target.value })} placeholder="Directrice générale" />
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
                <Button variant="primary" icon={Save} loading={profileMutation.isPending} onClick={() => profileMutation.mutate(profile)}>
                  Enregistrer
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => setProfile({
                    name: user.name, email: user.email, phone: user.phone ?? '', title: user.title ?? '',
                  })}
                >
                  Réinitialiser
                </Button>
              </div>
            </div>
            <div className="card-head" style={{ borderTop: '1px solid var(--line)', borderBottom: 'none' }}>
              <h3>Rôle & accès</h3>
            </div>
            <div className="card-body">
              <div className="row gap-12" style={{ alignItems: 'flex-start' }}>
                <span className="stat-icon info" style={{ flex: 'none' }}><BadgeCheck size={18} /></span>
                <div>
                  <div className="strong">{ROLE_LABEL[user.role]}</div>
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
                <p className="card-sub">Choisissez un mot de passe d'au moins 8 caractères.</p>
              </div>
            </div>
            <div className="card-body">
              <div className="form-grid">
                <Field label="Mot de passe actuel" htmlFor="curPass" className="span-2">
                  <Input id="curPass" type="password" autoComplete="current-password" value={passwords.currentPassword} onChange={(event) => setPasswords({ ...passwords, currentPassword: event.target.value })} />
                </Field>
                <Field label={__snaT("Nouveau mot de passe")} htmlFor="newPass">
                  <Input id="newPass" type="password" autoComplete="new-password" value={passwords.newPassword} onChange={(event) => setPasswords({ ...passwords, newPassword: event.target.value })} />
                </Field>
                <Field label="Confirmation" htmlFor="confPass">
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
                >
                  Mettre à jour le mot de passe
                </Button>
              </div>
            </div>
            <div className="card-head" style={{ borderTop: '1px solid var(--line)', borderBottom: 'none' }}>
              <h3>Session</h3>
            </div>
            <div className="card-body">
              <div className="row gap-12">
                <span className="stat-icon" style={{ flex: 'none' }}><Mail size={17} /></span>
                <div className="grow">
                  <div className="small strong">Connecté en tant que {user.email}</div>
                  <div className="tiny muted">Session sécurisée · expiration automatique après 30 jours</div>
                </div>
                <Badge tone="success" dot>Active</Badge>
              </div>
            </div>
          </Card>

          <SecurityPanel />
          </div>
        )}

        {section === 'bulletin' && isSchoolAdmin && <ReportModelCard />}

        {section === 'notifications' && isSchoolAdmin && <NotificationsPanel />}

        {section === 'application' && (
          <div className="stack gap-16">
            <InstallAppCard />
            <Card className="card-pad">
              <h3 style={{ fontSize: 15 }}>Ce que l’installation apporte</h3>
              <p className="small muted" style={{ marginTop: 6, lineHeight: 1.7 }}>
                School Net Academy devient une application à part entière : icône sur l’écran d’accueil ou le
                bureau, ouverture en plein écran, démarrage plus rapide et consultation des dernières pages
                même avec un réseau instable. Les données restent identiques à celles du site : rien à
                réinstaller quand l’équipe met à jour la plateforme.
              </p>
              <div className="grid grid-3 mt-16">
                <div className="tag-block"><strong>{__snaT("Téléphone")}</strong><span className="tiny muted">Android et iPhone</span></div>
                <div className="tag-block"><strong>Tablette</strong><span className="tiny muted">iPad, Android</span></div>
                <div className="tag-block"><strong>Ordinateur</strong><span className="tiny muted">Windows, macOS, Linux</span></div>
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
                  <h3 style={{ fontSize: 16 }}>School Net Academy</h3>
                  <p className="small muted">Plateforme de gestion scolaire · Brazzaville, République du Congo</p>
                </div>
              </div>
              <p className="small muted mt-16" style={{ lineHeight: 1.7 }}>
                School Net Academy centralise les inscriptions, la scolarité, les paiements, les résultats,
                les cours en ligne et la communication entre l'école, les parents, les enseignants et les élèves.
                Chaque profil dispose d'un accès adapté à ses responsabilités.
              </p>
            </Card>

            <InstallAppCard />

            <Card className="card-pad">
              <div className="row gap-8" style={{ marginBottom: 10 }}>
                <Phone size={15} style={{ color: 'var(--primary)' }} />
                <h3 style={{ fontSize: 14.5 }}>{__snaT("Support")}</h3>
              </div>
              <div className="small muted" style={{ lineHeight: 1.8 }}>
                {siteContent.secretariat.phone && <div>Secrétariat : <a href={`tel:${siteContent.secretariat.phone.replace(/[^+\d]/g, '')}`}>{siteContent.secretariat.phone}</a></div>}
                {siteContent.secretariat.email && <div>E-mail : <a href={`mailto:${siteContent.secretariat.email}`}>{siteContent.secretariat.email}</a></div>}
                {siteContent.secretariat.hours && <div>Horaires : {siteContent.secretariat.hours}</div>}
                {site.isError && <div role="status">Coordonnées par défaut affichées. Réessayez plus tard pour vérifier leur mise à jour.</div>}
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
    scale: number; passing: number; periodLabel: string; periods: number; from: 'pays' | 'établissement';
  };
  settings: { country_code: string | null; scale: number; period_label: string | null; periods: number; ministry: string | null; division: string | null } | null;
  countries: { code: string; country: string; ministry: string; scale: number; periodLabel: string; periods: number }[];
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
    countryCode: '', scale: '20', periodLabel: '', periods: '3', ministry: '', division: '',
  });

  useEffect(() => {
    if (!data) return;
    setForm({
      countryCode: data.settings?.country_code ?? data.profile.code,
      scale: String(data.settings?.scale ?? data.profile.scale),
      periodLabel: data.settings?.period_label ?? data.profile.periodLabel,
      periods: String(data.settings?.periods ?? data.profile.periods),
      ministry: data.settings?.ministry ?? data.profile.ministry,
      division: data.settings?.division ?? data.profile.division,
    });
  }, [data]);

  const save = useMutation({
    mutationFn: () => put<{ ok: boolean }>('/school/report-profile', {
      countryCode: form.countryCode || null,
      scale: Number(form.scale) as 10 | 20 | 100,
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
    setForm((current) => ({
      ...current,
      countryCode: code,
      scale: model ? String(model.scale) : current.scale,
      periodLabel: model?.periodLabel ?? current.periodLabel,
      periods: model ? String(model.periods) : current.periods,
      ministry: model?.ministry ?? current.ministry,
    }));
  };

  if (isLoading) return <Card className="card-pad"><div className="skeleton" style={{ height: 180 }} /></Card>;

  return (
    <Card>
      <div className="card-head">
        <div>
          <h3>Modèle du bulletin</h3>
          <p className="small muted">
            En-tête officiel, échelle de notation et découpage de l’année : le bulletin imprimé suit les usages
            du pays de l’établissement.
          </p>
        </div>
        <Badge tone="primary">{data?.profile.country ?? '—'} · /{data?.profile.scale}</Badge>
      </div>
      <div className="card-body stack gap-14">
        <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: '1.2fr 1fr 1fr', gap: 14 }}>
          <Field label="Pays du modèle">
            <Select value={form.countryCode} onChange={(event) => applyCountry(event.target.value)}>
              {(data?.countries ?? []).map((entry) => (
                <option key={entry.code} value={entry.code}>{entry.country}</option>
              ))}
            </Select>
          </Field>
          <Field label="Notation">
            <Select value={form.scale} onChange={(event) => setForm({ ...form, scale: event.target.value })}>
              <option value="20">Sur 20</option>
              <option value="10">Sur 10</option>
              <option value="100">Sur 100</option>
            </Select>
          </Field>
          <Field label="Libellé de la période">
            <Input value={form.periodLabel} onChange={(event) => setForm({ ...form, periodLabel: event.target.value })} placeholder="Trimestre, Semestre, Période…" maxLength={24} />
          </Field>
        </div>

        <Field label="En-tête officiel (ministère)" hint="Imprimé en haut du bulletin, juste au-dessus du nom de l’établissement.">
          <Input value={form.ministry} onChange={(event) => setForm({ ...form, ministry: event.target.value })} maxLength={220} />
        </Field>
        <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: '1fr 140px', gap: 14 }}>
          <Field label="Direction / division de rattachement" hint="Facultatif : direction départementale, division provinciale…">
            <Input value={form.division} onChange={(event) => setForm({ ...form, division: event.target.value })} maxLength={160} />
          </Field>
          <Field label="Périodes par an">
            <Select value={form.periods} onChange={(event) => setForm({ ...form, periods: event.target.value })}>
              {['2', '3', '4', '5', '6'].map((value) => <option key={value} value={value}>{value}</option>)}
            </Select>
          </Field>
        </div>

        <div className="row gap-10 wrap">
          <Button variant="primary" icon={Save} loading={save.isPending} onClick={() => save.mutate()}>
            Enregistrer le modèle
          </Button>
          <span className="small muted">
            Seuil de réussite : <strong>{data?.profile.passing}</strong> / {data?.profile.scale} · source actuelle :{' '}
            {data?.profile.from === 'établissement' ? 'réglage de l’établissement' : 'modèle du pays'}
          </span>
        </div>
      </div>
    </Card>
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
          <h3>Fiche publique de l’établissement</h3>
          <p className="card-sub">
            Ces informations apparaissent dans l’annuaire « Écoles &amp; universités » où les familles
            déposent leurs demandes d’inscription.
          </p>
        </div>
        <Link to={`/ecoles/${form.id}`} target="_blank" className="btn btn-secondary">
          <ExternalLink size={14} /> Voir ma fiche
        </Link>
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
              placeholder="Ex. Brazzaville"
            />
          </Field>
          <Field label="Téléphone public">
            <Input value={form.phone ?? ''} onChange={(event) => setForm({ ...form, phone: event.target.value })} placeholder="+242 06 000 00 00" />
          </Field>
          <Field label="E-mail public">
            <Input type="email" value={form.email ?? ''} onChange={(event) => setForm({ ...form, email: event.target.value })} />
          </Field>
        </div>

        <Field label="Présentation" hint="Quelques lignes sur l’établissement, ses niveaux et ses atouts.">
          <Textarea
            rows={3}
            value={form.presentation ?? ''}
            onChange={(event) => setForm({ ...form, presentation: event.target.value })}
            placeholder="Ex. École primaire et collège, 480 élèves, classes à effectif réduit, cantine et transport scolaire."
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
              <strong>Apparaître dans l’annuaire public.</strong>{' '}
              Les familles peuvent trouver l’établissement et voir sa fiche.
            </span>
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={form.admissionsOpen}
              onChange={(event) => setForm({ ...form, admissionsOpen: event.target.checked })}
            />
            <span>
              <strong>Recevoir les demandes d’inscription en ligne.</strong>{' '}
              Chaque demande arrive dans Inscriptions, où vous l’acceptez ou la refusez.
            </span>
          </label>
        </div>

        <div className="divider" />

        <div>
          <h3 style={{ fontSize: 14.5, marginBottom: 4 }}>Frais de test d’admission</h3>
          <p className="small muted" style={{ marginBottom: 12 }}>
            Si votre établissement organise un test ou un entretien payant, indiquez le montant : la
            famille le voit sur la fiche et peut le régler par Mobile Money ou sur place. Laissez 0 si
            aucun frais n’est demandé.
          </p>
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
            <Field label="Précision affichée aux familles">
              <Input
                value={form.testFeeNote ?? ''}
                onChange={(event) => setForm({ ...form, testFeeNote: event.target.value })}
                placeholder="Ex. Test de niveau le samedi matin, à régler avant l’entretien."
              />
            </Field>
          </div>
        </div>

        <div className="callout">
          <MapPin size={16} />
          <div>
            <strong>Ce que voient les familles</strong>
            <p className="small">
              Le nom, la ville, le pays, le type d’établissement, la présentation, les effectifs agrégés
              et vos coordonnées publiques. Jamais les données des élèves, des notes ou des paiements.
            </p>
          </div>
        </div>

        <div className="row gap-8">
          <Button variant="primary" icon={Save} loading={save.isPending} onClick={() => save.mutate(form)}>
            Enregistrer la fiche
          </Button>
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
  changed: { key: string; label: string; before: number; after: number }[];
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
          <h3>Données &amp; sauvegardes</h3>
          <p className="card-sub">Vos données sont enregistrées automatiquement à chaque modification.</p>
        </div>
        <Button variant="ghost" icon={status.isFetching ? Loader2 : Database} onClick={() => status.refetch()}>
          Actualiser
        </Button>
      </div>
      <div className="card-body stack">
        <div className="callout">
          <HardDriveDownload size={16} />
          <div>
            <strong>Enregistrement automatique, sans effacement</strong>
            <p className="small">
              Chaque saisie (élève, classe, note, présence, paiement) est sauvegardée immédiatement.
              La plateforme conserve {status.data?.backups.copies ?? 10} copies de secours
              ({status.data?.backups.retention ?? 'les dernières versions publiées'}). Aucune donnée
              scolaire n'est supprimée automatiquement : seule une action de votre part peut retirer
              une fiche.
            </p>
          </div>
        </div>

        <div className="form-grid">
          <Field label="Dernière sauvegarde">
            <div className="strong">{saved ?? '—'} </div>
            <div className="tiny muted">
              {status.data?.mode === 'supabase' ? 'Stockage Supabase' : 'Stockage local'}
              {status.data?.pending ? ' · enregistrement en cours…' : ' · à jour'}
            </div>
          </Field>
          <Field label="Effectifs enregistrés">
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
              <strong>Dernier incident d'enregistrement</strong>
              <p className="small">{status.data.lastError}</p>
            </div>
          </div>
        )}

        <div className="row gap-8" style={{ flexWrap: 'wrap' }}>
          <Button variant="primary" icon={Download} loading={busy === 'backup'} onClick={() => download('backup')}>
            Télécharger la sauvegarde complète
          </Button>
          <Button variant="ghost" icon={Download} loading={busy === 'students'} onClick={() => download('students')}>
            Exporter les élèves (CSV)
          </Button>
        </div>
        <p className="tiny muted">
          La sauvegarde contient uniquement les données de votre établissement : fiches, notes, paiements,
          présences, emploi du temps et bibliothèque.
        </p>

        <div className="callout" style={{ borderColor: 'var(--primary, #0f766e)' }}>
          <Database size={16} />
          <div className="grow">
            <strong>Mes données sont-elles vraiment enregistrées ?</strong>
            <p className="small">
              Contrôlez-le vous-même : l'application compare ce que vous voyez avec l'instantané
              publié sur le serveur. Un enregistrement n'est confirmé qu'une fois publié.
            </p>
            <div className="row gap-8" style={{ marginTop: 8, flexWrap: 'wrap' }}>
              <Button variant="ghost" icon={ShieldCheck} loading={busy === 'proof'} onClick={() => runProof('check')}>
                Vérifier l'enregistrement
              </Button>
              <Button variant="ghost" icon={RefreshCw} loading={busy === 'reload'} onClick={() => runProof('reload')}>
                Recharger depuis le serveur et comparer
              </Button>
            </div>
            {proofError && <p className="small" style={{ color: 'var(--danger)', marginTop: 8 }}>{proofError}</p>}
            {proof && (
              <div className="stack" style={{ marginTop: 12 }}>
                <div className="row gap-6" style={{ flexWrap: 'wrap' }}>
                  <span className="pill-soft tiny">{proof.published ? 'Publié sur le serveur' : 'En attente de publication'}</span>
                  <span className="pill-soft tiny">Stockage : {proof.mode}</span>
                  {proof.savedAt && (
                    <span className="pill-soft tiny">
                      Dernière publication : {new Date(proof.savedAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'medium' })}
                    </span>
                  )}
                  <span className="pill-soft tiny">Total de lignes : {proof.total}</span>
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
                      <p className="tiny muted">
                        Instantané serveur du {new Date(reloadCheck.savedAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'medium' })}
                        {' · '}{reloadCheck.total} lignes
                      </p>
                    )}
                  </div>
                </div>
                {reloadCheck.changed.length > 0 && (
                  <p className="tiny muted">
                    {reloadCheck.changed.map((row) => `${row.label} : ${row.before} → ${row.after}`).join(' · ')}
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
              <Button variant="ghost" icon={Database} loading={busy === 'diagnostic'} onClick={runDiagnostic}>
                Lancer le diagnostic
              </Button>
            </div>
            {diagnosticError && <p className="small" style={{ color: 'var(--danger)', marginTop: 8 }}>{diagnosticError}</p>}
            {diagnostic && (
              <div className="stack" style={{ marginTop: 12 }}>
                <div className="row gap-6" style={{ flexWrap: 'wrap' }}>
                  <span className="pill-soft tiny">Build : {diagnostic.build ?? '—'}</span>
                  <span className="pill-soft tiny">Rôle : {diagnostic.user.role}{diagnostic.user.staffRole ? ` (${diagnostic.user.staffRole})` : ''}</span>
                  <span className="pill-soft tiny">École : {diagnostic.tenant?.name ?? 'aucune'}</span>
                  <span className="pill-soft tiny">Plan : {diagnostic.tenant?.plan ?? '—'}</span>
                  <span className="pill-soft tiny">staff_role : {diagnostic.schema.hasStaffRole ? 'installé' : 'MANQUANT'}</span>
                  <span className="pill-soft tiny">Cantine : {diagnostic.schema.canteenTables.length}/3 tables</span>
                  {diagnostic.mail && (
                    <span className="pill-soft tiny">
                      E-mail : {diagnostic.mail.canDeliver ? 'opérationnel' : 'non délivré'}
                    </span>
                  )}
                </div>
                <div className="tiny muted">
                  {Object.entries(diagnostic.counts).map(([key, value]) => `${key} : ${value}`).join(' · ')}
                </div>
                {diagnostic.mail && !diagnostic.mail.canDeliver && (
                  <p className="tiny" style={{ color: 'var(--warning, #b45309)' }}>
                    E-mail non délivré ({diagnostic.mail.provider ?? 'aucun fournisseur'}) — {diagnostic.mail.advice}
                    {' '}En attendant : les identifiants s'affichent une fois dans Équipe, à transmettre par WhatsApp.
                  </p>
                )}
                {diagnostic.modules && (
                  <div className="tiny muted">
                    Modules actifs : {diagnostic.modules.filter((module) => module.enabled).map((module) => module.label).join(' · ') || 'aucun'}
                  </div>
                )}
                {diagnostic.schema.missingTables.length > 0 && (
                  <p className="small" style={{ color: 'var(--danger)' }}>
                    Tables manquantes : {diagnostic.schema.missingTables.join(', ')} — un redéploiement les recrée au démarrage.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}
