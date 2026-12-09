import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Copy, Download, History, KeyRound, LifeBuoy, LogOut, RefreshCw, ShieldCheck, ShieldOff, Smartphone,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { get, post, ApiError } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { Badge, Button, Card, Field, Input, Spinner } from './ui';
import { useToast } from './toast';

type MfaState = {
  enabled: boolean;
  enabledAt: string | null;
  recoveryLeft: number;
  method: string;
};

type LoginEvent = {
  status: string;
  method: string | null;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
};

/** Panneau « Sécurité avancée » : double authentification, codes de secours,
 *  révocation des sessions et historique des connexions. */
export function SecurityPanel() {
  const toast = useToast();
  const queryClient = useQueryClient();

  const mfaQuery = useQuery({
    queryKey: ['auth', 'mfa'],
    queryFn: () => get<MfaState>('/auth/mfa'),
    retry: false,
  });
  const loginsQuery = useQuery({
    queryKey: ['auth', 'logins'],
    queryFn: () => get<{ items: LoginEvent[] }>('/auth/logins'),
    retry: false,
  });

  const [setup, setSetup] = useState<{ secret: string; otpauth: string } | null>(null);
  const [enableCode, setEnableCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [disableForm, setDisableForm] = useState({ password: '', code: '' });
  const [showDisable, setShowDisable] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mfa = mfaQuery.data;

  const setupMutation = useMutation({
    mutationFn: () => post<{ secret: string; otpauth: string }>('/auth/mfa/setup'),
    onSuccess: (data) => { setSetup(data); setError(null); setEnableCode(''); },
    onError: (err: ApiError) => setError(err.message),
  });

  const enableMutation = useMutation({
    mutationFn: () => post<{ ok: boolean; recoveryCodes: string[] }>('/auth/mfa/enable', { code: enableCode.trim() }),
    onSuccess: (data) => {
      setRecoveryCodes(data.recoveryCodes);
      setSetup(null);
      setEnableCode('');
      setError(null);
      queryClient.invalidateQueries({ queryKey: ['auth', 'mfa'] });
      toast.success('Double authentification activée', 'Conservez vos codes de secours en lieu sûr.');
    },
    onError: (err: ApiError) => setError(err.message),
  });

  const disableMutation = useMutation({
    mutationFn: () => post<{ ok: boolean }>('/auth/mfa/disable', disableForm),
    onSuccess: () => {
      setShowDisable(false);
      setDisableForm({ password: '', code: '' });
      setRecoveryCodes(null);
      setError(null);
      queryClient.invalidateQueries({ queryKey: ['auth', 'mfa'] });
      toast.success('Double authentification désactivée', 'Votre compte est protégé par mot de passe uniquement.');
    },
    onError: (err: ApiError) => setError(err.message),
  });

  const recoveryMutation = useMutation({
    mutationFn: () => post<{ ok: boolean; recoveryCodes: string[] }>('/auth/mfa/recovery', { password: disableForm.password }),
    onSuccess: (data) => {
      setRecoveryCodes(data.recoveryCodes);
      setError(null);
      queryClient.invalidateQueries({ queryKey: ['auth', 'mfa'] });
      toast.success('Nouveaux codes de secours', 'Les anciens codes ne sont plus valables.');
    },
    onError: (err: ApiError) => setError(err.message),
  });

  const revokeMutation = useMutation({
    mutationFn: () => post<{ ok: boolean }>('/auth/sessions/revoke-all'),
    onSuccess: () => {
      setError(null);
      queryClient.invalidateQueries({ queryKey: ['auth', 'logins'] });
      toast.success('Sessions révoquées', 'Tous les autres appareils devront se reconnecter.');
    },
    onError: (err: ApiError) => setError(err.message),
  });

  function copyCodes() {
    if (!recoveryCodes) return;
    navigator.clipboard?.writeText(recoveryCodes.join('\n')).then(
      () => toast.success('Codes copiés', 'Collez-les dans votre gestionnaire de mots de passe.'),
      () => toast.info('Copie impossible', 'Sélectionnez les codes manuellement.'),
    );
  }

  function downloadCodes() {
    if (!recoveryCodes) return;
    const blob = new Blob([
      'School Net Academy — codes de secours (double authentification)\n',
      'Chaque code ne peut être utilisé qu\'une seule fois.\n\n',
      recoveryCodes.map((value, index) => `${index + 1}. ${value}`).join('\n'),
    ], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'codes-secours-school-net-academy.txt';
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Card>
      <div className="card-head">
        <div>
          <h3>Double authentification (2FA)</h3>
          <p className="card-sub">Un code temporaire en plus du mot de passe protège votre compte.</p>
        </div>
        {mfa && (mfa.enabled ? <Badge tone="success" dot>Active</Badge> : <Badge tone="neutral">Inactive</Badge>)}
      </div>

      <div className="card-body stack gap-16">
        {mfaQuery.isLoading && <div className="row gap-8 small muted"><Spinner size={14} /> Chargement de l'état…</div>}

        {mfa && !mfa.enabled && !setup && (
          <>
            <div className="row gap-12" style={{ alignItems: 'flex-start' }}>
              <span className="stat-icon" style={{ flex: 'none' }}><Smartphone size={17} /></span>
              <div>
                <div className="small strong">Application d'authentification</div>
                <p className="tiny muted mt-4" style={{ lineHeight: 1.7 }}>
                  Google Authenticator, Microsoft Authenticator, Authy, 1Password… Compatible TOTP (RFC 6238).
                  Scannez le QR code, puis validez avec le premier code affiché.
                </p>
              </div>
            </div>
            <div>
              <Button variant="primary" icon={ShieldCheck} loading={setupMutation.isPending} onClick={() => setupMutation.mutate()}>
                Activer la double authentification
              </Button>
            </div>
          </>
        )}

        {setup && (
          <div className="stack gap-16">
            <div className="row gap-16" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <div style={{ background: '#fff', padding: 12, border: '1px solid var(--line)', borderRadius: 12 }}>
                <QRCodeSVG value={setup.otpauth} size={148} level="M" />
              </div>
              <div className="grow" style={{ minWidth: 220 }}>
                <div className="small strong">1. Scannez ce QR code</div>
                <p className="tiny muted mt-4">Impossible de scanner ? Saisissez la clé manuellement :</p>
                <code className="tiny" style={{ display: 'block', padding: '8px 10px', background: 'var(--surface-2)', borderRadius: 8, marginTop: 6, wordBreak: 'break-all' }}>
                  {setup.secret}
                </code>
                <div className="tiny muted mt-8" style={{ lineHeight: 1.6 }}>
                  Toute personne possédant cette clé peut générer vos codes : ne la partagez jamais.
                </div>
              </div>
            </div>
            <Field label="2. Saisissez le code à 6 chiffres affiché par l'application" htmlFor="mfaCode">
              <Input
                id="mfaCode"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123 456"
                maxLength={8}
                value={enableCode}
                onChange={(event) => setEnableCode(event.target.value)}
              />
            </Field>
            <div className="row gap-8">
              <Button
                variant="primary"
                icon={ShieldCheck}
                loading={enableMutation.isPending}
                disabled={enableCode.trim().length < 6}
                onClick={() => enableMutation.mutate()}
              >
                Valider et activer
              </Button>
              <Button variant="ghost" onClick={() => { setSetup(null); setEnableCode(''); setError(null); }}>
                Annuler
              </Button>
            </div>
          </div>
        )}

        {mfa?.enabled && (
          <>
            <div className="row gap-12">
              <span className="stat-icon success" style={{ flex: 'none' }}><ShieldCheck size={17} /></span>
              <div className="grow">
                <div className="small strong">Compte protégé</div>
                <div className="tiny muted">
                  Méthode : {mfa.method} · activée le {formatDateTime(mfa.enabledAt)}
                </div>
              </div>
              <Badge tone={mfa.recoveryLeft > 0 ? 'success' : 'warning'}>
                {mfa.recoveryLeft} code{mfa.recoveryLeft > 1 ? 's' : ''} de secours
              </Badge>
            </div>

            {mfa.recoveryLeft === 0 && (
              <div className="tiny" style={{ color: '#a52f23', background: 'var(--danger-soft)', border: '1px solid #f6d5d1', borderRadius: 10, padding: '10px 12px' }}>
                Vous n'avez plus de code de secours : régénérez-en pour ne pas perdre l'accès en cas de perte du téléphone.
              </div>
            )}

            {!showDisable ? (
              <div className="row gap-8" style={{ flexWrap: 'wrap' }}>
                <Button variant="secondary" icon={LifeBuoy} onClick={() => setShowDisable(true)}>
                  Régénérer / désactiver
                </Button>
              </div>
            ) : (
              <div className="stack gap-12" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 14 }}>
                <div className="small strong">Confirmez votre identité</div>
                <div className="form-grid">
                  <Field label="Mot de passe actuel" htmlFor="secPass">
                    <Input
                      id="secPass"
                      type="password"
                      autoComplete="current-password"
                      value={disableForm.password}
                      onChange={(event) => setDisableForm({ ...disableForm, password: event.target.value })}
                    />
                  </Field>
                  <Field label="Code actuel (ou code de secours)" htmlFor="secCode">
                    <Input
                      id="secCode"
                      value={disableForm.code}
                      onChange={(event) => setDisableForm({ ...disableForm, code: event.target.value })}
                      placeholder="123 456"
                      maxLength={12}
                    />
                  </Field>
                </div>
                <div className="row gap-8" style={{ flexWrap: 'wrap' }}>
                  <Button
                    variant="secondary"
                    icon={RefreshCw}
                    loading={recoveryMutation.isPending}
                    disabled={disableForm.password.length === 0}
                    onClick={() => recoveryMutation.mutate()}
                  >
                    Régénérer les codes de secours
                  </Button>
                  <Button
                    variant="danger"
                    icon={ShieldOff}
                    loading={disableMutation.isPending}
                    disabled={disableForm.password.length === 0 || disableForm.code.trim().length < 6}
                    onClick={() => disableMutation.mutate()}
                  >
                    Désactiver la 2FA
                  </Button>
                  <Button variant="ghost" onClick={() => { setShowDisable(false); setDisableForm({ password: '', code: '' }); setError(null); }}>
                    Fermer
                  </Button>
                </div>
              </div>
            )}
          </>
        )}

        {error && <div className="error-text">{error}</div>}

        {recoveryCodes && (
          <div className="stack gap-12" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 14, background: 'var(--surface-2)' }}>
            <div className="row gap-8">
              <KeyRound size={15} style={{ color: 'var(--primary)' }} />
              <div className="small strong grow">Codes de secours — affichés une seule fois</div>
            </div>
            <div className="code-grid">
              {recoveryCodes.map((value) => (
                <code key={value} className="recovery-code">{value}</code>
              ))}
            </div>
            <div className="row gap-8" style={{ flexWrap: 'wrap' }}>
              <Button variant="secondary" size="sm" icon={Copy} onClick={copyCodes}>Copier</Button>
              <Button variant="secondary" size="sm" icon={Download} onClick={downloadCodes}>Télécharger</Button>
              <Button variant="ghost" size="sm" onClick={() => setRecoveryCodes(null)}>J'ai terminé</Button>
            </div>
            <p className="tiny muted" style={{ lineHeight: 1.6 }}>
              Conservez ces codes hors de votre téléphone (gestionnaire de mots de passe, coffre-fort).
              Chacun remplace le code à 6 chiffres une seule fois.
            </p>
          </div>
        )}
      </div>

      <div className="card-head" style={{ borderTop: '1px solid var(--line)', borderBottom: 'none' }}>
        <div>
          <h3>Sessions & appareils</h3>
          <p className="card-sub">Déconnectez tous les appareils si vous suspectez un accès non autorisé.</p>
        </div>
      </div>
      <div className="card-body stack gap-12">
        <div className="row gap-12" style={{ alignItems: 'center' }}>
          <span className="stat-icon" style={{ flex: 'none' }}><LogOut size={16} /></span>
          <div className="grow">
            <div className="small strong">Révoquer toutes les autres sessions</div>
            <div className="tiny muted">Votre session actuelle est conservée ; les autres jetons deviennent invalides.</div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            loading={revokeMutation.isPending}
            onClick={() => {
              if (window.confirm('Déconnecter tous les autres appareils de ce compte ?')) revokeMutation.mutate();
            }}
          >
            Révoquer
          </Button>
        </div>
      </div>

      <div className="card-head" style={{ borderTop: '1px solid var(--line)', borderBottom: 'none' }}>
        <div>
          <h3>Historique des connexions</h3>
          <p className="card-sub">Les 10 dernières tentatives sur votre compte.</p>
        </div>
      </div>
      <div className="card-body">
        {loginsQuery.isLoading && <div className="row gap-8 small muted"><Spinner size={14} /> Chargement…</div>}
        {loginsQuery.data?.items.length === 0 && (
          <div className="tiny muted row gap-8"><History size={14} /> Aucune connexion enregistrée pour le moment.</div>
        )}
        <div className="stack gap-8">
          {loginsQuery.data?.items.map((event, index) => (
            <div className="row gap-10" key={`${event.createdAt}-${index}`} style={{ alignItems: 'center' }}>
              <Badge tone={event.status === 'succes' ? 'success' : event.status === 'echec' ? 'danger' : 'neutral'} dot>
                {event.status === 'succes' ? 'Succès' : event.status === 'echec' ? 'Échec' : event.status}
              </Badge>
              <span className="tiny muted grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {event.method ?? 'mot de passe'} · {event.ip ?? 'IP inconnue'}
                {event.userAgent ? ` · ${event.userAgent.slice(0, 48)}` : ''}
              </span>
              <span className="tiny muted" style={{ whiteSpace: 'nowrap' }}>{formatDateTime(event.createdAt)}</span>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}
