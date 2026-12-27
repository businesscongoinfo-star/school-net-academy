import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { ApiError, post } from '../lib/api';
import { Button, Field, Input } from '../components/ui';
import { Logo } from '../components/logo';
import { COUNTRIES, countryByCode, DEFAULT_COUNTRY } from '../lib/countries';
import { StaticText } from '../components/static-text';
import { useLanguage, translate } from '../lib/language';

/**
 * Espace de démonstration propre à un établissement : données d'exemple, accès
 * limité dans le temps, sans e-mail réel et sans paiement. Le formulaire ne
 * demande aucun moyen de paiement.
 */
export function Demo() {
  const language = useLanguage();
  const [schoolName, setSchoolName] = useState('');
  const [countryCode, setCountryCode] = useState(DEFAULT_COUNTRY);
  const [adminName, setAdminName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [website, setWebsite] = useState(''); // champ piège, masqué
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [created, setCreated] = useState<{ email: string; expiresAt: string } | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setPending(true);
    const country = countryByCode(countryCode);
    try {
      const result = await post<{ ok: boolean; email?: string; expiresAt?: string }>('/platform/sandbox', {
        schoolName,
        country: country.name,
        countryCode,
        currency: country.currency,
        adminName,
        email,
        password,
        website,
      });
      setCreated({ email: result.email ?? email, expiresAt: result.expiresAt ?? '' });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : translate(language, 'La démonstration n’a pas pu être créée. Réessayez.'));
    } finally {
      setPending(false);
    }
  }

  if (created) {
    const expires = created.expiresAt
      ? new Date(created.expiresAt).toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' })
      : null;
    return (
      <main className="signup-main demo-page demo-done" style={{ maxWidth: 560, margin: '48px auto', padding: 24 }}>
        <Logo />
        <CheckCircle2 size={36} aria-hidden />
        <h1><StaticText source="Votre espace de démonstration est prêt" /></h1>
        <p>
          <StaticText source="Connectez-vous avec {email} et le mot de passe que vous venez de choisir." values={{ email: created.email }} />
        </p>
        {expires && (
          <p>
            <StaticText source="Cet espace reste ouvert jusqu’au {date}. Aucun paiement n’est demandé et aucun e-mail réel n’est envoyé." values={{ date: expires }} />
          </p>
        )}
        <p><Link to="/connexion"><StaticText source="Se connecter" /></Link></p>
      </main>
    );
  }

  return (
    <main className="signup-main demo-page" style={{ maxWidth: 560, margin: '48px auto', padding: 24 }}>
      <Logo />
      <h1><StaticText source="Essayer School Net Academy" /></h1>
      <p>
        <StaticText source="Créez un espace de démonstration pour votre établissement et travaillez-y avec des données d’exemple. Il est isolé, reste ouvert 14 jours, et ne demande ni paiement ni e-mail réel." />
      </p>
      <form onSubmit={submit} noValidate>
        <Field label={<StaticText source="Nom de l’établissement" />} required htmlFor="demo-school">
          <Input id="demo-school" value={schoolName} onChange={(e) => setSchoolName(e.target.value)} required maxLength={120} />
        </Field>
        <Field label={<StaticText source="Pays" />} htmlFor="demo-country">
          <select id="demo-country" className="input" value={countryCode} onChange={(e) => setCountryCode(e.target.value)}>
            {COUNTRIES.map((country) => <option key={country.code} value={country.code}>{country.name}</option>)}
          </select>
        </Field>
        <Field label={<StaticText source="Votre nom" />} required htmlFor="demo-name">
          <Input id="demo-name" value={adminName} onChange={(e) => setAdminName(e.target.value)} required maxLength={80} />
        </Field>
        <Field label={<StaticText source="Adresse e-mail" />} required htmlFor="demo-email">
          <Input id="demo-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={160} autoComplete="email" />
        </Field>
        <Field label={<StaticText source="Mot de passe (8 caractères minimum)" />} required htmlFor="demo-password">
          <Input id="demo-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} maxLength={200} autoComplete="new-password" />
        </Field>
        <div aria-hidden style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
          <label htmlFor="demo-website"><StaticText source="Site web" /></label>
          <input id="demo-website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
        </div>
        {error && <p role="alert" className="error">{error}</p>}
        <Button type="submit" variant="primary" block loading={pending}>
          <StaticText source="Créer ma démonstration" />
        </Button>
      </form>
    </main>
  );
}

export default Demo;
