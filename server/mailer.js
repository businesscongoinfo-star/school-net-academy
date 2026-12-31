/**
 * Service e-mail : envoi réel via Resend ou SMTP (Gmail, Brevo, Mailjet…),
 * journalisation dans `email_outbox` et gabarits aux couleurs de School Net Academy.
 *
 * Sans fournisseur configuré, les messages non sensibles restent en file
 * (« en_attente »). Les identifiants et liens secrets sont écartés plutôt que
 * conservés sans protection, et doivent être régénérés après configuration.
 */
import { createHash } from 'node:crypto';
import { all, get, run, now, uid } from './db.js';
import { mailConfig, mailReady, mailProviderCandidates } from './settings.js';
import { tenantFeatureEnabled } from './tenant-features.js';
import { beginWrite } from './persist.js';
import { supportContact } from './content.js';
import { publicAppUrl } from './env.js';

const BRAND = {
  name: 'School Net Academy',
  color: '#0f766e',
  site: publicAppUrl(),
};

export const escapeHtml = (value = '') => String(value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Gabarit HTML commun (compatible clients mail : tables + styles en ligne). */
export function renderEmail({ title, preheader = '', intro, blocks = [], cta, secondaryCta, footnote, footnoteHtml }) {
  const contactEmail = supportContact().email;
  const blocksHtml = blocks.map((block) => {
    if (block.list) {
      return `<ul style="margin:0 0 18px;padding-left:20px;color:#334155;font-size:15px;line-height:1.7">${
        block.list.map((item) => `<li style="margin-bottom:6px">${escapeHtml(item)}</li>`).join('')}</ul>`;
    }
    // `html` est réservé au contenu HTML explicitement construit et échappé par l'appelant.
    return `<p style="margin:0 0 16px;color:#334155;font-size:15px;line-height:1.7">${block.html ?? escapeHtml(block.text ?? '')}</p>`;
  }).join('');
  const renderedFootnote = footnoteHtml ?? (footnote ? escapeHtml(footnote) : '');

  const ctaHtml = cta?.url
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 12px">
         <tr><td style="border-radius:10px;background:${BRAND.color}">
           <a href="${escapeHtml(cta.url)}" style="display:inline-block;padding:13px 26px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px">${escapeHtml(cta.label)}</a>
         </td></tr>
       </table>${cta.fallbackUrl ? `<p style="margin:0 0 18px;color:#64748b;font-size:12px;line-height:1.6;word-break:break-all">Lien direct : <a href="${escapeHtml(cta.fallbackUrl)}" style="color:${BRAND.color}">${escapeHtml(cta.fallbackUrl)}</a></p>` : ''}`
    : '';
  const secondaryCtaHtml = secondaryCta?.url
    ? `<p style="margin:0 0 22px;font-size:13px;line-height:1.6"><a href="${escapeHtml(secondaryCta.url)}" style="color:${BRAND.color};font-weight:600;text-decoration:underline">${escapeHtml(secondaryCta.label)}</a></p>`
    : '';

  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:28px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0">
        <tr><td style="background:${BRAND.color};padding:22px 28px">
          <span style="color:#ffffff;font-size:17px;font-weight:700;letter-spacing:-0.01em">School Net <span style="color:#99f6e4">Academy</span></span>
        </td></tr>
        <tr><td style="padding:28px">
          <h1 style="margin:0 0 14px;color:#0f172a;font-size:22px;line-height:1.3">${escapeHtml(title)}</h1>
          ${intro ? `<p style="margin:0 0 18px;color:#334155;font-size:15px;line-height:1.7">${escapeHtml(intro)}</p>` : ''}
          ${blocksHtml}
          ${ctaHtml}
          ${secondaryCtaHtml}
          ${renderedFootnote ? `<p style="margin:0;padding-top:16px;border-top:1px solid #e2e8f0;color:#64748b;font-size:12px;line-height:1.6">${renderedFootnote}</p>` : ''}
        </td></tr>
        <tr><td style="background:#f8fafc;padding:16px 28px;border-top:1px solid #e2e8f0">
          <p style="margin:0;color:#64748b;font-size:12px;line-height:1.6">
            ${BRAND.name} — gestion scolaire et universitaire.<br>
            Besoin d'aide ? Répondez à cet e-mail.${contactEmail ? ` Vous pouvez aussi écrire à <a href="mailto:${escapeHtml(contactEmail)}" style="color:${BRAND.color}">${escapeHtml(contactEmail)}</a>.` : ''}
          </p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

export function mailerStatus() {
  const config = mailConfig();
  const counts = get(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN status = 'envoye' THEN 1 ELSE 0 END) AS envoyes,
            SUM(CASE WHEN status = 'en_attente' THEN 1 ELSE 0 END) AS en_attente,
            SUM(CASE WHEN status = 'echec' THEN 1 ELSE 0 END) AS echecs
       FROM email_outbox`,
  ) ?? {};
  const lastError = get(
    "SELECT error, created_at FROM email_outbox WHERE error IS NOT NULL ORDER BY created_at DESC LIMIT 1",
  );
  const lastSent = get(
    "SELECT sent_at FROM email_outbox WHERE status = 'envoye' ORDER BY sent_at DESC LIMIT 1",
  );
  const fallbackSent = get(
    "SELECT COUNT(*) AS total FROM email_outbox WHERE provider = 'resend-fallback'",
  );
  return {
    configured: mailReady(),
    provider: config.provider || null,
    availableProviders: mailProviderCandidates(config, { allowRelayFailover: true }),
    quotaFallbackProvider: config.quotaFallbackProvider ?? 'none',
    quotaFallbackFrom: config.quotaFallbackFrom ?? config.from,
    from: config.from,
    fromValid: config.fromValid !== false,
    fallbackFrom: config.fallbackFrom ?? null,
    fallbackUsed: Number(fallbackSent?.total ?? 0),
    smtpConfigured: Boolean(config.smtp?.host && config.smtp?.user && config.smtp?.pass),
    relayConfigured: Boolean(config.relayUrl),
    relayUrl: config.relayUrl || null,
    brevoConfigured: Boolean(config.brevoApiKey),
    replyTo: config.replyTo,
    lastSentAt: lastSent?.sent_at ?? null,
    lastError: lastError ? { message: String(lastError.error).slice(0, 300), at: lastError.created_at } : null,
    counts: {
      total: counts.total ?? 0,
      sent: counts.envoyes ?? 0,
      pending: counts.en_attente ?? 0,
      failed: counts.echecs ?? 0,
    },
  };
}

/**
 * Résumé d'acheminement pour les écrans métier (Équipe, Paramètres).
 *
 * Sur le terrain, l'e-mail est le canal le plus fragile : domaine non vérifié,
 * quota du fournisseur, adresse d'école inexistante… Aucun parcours ne doit en
 * dépendre. Ce résumé dit si un message peut réellement partir, et sinon quel
 * canal utiliser à la place (WhatsApp, remise en main propre).
 */
export function mailDeliverySummary() {
  const status = mailerStatus();
  const config = mailConfig();
  const lastError = status.lastError?.message ?? null;
  const advice = lastError ? explainMailError(lastError) : '';
  const failureIsNewest = Boolean(lastError && (!status.lastSentAt
    || Date.parse(status.lastError?.at ?? '') > Date.parse(status.lastSentAt)));
  const blocked = failureIsNewest
    && /403|401|not verified|testing emails|validation_error|domain|domaine|no such|quota/i.test(lastError ?? '');
  const canDeliver = Boolean(status.configured) && !blocked;
  return {
    configured: Boolean(status.configured),
    provider: status.provider ?? null,
    from: config.from ?? null,
    lastError: lastError ? lastError.slice(0, 200) : null,
    advice,
    canDeliver,
    shareChannel: canDeliver ? 'email' : 'whatsapp',
    pending: status.counts?.pending ?? 0,
    failed: status.counts?.failed ?? 0,
  };
}

/* ------------------- Vérification de la connexion ------------------------ */

/** Traduit une erreur SMTP brute en message compréhensible et actionnable. */
export function explainSmtpError(error) {
  const text = String(error?.message ?? error);
  if (/535|534|Invalid login|Username and Password not accepted|EAUTH|authentication/i.test(text)) {
    return "Identifiant ou mot de passe refusé. Pour Gmail, utilisez un « mot de passe d'application » "
      + "de 16 caractères (validation en deux étapes activée), et non le mot de passe du compte ; "
      + "l'utilisateur doit être l'adresse Gmail complète.";
  }
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(text)) {
    return "Serveur introuvable : vérifiez le nom d'hôte (smtp.gmail.com pour Gmail).";
  }
  if (/ETIMEDOUT|ECONNREFUSED|ESOCKET|ECONNRESET|Connection closed|timeout/i.test(text)) {
    return "Connexion impossible : vérifiez le port (587 en STARTTLS, 465 en TLS direct) et que le "
      + "réseau autorise le SMTP sortant.";
  }
  if (/certificate|self.signed|SSL|TLS/i.test(text)) {
    return "Erreur de chiffrement : essayez le port 465 (TLS direct) ou 587 (STARTTLS).";
  }
  if (/550|553|sender|from/i.test(text)) {
    return "Le relais refuse l'adresse d'expédition : elle doit correspondre au compte utilisé "
      + "(ou à une adresse vérifiée chez le fournisseur).";
  }
  return text.slice(0, 200);
}

/**
 * Vérifie les identifiants sans envoyer de message : `transport.verify()` ouvre
 * la connexion et s'authentifie. C'est le moyen le plus rapide de savoir si le
 * mot de passe d'application est le bon avant d'écrire aux familles.
 */
async function verifyMailProvider(config, provider, started) {
  if (provider === 'relay') {
    if (!config.relayUrl) {
      return { ok: false, provider: 'relay', error: "Renseignez l'adresse du relais e-mail (URL HTTPS).", latencyMs: 0 };
    }
    const testRecipient = config.replyTo || supportContact().email;
    if (!testRecipient) {
      // Sans adresse de réponse, une vérification en lecture seule contrôle
      // tout de même que l'URL est publiquement accessible et ne renvoie pas
      // une page de connexion Google, sans envoyer de message arbitraire.
      const probe = await probeRelay(config.relayUrl);
      if (!probe.ok) {
        return {
          ok: false,
          provider: 'relay',
          latencyMs: Date.now() - started,
          from: config.from,
          error: probe.error ?? 'Le relais n’a pas répondu correctement.',
        };
      }
      return { ok: true, provider: 'relay', latencyMs: Date.now() - started, from: config.from, error: null };
    }
    try {
      await sendWithRelay(config, {
        to: testRecipient,
        subject: 'Test du relais e-mail — School Net Academy',
        text: 'Ce message confirme que le relais e-mail de votre établissement fonctionne.',
        html: '<p>Ce message confirme que le relais e-mail de votre établissement fonctionne.</p>',
      });
      return { ok: true, provider: 'relay', latencyMs: Date.now() - started, from: config.from, error: null };
    } catch (error) {
      return {
        ok: false,
        provider: 'relay',
        latencyMs: Date.now() - started,
        from: config.from,
        error: String(error?.message ?? error).slice(0, 300),
      };
    }
  }
  if (provider === 'brevo') {
    if (!config.brevoApiKey) {
      return { ok: false, provider: 'brevo', error: 'Renseignez la clé API Brevo.', latencyMs: 0 };
    }
    try {
      // `GET /v3/account` valide la clé sans consommer de crédit d'envoi.
      const res = await fetch('https://api.brevo.com/v3/account', {
        headers: { 'api-key': config.brevoApiKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        return {
          ok: false, provider: 'brevo', latencyMs: Date.now() - started,
          error: res.status === 401
            ? 'Brevo 401 : clé API refusée.'
            : `Brevo ${res.status} : ${(await res.text()).slice(0, 160)}`,
        };
      }
      const account = await res.json().catch(() => ({}));
      return {
        ok: true, provider: 'brevo', latencyMs: Date.now() - started,
        from: config.from, account: account?.email ?? null, error: null,
      };
    } catch (error) {
      return {
        ok: false, provider: 'brevo', latencyMs: Date.now() - started,
        error: String(error?.message ?? error).slice(0, 300),
      };
    }
  }
  if (provider === 'smtp') {
    if (!config.smtp.host || !config.smtp.user || !config.smtp.pass) {
      return { ok: false, provider: 'smtp', error: 'Renseignez le serveur, l’utilisateur et le mot de passe SMTP.', latencyMs: 0 };
    }
    try {
      const { default: nodemailer } = await import('nodemailer');
      const transport = nodemailer.createTransport({
        host: config.smtp.host,
        port: config.smtp.port,
        secure: config.smtp.secure,
        auth: { user: config.smtp.user, pass: config.smtp.pass },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
      await transport.verify();
      try { transport.close(); } catch { /* déjà fermé */ }
      return {
        ok: true,
        provider: 'smtp',
        host: config.smtp.host,
        port: config.smtp.port,
        latencyMs: Date.now() - started,
        from: config.from,
        error: null,
      };
    } catch (error) {
      return {
        ok: false,
        provider: 'smtp',
        host: config.smtp.host,
        port: config.smtp.port,
        latencyMs: Date.now() - started,
        from: config.from,
        error: explainSmtpError(error),
      };
    }
  }
  if (provider === 'resend') {
    if (!config.resendApiKey) {
      return { ok: false, provider: 'resend', error: 'Aucune clé API Resend enregistrée.', latencyMs: 0 };
    }
    try {
      const res = await fetch('https://api.resend.com/domains', {
        headers: { Authorization: `Bearer ${config.resendApiKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        return {
          ok: false,
          provider: 'resend',
          latencyMs: Date.now() - started,
          from: config.from,
          error: res.status === 401 ? 'Clé API Resend refusée (401).' : `Resend a répondu ${res.status}.`,
        };
      }
      const body = await res.json().catch(() => ({}));
      const domains = Array.isArray(body?.data) ? body.data : [];
      const fromDomain = (String(config.from ?? '').match(/@([^>\s]+)/)?.[1] ?? '').toLowerCase();
      const verifiedDomains = domains.filter((domain) => domain?.status === 'verified' && domain?.name);
      const senderVerified = verifiedDomains.some((domain) => String(domain.name).toLowerCase() === fromDomain);
      if (senderVerified) {
        return { ok: true, provider: 'resend', latencyMs: Date.now() - started, from: config.from, error: null };
      }
      const availableDomain = verifiedDomains[0];
      if (availableDomain) {
        const verifiedFrom = `School Net Academy <noreply@${availableDomain.name}>`;
        return {
          ok: true, provider: 'resend', latencyMs: Date.now() - started,
          from: verifiedFrom, senderFallback: true, error: null,
        };
      }
      const testSender = fromDomain === 'resend.dev';
      return {
        ok: false, provider: 'resend', latencyMs: Date.now() - started, from: config.from,
        error: testSender
          ? 'L’adresse de test @resend.dev est limitée à la boîte du propriétaire de la clé; aucun domaine d’expédition vérifié n’est configuré pour les familles.'
          : 'Clé API Resend valide, mais aucun domaine d’expédition vérifié dans ce compte. Les e-mails vers les familles ne peuvent pas partir.',
      };
    } catch (error) {
      return {
        ok: false,
        provider: 'resend',
        latencyMs: Date.now() - started,
        from: config.from,
        error: `Resend injoignable : ${String(error?.message ?? error).slice(0, 120)}`,
      };
    }
  }
  return { ok: false, provider, latencyMs: Date.now() - started, error: `Fournisseur e-mail inconnu : ${provider || 'aucun'}.` };
}

/** Vérifie le fournisseur principal, puis les replis configurés dans l'ordre. */
export async function verifyMailTransport() {
  const config = mailConfig();
  // Un secours quota activé est vérifié en lecture seule si le relais principal échoue.
  const providers = mailProviderCandidates(config, { allowRelayFailover: true });
  const started = Date.now();
  const failures = [];
  const selectedProvider = String(config.provider ?? '').trim().toLowerCase();

  // Un fournisseur explicitement choisi mais incomplet doit fournir son
  // diagnostic précis (clé manquante, hôte SMTP, URL de relais), même s'il
  // reste d'autres canaux configurés en secours.
  if (selectedProvider && selectedProvider !== 'none' && !providers.includes(selectedProvider)) {
    const selectedResult = await verifyMailProvider(config, selectedProvider, started);
    if (!selectedResult.ok) {
      failures.push({ provider: selectedProvider, error: selectedResult.error ?? 'Vérification impossible.' });
    }
  }
  if (!providers.length && !failures.length) {
    return { ok: false, provider: null, latencyMs: 0, error: 'Aucun fournisseur e-mail n’est configuré.' };
  }

  for (const provider of providers) {
    const result = await verifyMailProvider(config, provider, started);
    if (result.ok) {
      return {
        ...result,
        fallback: provider !== config.provider,
        attemptedFailures: failures,
      };
    }
    failures.push({ provider, error: result.error ?? 'Vérification impossible.' });
    if (provider === 'relay' && config.quotaFallbackProvider === 'brevo'
        && !isGoogleAppsScriptMailQuotaError(result.error ?? '')) break;
  }
  return {
    ok: false,
    provider: config.provider || providers[0],
    latencyMs: Date.now() - started,
    error: failures.map(({ provider, error }) => `${provider}: ${error}`).join(' | ').slice(0, 500),
    attemptedFailures: failures,
  };
}

/* ------------------- Contrôle du domaine d'expédition -------------------- */

const domainChecks = new Map();
const providerChecks = new Map();
const DIAG_CACHE_MS = 10 * 60 * 1000;
const NEGATIVE_DOMAIN_CACHE_MS = 30_000;
const apiKeyFingerprint = (apiKey) => createHash('sha256').update(String(apiKey)).digest('hex');

/** Course contre la montre : une sonde lente ne doit jamais bloquer une page. */
const withTimeout = (promise, ms = 4000) => Promise.race([
  promise,
  new Promise((resolve) => { const timer = setTimeout(() => resolve(null), ms); if (timer.unref) timer.unref(); }),
]);

/**
 * Statut du domaine chez Resend, plus les enregistrements DNS à publier quand
 * il n'est pas encore vérifié. C'est l'information qui manquait pour comprendre
 * pourquoi un expéditeur « valide » n'envoie quand même pas : le DNS peut
 * exister sans que Resend ait validé DKIM/SPF.
 */
async function resendDomainStatus(apiKey, domain) {
  if (!apiKey || !domain) return { checked: false };
  const cacheKey = `${apiKeyFingerprint(apiKey)}:${domain}`;
  const cached = providerChecks.get(cacheKey);
  const cacheTtl = cached?.value?.verified ? DIAG_CACHE_MS : NEGATIVE_DOMAIN_CACHE_MS;
  if (cached && Date.now() - cached.at < cacheTtl) return cached.value;

  const value = { checked: true, found: false, verified: null, status: null, records: [], error: null };
  const headers = { Authorization: `Bearer ${apiKey}` };
  try {
    const listRes = await withTimeout(fetch('https://api.resend.com/domains', {
      headers, signal: AbortSignal.timeout(4500),
    }));
    if (!listRes) value.error = 'Resend n’a pas répondu à temps.';
    else if (!listRes.ok) value.error = `Resend ${listRes.status}`;
    else {
      const body = await listRes.json().catch(() => ({}));
      const found = (Array.isArray(body?.data) ? body.data : [])
        .find((row) => String(row?.name ?? '').toLowerCase() === domain);
      if (found) {
        value.found = true;
        value.status = found.status ?? null;
        value.verified = found.status === 'verified';
        if (!value.verified) {
          const detailRes = await withTimeout(fetch(`https://api.resend.com/domains/${found.id}`, {
            headers, signal: AbortSignal.timeout(4500),
          }));
          if (detailRes?.ok) {
            const detail = await detailRes.json().catch(() => ({}));
            value.records = (Array.isArray(detail?.records) ? detail.records : [])
              .filter((row) => row?.name && row?.value)
              .map((row) => ({
                type: row.type ?? null,
                name: row.name,
                value: row.value,
                status: row.status ?? null,
                priority: row.priority ?? null,
              }));
          }
        }
      }
    }
  } catch (error) {
    value.error = String(error?.message ?? error).slice(0, 160);
  }
  providerChecks.set(cacheKey, { at: Date.now(), value });
  return value;
}

/**
 * Un fournisseur n'accepte d'expédier que depuis un domaine vérifié chez lui ;
 * et un domaine qui n'existe pas dans le DNS ne pourra jamais l'être. On
 * interroge donc le DNS (MX puis A/TXT), puis Resend quand le domaine existe,
 * pour donner un verdict clair avant même le premier envoi. Le DNS est mis en
 * cache dix minutes; les statuts Resend positifs durent dix minutes et les
 * statuts absents ou en attente trente secondes.
 */
/**
 * Authentification du domaine d'expédition (SPF et DMARC), lue dans le DNS.
 * Sans SPF, ni DMARC aligné, Gmail et Outlook classent les messages en spam :
 * le contrôle vaut pour tous les fournisseurs qui envoient au nom du domaine.
 */
const authChecks = new Map();

/**
 * Sélecteurs DKIM courants à sonder selon le fournisseur. Un domaine est
 * considéré « signé » dès qu'un de ces sélecteurs publie une clé (TXT) ou une
 * délégation (CNAME, cas de Brevo/Resend). Liste volontairement courte pour
 * garder la sonde rapide.
 */
function dkimSelectors(provider) {
  const common = ['default', 'google', 's1', 's2', 'k1', 'dkim', 'selector1', 'selector2'];
  if (provider === 'brevo') return ['brevo1', 'brevo2', 'mail', ...common];
  if (provider === 'resend') return ['resend', 'resend2', ...common];
  return ['mail', 'brevo1', 'resend', ...common];
}

async function dnsAuthStatus(domain, provider = null) {
  const key = `${domain}|${provider ?? ''}`;
  const cached = authChecks.get(key);
  if (cached && Date.now() - cached.at < DIAG_CACHE_MS) return cached.value;
  const dns = await import('node:dns/promises');
  const records = async (name) => {
    try {
      return ((await withTimeout(dns.resolveTxt(name), 2500)) ?? []).map((chunks) => chunks.join(''));
    } catch (error) {
      // Absence d'enregistrement = false ; panne réseau = inconnu (null).
      return error?.code === 'ENODATA' || error?.code === 'ENOTFOUND' ? [] : null;
    }
  };
  const cname = async (name) => {
    try {
      const rows = await withTimeout(dns.resolveCname(name), 2500);
      return Array.isArray(rows) && rows.length ? rows : [];
    } catch (error) {
      return error?.code === 'ENODATA' || error?.code === 'ENOTFOUND' ? [] : null;
    }
  };
  const spfRecords = await records(domain);
  const dmarcRecords = await records(`_dmarc.${domain}`);
  const spf = spfRecords === null ? null : spfRecords.some((r) => /^v=spf1\b/i.test(r));
  const dmarcLine = dmarcRecords === null ? null : dmarcRecords.find((r) => /^v=DMARC1\b/i.test(r)) ?? null;
  const dmarc = dmarcRecords === null ? null : dmarcLine ? (dmarcLine.match(/\bp=(\w+)/i)?.[1] ?? 'none').toLowerCase() : false;

  // DKIM : un sélecteur signé suffit. On sonde en parallèle (TXT = clé publiée,
  // CNAME = délégation au fournisseur). Réseau en panne sur tous = inconnu (null).
  const selectors = dkimSelectors(provider);
  const probes = await Promise.all(selectors.map(async (selector) => {
    const name = `${selector}._domainkey.${domain}`;
    const [txt, cn] = await Promise.all([records(name), cname(name)]);
    const txtSigned = Array.isArray(txt) && txt.some((r) => /(?:^|;)\s*(?:v=DKIM1|k=rsa|p=[A-Za-z0-9+/])/i.test(r));
    const cnameSigned = Array.isArray(cn) && cn.length > 0;
    if (txtSigned || cnameSigned) return { found: true, unknown: false };
    const unknown = txt === null && cn === null;
    return { found: false, unknown };
  }));
  const dkim = probes.some((p) => p.found) ? true
    : probes.every((p) => p.unknown) ? null : false;

  const value = { spf, dmarc, dkim };
  authChecks.set(key, { at: Date.now(), value });
  return value;
}

/**
 * Enregistrements DNS recommandés pour authentifier le domaine d'expédition.
 * SPF et DMARC sont universels ; DKIM dépend du fournisseur (clé générée dans
 * son tableau de bord), on renvoie donc une consigne plutôt qu'une valeur.
 */
export function recommendedDnsRecords(domain, provider) {
  if (!domain) return [];
  const spfInclude = provider === 'brevo' ? 'include:spf.brevo.com'
    : provider === 'resend' ? 'include:amazonses.com'
      : provider === 'smtp' ? 'include:_spf.votre-fournisseur'
        : 'include:spf.brevo.com';
  const dkimHint = provider === 'brevo'
    ? 'Dans Brevo → Expéditeurs & domaines → Domaines, lancez « Authentifier ce domaine » : Brevo affiche deux enregistrements CNAME (brevo1._domainkey et brevo2._domainkey) à publier, plus un enregistrement de vérification.'
    : provider === 'resend'
      ? 'Dans Resend → Domains, ajoutez le domaine : Resend affiche les enregistrements DKIM (resend._domainkey) et SPF à publier, puis vérifiez.'
      : 'Dans le tableau de bord de votre fournisseur d’envoi, activez l’authentification du domaine (DKIM) : il affiche le ou les enregistrements à publier.';
  return [
    { type: 'TXT', host: domain, name: 'SPF', value: `v=spf1 ${spfInclude} ~all`,
      help: 'Autorise votre fournisseur à envoyer au nom du domaine. Un seul enregistrement SPF par domaine : fusionnez les « include » si vous en avez déjà un.' },
    { type: 'CNAME/TXT', host: `(sélecteur)._domainkey.${domain}`, name: 'DKIM', value: dkimHint,
      help: 'Signature cryptographique de vos e-mails : c’est le signal le plus fort pour éviter le spam.' },
    { type: 'TXT', host: `_dmarc.${domain}`, name: 'DMARC', value: `v=DMARC1; p=none; rua=mailto:postmaster@${domain}`,
      help: 'Indique aux boîtes de réception comment traiter les messages non authentifiés et vous envoie des rapports. Commencez par p=none, puis durcissez vers quarantine une fois SPF et DKIM en place.' },
  ];
}

/** Score et synthèse de délivrabilité (part des contrôles d'authentification réussis). */
function deliverabilityFrom(domain, provider, auth) {
  const spfOk = auth.spf === true;
  const dkimOk = auth.dkim === true;
  const dmarcOk = auth.dmarc && auth.dmarc !== false && auth.dmarc !== 'none' ? true : auth.dmarc === 'none' ? 'weak' : false;
  const passed = [spfOk, dkimOk, dmarcOk === true].filter(Boolean).length;
  const missing = [];
  if (!spfOk) missing.push('SPF');
  if (!dkimOk) missing.push('DKIM');
  if (dmarcOk === false) missing.push('DMARC');
  return {
    spf: auth.spf, dkim: auth.dkim, dmarc: auth.dmarc,
    score: passed, total: 3, missing,
    authenticated: spfOk && dkimOk && (dmarcOk === true || dmarcOk === 'weak'),
    records: recommendedDnsRecords(domain, provider),
  };
}

export async function senderDiagnostics() {
  const config = mailConfig();
  const match = String(config.from ?? '').match(/@([^>\s]+)/);
  const domain = (match?.[1] ?? '').toLowerCase().replace(/[.,;]+$/, '');
  const base = {
    from: config.from,
    domain: domain || null,
    provider: config.provider || null,
    resendDev: domain === 'resend.dev',
    localhost: domain === 'localhost',
    // Domaine de secours utilisé automatiquement si le fournisseur refuse l'envoi.
    fallbackDomain: (String(config.fallbackFrom ?? '').match(/@([^>\s]+)/)?.[1] ?? '').toLowerCase() || null,
  };
  // Un relais maison décide lui-même de son expéditeur : le DNS du domaine
  // affiché ne dit rien de sa capacité à envoyer.
  if (config.provider === 'relay') {
    return { ...base, exists: null, verified: null, providerStatus: null, records: [], relay: true };
  }
  if (!domain || base.resendDev || base.localhost) {
    return { ...base, exists: null, verified: null, providerStatus: null, records: [] };
  }
  const auth = await dnsAuthStatus(domain, config.provider);
  // Brevo : seule compte la confirmation de l'adresse d'expédition, pas le DNS
  // du domaine — un simple Gmail confirmé suffit à l'envoi, mais SPF, DKIM et
  // DMARC restent nécessaires pour la boîte de réception.
  if (config.provider === 'brevo') {
    return {
      ...base, ...auth, exists: null, verified: null, providerStatus: null, records: [], brevo: true,
      deliverability: deliverabilityFrom(domain, config.provider, auth),
    };
  }
  const cached = domainChecks.get(domain);
  let value;
  if (cached && Date.now() - cached.at < DIAG_CACHE_MS) {
    value = cached.value;
  } else {
    let exists = null;
    let mx = [];
    try {
      const dns = await import('node:dns/promises');
      // L'absence de MX (ENODATA) est normale : elle ne doit pas interrompre le test des autres enregistrements.
      mx = await withTimeout(dns.resolveMx(domain), 2500).catch(() => []);
      mx = mx ?? [];
      if (mx.length) exists = true;
      else {
        // allSettled : l'absence d'un enregistrement TXT (ENODATA) ne doit pas
        // faire conclure à l'absence du domaine, qui peut n'avoir qu'un A.
        const [a, txt] = await Promise.allSettled([
          withTimeout(dns.resolve4(domain), 2500),
          withTimeout(dns.resolveTxt(domain), 2500),
        ]);
        const found = [a, txt].some((r) => r.status === 'fulfilled' && r.value?.length);
        if (found) exists = true;
        else {
          const codes = [a, txt].map((r) => (r.status === 'rejected' ? r.reason?.code : 'ok'));
          exists = codes.every((code) => code === 'ENODATA' || code === 'ENOTFOUND') ? false : null;
        }
      }
    } catch (error) {
      // NXDOMAIN = le domaine n'existe pas ; toute autre erreur = doute (réseau).
      exists = error?.code === 'ENOTFOUND' || error?.code === 'ENODATA' ? false : null;
    }
    value = { exists, mx: mx.slice(0, 3).map((row) => row.exchange) };
    domainChecks.set(domain, { at: Date.now(), value });
  }

  // Inutile d'interroger le fournisseur pour un domaine qui n'existe pas :
  // il ne pourra jamais être vérifié, et la sonde doit rester rapide.
  const resend = value.exists === false
    ? { checked: false, found: false, verified: null, status: null, records: [], error: null }
    : await resendDomainStatus(config.resendApiKey, domain);

  return {
    ...base,
    ...value,
    ...auth,
    verified: resend.verified ?? null,
    providerStatus: resend.status ?? null,
    records: resend.records ?? [],
    providerChecked: Boolean(resend.checked),
    providerError: resend.error ?? null,
    deliverability: deliverabilityFrom(domain, config.provider, auth),
  };
}

/**
 * Conseil actionnable sur l'expéditeur lui-même (indépendant du dernier échec) :
 * domaine inexistant dans le DNS, ou domaine pas encore vérifié chez le
 * fournisseur. Affiché même sans aucun échec, pour prévenir avant le premier
 * envoi refusé.
 */
export function senderAdvice(sender) {
  const domain = sender?.domain ?? '';
  // Un relais (Apps Script) envoie depuis son propre compte : le DNS du domaine affiché ne le concerne pas.
  if (sender?.relay) return '';
  // SMTP et Brevo acceptent un expéditeur confirmé, mais la boîte de réception exige SPF et DMARC.
  if (['smtp', 'brevo'].includes(String(sender?.provider ?? '')) && domain) {
    const missing = [];
    if (sender?.spf === false) missing.push('SPF');
    if (sender?.dkim === false) missing.push('DKIM');
    if (sender?.dmarc === false) missing.push('DMARC');
    if (missing.length) {
      return `Le domaine « ${domain} » n’est pas authentifié (${missing.join(', ')} manquant${missing.length > 1 ? 's' : ''}) : `
        + 'les messages risquent d’arriver en spam. Publiez dans le DNS les enregistrements SPF, DKIM et DMARC '
        + 'indiqués ci-dessous, puis relancez la vérification.';
    }
    if (sender?.dmarc === 'none') {
      return `Le domaine « ${domain} » est signé, mais sa politique DMARC est « p=none » : une fois SPF et DKIM stables, `
        + 'passez à « p=quarantine » pour renforcer l’arrivée en boîte de réception.';
    }
    return '';
  }
  if (['smtp', 'relay', 'brevo'].includes(String(sender?.provider ?? ''))) return '';
  if (sender?.resendDev) {
    return "L’adresse `@resend.dev` est réservée aux tests et limitée à la boîte du propriétaire de la clé; "
      + 'elle est écartée des envois aux destinataires. Configurez un domaine vérifié ou un expéditeur de secours autorisé.';
  }
  if (!domain) return '';
  if (sender?.exists === false) {
    return `Le domaine « ${domain} » n'existe pas dans le DNS : aucun fournisseur ne pourra le vérifier, `
      + "les messages seront refusés. Utilisez une adresse d'un domaine que vous possédez, ou passez en SMTP.";
  }
  if (sender?.providerError) {
    return `Vérification impossible auprès du fournisseur (${sender.providerError}) : contrôlez la clé API.`;
  }
  if (sender?.provider === 'resend' && sender?.providerChecked && !sender?.providerStatus) {
    return `Le domaine « ${domain} » n'est pas enregistré dans ce compte Resend. Ajoutez-le, publiez les `
      + 'enregistrements DKIM/SPF et vérifiez-le, ou choisissez un expéditeur déjà confirmé.';
  }
  if (sender?.verified === false) {
    return `Le domaine « ${domain} » n'est pas encore vérifié chez le fournisseur : publiez les `
      + 'enregistrements DKIM/SPF indiqués, puis relancez la vérification. En attendant, utilisez une adresse déjà vérifiée.';
  }
  return '';
}

const GOOGLE_APPS_SCRIPT_MAIL_QUOTA_ERROR = /service invoked too many times for one day:\s*email/i;
const GOOGLE_APPS_SCRIPT_MAIL_QUOTA_RETRY_DELAY_MS = 24 * 60 * 60_000;
const GOOGLE_APPS_SCRIPT_MAIL_QUOTA_ADVICE = 'Le compte Google qui exécute le relais a atteint son quota quotidien d’envoi. Sans secours configuré, Google Apps Script refusera les nouveaux e-mails jusqu’au renouvellement du quota; les notifications ordinaires seront réessayées dans environ 24 h. Évitez de cliquer sur « Relancer les échecs » avant ce délai.';
const isGoogleAppsScriptMailQuotaError = (error) => GOOGLE_APPS_SCRIPT_MAIL_QUOTA_ERROR
  .test(String(error?.message ?? error ?? ''))
  || (Array.isArray(error?.providerErrors) && error.providerErrors.some(({ provider, message }) =>
    provider === 'relay' && GOOGLE_APPS_SCRIPT_MAIL_QUOTA_ERROR.test(String(message ?? ''))));

/** Traduit une erreur d'envoi en conseil actionnable (console d'administration). */
export function explainMailError(message = '') {
  const text = String(message);
  if (isGoogleAppsScriptMailQuotaError(text)
      || /(?:Google Apps Script.{0,40}(?:quota|limit)|(?:quota|limit).{0,40}Google Apps Script)/i.test(text)) {
    if (/brevo/i.test(text)) {
      const lowerText = text.toLowerCase();
      const providerStart = lowerText.indexOf('brevo:');
      const brevoStart = providerStart >= 0 ? providerStart : lowerText.indexOf('brevo');
      const brevoError = text.slice(brevoStart);
      if (/\b401\b|clé api|api key/i.test(brevoError)) {
        return 'Quota Google Apps Script atteint et clé API Brevo refusée : vérifiez la clé v3 du secours, puis relancez le message.';
      }
      if (/expédition non confirmée|not verified|sender/i.test(brevoError)) {
        return 'Quota Google Apps Script atteint et expéditeur Brevo refusé : confirmez l’adresse exacte dans Brevo → Expéditeurs.';
      }
      if (/\b429\b|quota|limit/i.test(brevoError)) {
        return 'Quota Google Apps Script atteint et Brevo signale aussi une limite : vérifiez le quota Brevo et laissez la file appliquer son délai de reprise.';
      }
      return 'Quota Google Apps Script atteint et le secours Brevo n’a pas accepté le message : vérifiez sa clé, son expéditeur confirmé et l’état du compte.';
    }
    return GOOGLE_APPS_SCRIPT_MAIL_QUOTA_ADVICE;
  }
  if (/brevo/i.test(text)) {
    if (/\b401\b|clé api|api key/i.test(text)) {
      return 'Brevo refuse la clé API : copiez-la à nouveau depuis Brevo → SMTP & API → Clés API v3 '
        + '(elle commence par « xkeysib- »).';
    }
    if (/expédition non confirmée|not verified|sender/i.test(text)) {
      return "Brevo n'envoie que depuis une adresse confirmée : Brevo → Expéditeurs → ajoutez votre "
        + 'adresse, cliquez sur le lien reçu, puis remettez exactement cette adresse dans « Expéditeur ».';
    }
    if (/\b429\b|quota|limit/i.test(text)) {
      return 'Quota Brevo atteint (300 messages/jour en gratuit) : les messages restent en file et '
        + 'partiront demain, ou passez à une offre supérieure.';
    }
    if (/activat|suspend|blocked|phone|téléphone|not allowed/i.test(text)) {
      return 'Compte Brevo non encore activé : validez votre numéro de téléphone (bannière en haut du '
        + 'tableau de bord : « Vous devez vérifier votre téléphone avant d’envoyer »), puis relancez le test.';
    }
  }
  if (/relais|relay/i.test(text)) {
    if (/page de connexion|accounts\.google|page HTML/i.test(text)) {
      return "Le relais e-mail n'est pas accessible publiquement : Apps Script → Déployer → Gérer les déploiements → ✏️ → « Qui a accès : Tout le monde » → redéployer, puis coller l'URL /exec.";
    }
    if (/secret/i.test(text)) return "Le secret partagé ne correspond pas : recopiez exactement la constante SECRET du script dans la configuration.";
    if (/fetch failed|timed out|timeout|ENOTFOUND/i.test(text)) return "Le relais est injoignable : vérifiez l'URL (elle doit finir par /exec) et que le déploiement est actif.";
    if (/quota|limit/i.test(text)) return 'Quota d’envoi du relais Google atteint : les messages ordinaires restent disponibles pour une reprise après renouvellement du quota.';
  }
  if (/domain is not verified|not verified|verify a domain/i.test(text)) {
    return "Le domaine de l'adresse d'expédition n'est pas vérifié chez Resend : ajoutez-le dans resend.com/domains et publiez les enregistrements DNS, ou utilisez une adresse déjà vérifiée.";
  }
  if (/only send testing emails|testing emails/i.test(text)) {
    return "Avec une adresse de test Resend, les messages ne partent que vers l'adresse du compte : vérifiez un domaine (ou un expéditeur) pour écrire à vos établissements.";
  }
  if (/API key|unauthorized|401/i.test(text)) {
    return 'Clé API refusée par le fournisseur : régénérez-la et enregistrez-la à nouveau.';
  }
  if (/\b403\b/.test(text)) return "Le fournisseur refuse l'expéditeur : vérifiez le domaine et les enregistrements DNS.";
  if (/\b429\b|rate limit/i.test(text)) return 'Quota du fournisseur atteint : réessayez dans quelques minutes.';
  return '';
}

async function sendWithResend(config, message) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.resendApiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: message.from || config.from,
      to: [message.to],
      subject: message.subject,
      html: message.html,
      text: message.text,
      reply_to: config.replyTo || undefined,
      attachments: message.attachments?.map((item) => ({ filename: item.filename, content: item.contentBase64 })),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json())?.id ?? 'resend';
}

/**
 * Brevo (ex-Sendinblue) : API HTTPS, 300 messages/jour gratuits.
 *
 * C'est la solution de repli quand le relais Apps Script ne peut pas être
 * publié pour « Tout le monde » : Brevo ne demande **aucun domaine** — il
 * suffit de confirmer une adresse d'expédition par e-mail (gratuit, sans
 * carte). L'envoi passe en 443, donc il fonctionne sur un hébergement qui
 * bloque les ports SMTP.
 */
async function sendWithBrevo(config, message) {
  if (!config.brevoApiKey) throw new Error('Aucune clé API Brevo configurée.');
  const sender = normalizeSenderIdentity(message.from || config.from);
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': config.brevoApiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      sender,
      to: [{ email: message.to }],
      subject: message.subject,
      htmlContent: message.html,
      textContent: message.text || undefined,
      replyTo: config.replyTo ? { email: (config.replyTo.match(/[^\s<>@,;]+@[^\s<>@,;]+/) ?? [config.replyTo])[0] } : undefined,
      attachment: message.attachments?.map((item) => ({ name: item.filename, content: item.contentBase64 })),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const raw = (await res.text()).slice(0, 400);
  if (!res.ok) {
    if (res.status === 401) {
      throw new Error('Brevo 401 : clé API refusée — recopiez la clé depuis Brevo → SMTP & API → Clés API.');
    }
    if (/sender|from|not valid|not verified/i.test(raw)) {
      throw new Error(
        `Brevo ${res.status} : adresse d'expédition non confirmée — validez-la dans `
        + `Brevo → Expéditeurs, puis utilisez exactement cette adresse. ${raw}`,
      );
    }
    throw new Error(`Brevo ${res.status}: ${raw}`);
  }
  let payload = null;
  try { payload = JSON.parse(raw); } catch { /* identifiant absent */ }
  return payload?.messageId ?? payload?.messageIds?.[0] ?? 'brevo';
}

/** « Nom <adresse> » → `{ name, email }` pour les API qui séparent les deux. */
function normalizeSenderIdentity(value) {
  const raw = String(value ?? '');
  const email = (raw.match(/[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+/) ?? [])[0];
  const name = raw.replace(/<[^>]*>/, '').replace(/["']/g, '').trim() || 'School Net Academy';
  if (!email) throw new Error("Adresse d'expédition invalide : indiquez « Nom <adresse@domaine> ».");
  return { name, email };
}

/**
 * Une erreur d'expéditeur chez Resend déclenche un nouvel essai avec un
 * domaine déjà vérifié sur le compte, puis avec un expéditeur de secours
 * explicitement configuré. L'expéditeur de test `onboarding@resend.dev` n'est
 * jamais utilisé pour les notifications destinées aux familles : Resend le
 * limite à la boîte propriétaire de la clé.
 */
/**
 * Relais HTTPS maison (« système local ») : POST JSON
 * `{ secret, to, subject, html, text, replyTo }` vers une URL que l'on
 * contrôle. Réponse attendue : `{ ok: true }` (ou un identifiant).
 *
 * Aucun compte chez un fournisseur n'est nécessaire : un Google Apps Script
 * branché sur le Gmail de l'établissement suffit, et l'envoi passe en 443 —
 * donc il fonctionne même sur un hébergement qui coupe les ports SMTP, et il
 * reste gratuit, sans domaine à vérifier.
 */
async function sendWithRelay(config, message) {
  if (!config.relayUrl) throw new Error('Aucune adresse de relais e-mail configurée.');
  const res = await fetch(config.relayUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(config.relaySecret ? { Authorization: `Bearer ${config.relaySecret}` } : {}),
    },
    // `redirect: 'follow'` : Apps Script répond par une redirection 302 vers
    // googleusercontent.com, que fetch doit suivre pour lire `{ ok: true }`.
    redirect: 'follow',
    body: JSON.stringify({
      secret: config.relaySecret || undefined,
      to: message.to,
      subject: message.subject,
      html: message.html,
      text: message.text,
      replyTo: config.replyTo || undefined,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const raw = (await res.text()).slice(0, 500);
  const html = /^\s*</.test(raw);
  if (!res.ok) {
    if (html) {
      throw new Error(
        `Le relais renvoie une page HTML au lieu d'une réponse JSON (statut ${res.status}) : `
        + "vérifiez l'URL du déploiement (elle doit finir par /exec) et « Qui a accès : Tout le monde ».",
      );
    }
    throw new Error(`Relais ${res.status}: ${raw}`);
  }
  /*
   * Google renvoie la page de connexion (HTML) quand l'application web n'est pas
   * publiée pour « Tout le monde ». Sans ce contrôle, on lisait un 200 muet et
   * l'e-mail était marqué « envoyé » alors que rien n'était parti.
   */
  if (html || /accounts\.google\.com/i.test(res.url ?? '')) {
    throw new Error(
      "Le relais répond par une page de connexion Google : dans Apps Script, ouvrez "
      + '« Déployer » → « Gérer les déploiements » → ✏️, choisissez « Qui a accès : Tout le monde », '
      + 'puis redéployez.',
    );
  }
  let payload = null;
  try { payload = JSON.parse(raw); } catch { /* réponse non JSON */ }
  if (!payload) throw new Error(`Réponse inattendue du relais : ${raw.slice(0, 160)}`);
  if (payload.ok === false) throw new Error(`Relais : ${payload.error || 'envoi refusé'}`);
  return payload?.id ?? 'relay';
}

/**
 * Sonde du relais maison : appelle l'URL en GET (le script répond `{ok:true}`)
 * et distingue les trois échecs réels — injoignable, page de connexion Google,
 * réponse inattendue. Rendue publique via `/api/health?relay=1` pour vérifier
 * depuis un simple navigateur ce que voit le serveur.
 */
export async function probeRelay(url) {
  const started = Date.now();
  const url_ = String(url || '').trim();
  if (!url_) return { url: null, ok: false, ms: 0, error: 'Aucune URL de relais configurée.' };
  let res;
  try {
    res = await fetch(url_, {
      method: 'GET',
      redirect: 'follow',
      headers: { Accept: 'text/html,application/json' },
      signal: AbortSignal.timeout(12_000),
    });
  } catch (error) {
    return {
      url: url_, ok: false, reachable: false, ms: Date.now() - started, loginPage: false,
      error: `Relais injoignable depuis le serveur : ${error?.message ?? error}`,
    };
  }
  const raw = (await res.text()).slice(0, 400);
  const loginPage = /accounts\.google\.com/i.test(res.url ?? '') || /^\s*<(!doctype|html)/i.test(raw);
  let payload = null;
  try { payload = JSON.parse(raw); } catch { /* réponse non JSON */ }
  const ok = Boolean(res.ok) && Boolean(payload) && payload.ok !== false && !loginPage;
  return {
    url: url_,
    ok,
    reachable: true,
    status: res.status,
    ms: Date.now() - started,
    loginPage,
    service: payload?.service ?? null,
    error: ok ? null : loginPage
      ? "Page de connexion Google : « Qui a accès » n'est pas réglé sur « Tout le monde », "
        + "ou cette URL appartient à un ancien déploiement non public."
      : `Réponse inattendue (${res.status}) : ${raw.slice(0, 120)}`,
  };
}

const isSenderProblem = (message) => /not verified|only send testing|testing emails|invalid from|from address|\b422\b|\b403\b/i.test(String(message));

async function sendWithSmtp(config, message) {
  const { default: nodemailer } = await import('nodemailer');
  const transport = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: { user: config.smtp.user, pass: config.smtp.pass },
    connectionTimeout: 12_000,
  });
  const info = await transport.sendMail({
    from: config.from,
    to: message.to,
    subject: message.subject,
    html: message.html,
    text: message.text,
    replyTo: config.replyTo || undefined,
    attachments: message.attachments?.map((item) => ({
      filename: item.filename,
      content: Buffer.from(item.contentBase64, 'base64'),
      contentType: item.contentType,
    })),
  });
  return info.messageId ?? 'smtp';
}

let pruned = false;
let temporaryCredentialsPruned = false;

const MAX_AUTOMATIC_MAIL_ATTEMPTS = 8;
const MAX_MAIL_RETRY_DELAY_MS = 30 * 60_000;
const MAIL_CONTENT_RETENTION_MS = 30 * 86_400_000;
const MAIL_CONTENT_EXPIRED_ERROR = 'Contenu expiré après 30 jours : relancez l’action d’origine pour créer un nouveau message.';

const isTransientTransportMessage = (text) => /timeout|timed out|ECONNRESET|ECONNREFUSED|ECONNABORTED|EHOSTUNREACH|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed/i.test(text)
  || /\b(?:429|5\d\d)\b/.test(text);

const isTransient = (error) => {
  const providerErrors = error?.providerErrors;
  if (Array.isArray(providerErrors)
      && providerErrors.some(({ provider, message }) => provider === 'relay'
        && GOOGLE_APPS_SCRIPT_MAIL_QUOTA_ERROR.test(String(message ?? '')))) {
    const fallbackErrors = providerErrors.filter(({ provider }) => provider !== 'relay');
    // Le relais est bloqué pour la journée, mais un secours temporairement
    // indisponible peut être réessayé avec le délai exponentiel habituel.
    return fallbackErrors.length
      ? fallbackErrors.some(({ message }) => isTransient(String(message ?? '')))
      : true;
  }
  const text = String(error?.message ?? error);
  if (GOOGLE_APPS_SCRIPT_MAIL_QUOTA_ERROR.test(text)) {
    const fallbackStart = text.toLowerCase().lastIndexOf('brevo:');
    // Une clé ou un expéditeur Brevo refusé est une erreur permanente, même si
    // le résumé contient aussi l'erreur temporaire de quota Google.
    return fallbackStart >= 0
      ? isTransientTransportMessage(text.slice(fallbackStart))
      : true;
  }
  return isTransientTransportMessage(text);
};

/** Reprise exponentielle bornée après les deux tentatives immédiates. */
function nextMailAttemptAt(attempts, error = '') {
  if (isGoogleAppsScriptMailQuotaError(error)) {
    const hasFailoverError = Array.isArray(error?.providerErrors)
      && error.providerErrors.some(({ provider }) => provider !== 'relay');
    if (!hasFailoverError) {
      return new Date(Date.now() + GOOGLE_APPS_SCRIPT_MAIL_QUOTA_RETRY_DELAY_MS).toISOString();
    }
  }
  const exponent = Math.max(0, Number(attempts) - 2);
  const delay = Math.min(MAX_MAIL_RETRY_DELAY_MS, 60_000 * (2 ** exponent));
  return new Date(Date.now() + delay).toISOString();
}

/**
 * Envoi effectif auprès du fournisseur (sans journalisation).
 * Renvoie `{ id, provider }` : `resend-fallback` signale un envoi effectué avec
 * l'expéditeur de secours, ce qui reste visible dans la console d'administration.
 */
let verifiedSenderCache = { at: 0, keyFingerprint: '', value: null };

/**
 * Premier domaine **vérifié** du compte Resend, s'il en existe un.
 *
 * Le jour où un domaine est validé dans la console du fournisseur, les envois
 * reprennent d'eux-mêmes : inutile de modifier une variable d'environnement ou
 * de redéployer. Un résultat vérifié est mis en cache dix minutes, une absence
 * de domaine trente secondes; le cache est propre à la clé API.
 */
async function verifiedSenderFrom(apiKey) {
  if (!apiKey) return null;
  const keyFingerprint = apiKeyFingerprint(apiKey);
  const cacheTtl = verifiedSenderCache.value ? DIAG_CACHE_MS : NEGATIVE_DOMAIN_CACHE_MS;
  if (verifiedSenderCache.keyFingerprint === keyFingerprint
      && Date.now() - verifiedSenderCache.at < cacheTtl) return verifiedSenderCache.value;
  let value = null;
  try {
    const res = await withTimeout(fetch('https://api.resend.com/domains', {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(4500),
    }), 5000);
    if (res?.ok) {
      const body = await res.json().catch(() => ({}));
      const row = (Array.isArray(body?.data) ? body.data : [])
        .find((domain) => domain?.status === 'verified' && domain?.name);
      if (row) value = `School Net Academy <noreply@${row.name}>`;
    }
  } catch {
    value = null;
  }
  verifiedSenderCache = { at: Date.now(), keyFingerprint, value };
  return value;
}

const isResendTestSender = (value) => {
  const domain = (String(value ?? '').match(/@([^>\s]+)/)?.[1] ?? '').toLowerCase().replace(/[.,;]+$/, '');
  return domain === 'resend.dev';
};

async function sendWithResendFallback(config, message, initialError = null) {
  const primaryFrom = message.from || config.from;
  const candidates = [];
  const verified = await verifiedSenderFrom(config.resendApiKey);
  if (verified && verified !== primaryFrom && !isResendTestSender(verified)) {
    candidates.push({ from: verified, provider: 'resend-verified' });
  }
  if (config.fallbackFrom && config.fallbackFrom !== primaryFrom
      && !isResendTestSender(config.fallbackFrom)
      && !candidates.some((candidate) => candidate.from === config.fallbackFrom)) {
    candidates.push({ from: config.fallbackFrom, provider: 'resend-fallback' });
  }
  let lastError = initialError;
  for (const candidate of candidates) {
    try {
      const id = await sendWithResend(config, { ...message, from: candidate.from });
      return { id, provider: candidate.provider };
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError) throw lastError;
  throw new Error(
    'L’adresse de test Resend @resend.dev ne peut pas servir aux destinataires. '
    + 'Configurez un domaine vérifié dans ce compte Resend ou un expéditeur de secours autorisé.',
  );
}

async function deliverWithProvider(config, message, provider) {
  if (provider === 'relay') {
    const id = await sendWithRelay(config, message);
    return { id, provider: 'relay' };
  }
  if (provider === 'brevo') {
    const id = await sendWithBrevo(config, message);
    return { id, provider: 'brevo' };
  }
  if (provider === 'resend') {
    // N’essayez jamais d’envoyer à une famille depuis le domaine de test :
    // choisissez d’abord un domaine vérifié, ou échouez sans POST vers Resend.
    if (isResendTestSender(message.from || config.from)) {
      return sendWithResendFallback(config, message);
    }
    try {
      const id = await sendWithResend(config, message);
      return { id, provider: 'resend' };
    } catch (error) {
      const text = String(error?.message ?? error);
      if (!isSenderProblem(text)) throw error;
      // Un refus d’expéditeur relance d’abord avec un domaine vérifié, puis
      // avec un expéditeur de secours explicitement configuré et autorisé.
      return sendWithResendFallback(config, message, error);
    }
  }
  if (provider === 'smtp') {
    const id = await sendWithSmtp(config, message);
    return { id, provider: 'smtp' };
  }
  throw new Error(`Fournisseur e-mail inconnu : ${provider}`);
}

/** Le relais reste prioritaire; le secours Brevo n'est appelé qu'en cas de quota Google épuisé. */
async function deliver(config, message, { allowRelayFailover = false } = {}) {
  const providers = mailProviderCandidates(config, { allowRelayFailover });
  if (!providers.length) throw new Error('Aucun fournisseur e-mail configuré.');
  const errors = [];
  for (const provider of providers) {
    try {
      const providerMessage = provider === 'brevo'
        && config.provider === 'relay'
        && config.quotaFallbackProvider === 'brevo'
        ? { ...message, from: config.quotaFallbackFrom || config.from }
        : message;
      return await deliverWithProvider(config, providerMessage, provider);
    } catch (error) {
      errors.push({ provider, message: String(error?.message ?? error).slice(0, 240) });
      if (provider === 'relay' && allowRelayFailover && !isGoogleAppsScriptMailQuotaError(error)) break;
    }
  }
  const summary = errors.map(({ provider, message: error }) => `${provider}: ${error}`).join(' | ');
  const failure = new Error(`Échec de tous les fournisseurs e-mail configurés — ${summary}`.slice(0, 700));
  failure.cause = errors.at(-1)?.message ?? null;
  failure.providerErrors = errors;
  throw failure;
}

/**
 * Envoie une pièce jointe (sauvegarde) sans rien conserver dans la file d'attente.
 * Le relais Apps Script n'accepte pas de pièce jointe : il est donc exclu, et un
 * établissement qui n'a que le relais reçoit le statut « sans_transport » au lieu
 * d'un faux succès. Rien n'est écrit dans email_outbox.
 */
export async function deliverBackupAttachment({ to, subject, html, filename, contentBase64, contentType = 'application/gzip' }) {
  const config = mailConfig();
  const providers = mailProviderCandidates(config, { allowRelayFailover: false }).filter((provider) => provider !== 'relay');
  if (!providers.length) {
    return {
      status: 'sans_transport',
      error: 'Aucun fournisseur capable de joindre un fichier n’est configuré. Le relais Apps Script ne transporte pas de pièce jointe.',
    };
  }
  const message = {
    to: String(to || '').toLowerCase().trim(),
    subject,
    html,
    text: stripHtml(html),
    attachments: [{ filename, contentBase64, contentType }],
  };
  const errors = [];
  for (const provider of providers) {
    try {
      const sent = await deliverWithProvider(config, message, provider);
      return { status: 'envoye', provider: sent.provider, id: sent.id };
    } catch (error) {
      errors.push(`${provider}: ${String(error?.message ?? error).slice(0, 200)}`);
    }
  }
  return { status: 'echec', error: errors.join(' | ').slice(0, 400) };
}

/**
 * Envoie un e-mail et journalise le résultat.
 * Le contenu ordinaire est conservé pour les relances ; les messages marqués
 * sensibles (liens ou identifiants provisoires) ne gardent jamais leur HTML,
 * leur texte ni le détail d'une erreur fournisseur susceptible de les révéler.
 * Les erreurs passagères (429, 5xx, réseau) sont retentées une fois.
 */
export async function sendMail({ to, subject, html, text = '', kind = 'transactionnel', tenantId = null, studentId = null, sensitive = false, idempotencyKey: rawIdempotencyKey = null }) {
  const email = String(to || '').toLowerCase().trim();
  if (!email || !email.includes('@')) return { status: 'echec', provider: null, error: 'Adresse e-mail invalide.' };
  const idempotencyKey = rawIdempotencyKey == null ? null : String(rawIdempotencyKey).trim().slice(0, 255) || null;
  // Les codes de connexion et les liens de récupération restent envoyés : le contrôle
  // e-mail coupe les communications de l'établissement, pas la sécurité du compte.
  const securityKind = ['code-securite', 'reinitialisation', 'securite'].includes(kind);
  if (tenantId && !securityKind && !tenantFeatureEnabled(tenantId, 'email')) {
    const id = uid('mail');
    const error = 'Les e-mails sont désactivés par le contrôle de la super-administration pour cet établissement.';
    run(
      `INSERT INTO email_outbox (id, to_email, subject, kind, status, provider, error, created_at, sent_at, html, text_body, attempts, tenant_id, student_id, idempotency_key)
       VALUES (?, ?, ?, ?, 'simule', 'school-policy', ?, ?, NULL, NULL, NULL, 0, ?, ?, ?)`,
      id, email, subject, kind, error, now(), tenantId, studentId, idempotencyKey,
    );
    return { status: 'simule', provider: 'school-policy', error, id, disabled: true };
  }
  if (idempotencyKey) {
    const previous = get('SELECT id, status, provider, error FROM email_outbox WHERE idempotency_key = ?', idempotencyKey);
    if (previous) {
      if (previous.status === 'envoye') return { status: 'envoye', provider: previous.provider, id: previous.id, deduplicated: true };
      if (previous.status === 'echec') return { status: 'echec', provider: previous.provider, error: previous.error, id: previous.id, deduplicated: true };
      return { status: 'en_attente', provider: previous.provider, error: previous.status === 'envoi_en_cours' ? 'Résultat de livraison à réconcilier.' : previous.error, id: previous.id, deduplicated: true };
    }
  }

  const config = mailConfig();
  const id = uid('mail');
  const ts = now();
  const ready = mailReady();
  const body = text || stripHtml(html);
  // Les liens sensibles (activation, réinitialisation) ne doivent jamais être
  // conservés dans la file ou ses sauvegardes : le jeton n'est stocké qu'en hash.
  // Leur échec se corrige en émettant un nouveau lien, qui révoque l'ancien.
  const storedHtml = sensitive ? null : (html ? String(html).slice(0, 60_000) : null);
  const storedBody = sensitive ? null : body;
  // Les contenus ordinaires restent disponibles pour les relances pendant
  // 30 jours. Après cette échéance, le journal garde un échec explicite au lieu
  // de laisser un ancien message en attente sans possibilité de reprise.
  if (!pruned) {
    pruned = true;
    try {
      const expiredBefore = new Date(Date.now() - MAIL_CONTENT_RETENTION_MS).toISOString();
      run(`UPDATE email_outbox
              SET status = CASE WHEN status IN ('en_attente', 'echec') THEN 'echec' ELSE status END,
                  error = CASE WHEN status IN ('en_attente', 'echec') THEN ? ELSE error END,
                  html = NULL, text_body = NULL, next_attempt_at = NULL
            WHERE (html IS NOT NULL OR text_body IS NOT NULL) AND created_at < ?`,
      MAIL_CONTENT_EXPIRED_ERROR, expiredBefore);
    } catch { /* purge non bloquante */ }
  }
  // Les anciennes versions conservaient parfois des mots de passe provisoires
  // dans l'historique. Effacer ce contenu parent/enseignant, puis signaler
  // explicitement qu'un nouvel accès doit être généré.
  if (!temporaryCredentialsPruned) {
    temporaryCredentialsPruned = true;
    try {
      run(`UPDATE email_outbox
              SET status = CASE WHEN status = 'en_attente' THEN 'echec' ELSE status END,
                  error = CASE WHEN status = 'en_attente' THEN
                    'Contenu sensible non conservé : générez un nouvel accès avant tout nouvel envoi.'
                    ELSE error END,
                  html = NULL, text_body = NULL, next_attempt_at = NULL
            WHERE kind IN ('acces-parent', 'acces-enseignant')
              AND (html IS NOT NULL OR text_body IS NOT NULL)`);
    } catch { /* purge de sécurité non bloquante */ }
  }

  run(
    `INSERT INTO email_outbox (id, to_email, subject, kind, status, provider, error, created_at, sent_at, html, text_body, attempts, tenant_id, student_id, idempotency_key)
     VALUES (?, ?, ?, ?, 'en_attente', ?, NULL, ?, NULL, ?, ?, 0, ?, ?, ?)`,
    id, email, subject, kind, config.provider || null, ts, storedHtml, storedBody, tenantId, studentId, idempotencyKey,
  );

  if (!ready) {
    const status = sensitive ? 'echec' : 'en_attente';
    const error = sensitive
      ? 'Aucun fournisseur e-mail configuré. Le contenu sensible n’a pas été conservé : transmettez les identifiants par un autre canal ou générez-en de nouveaux après configuration.'
      : 'Aucun fournisseur e-mail configuré.';
    run('UPDATE email_outbox SET status = ?, error = ?, next_attempt_at = NULL WHERE id = ?', status, error, id);
    return { status, provider: null, error, id };
  }

  let lastError = null;
  let lastFailure = null;
  let attempts = 0;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    attempts = attempt;
    if (idempotencyKey) run("UPDATE email_outbox SET status = 'envoi_en_cours', attempts = ?, error = NULL WHERE id = ?", attempt, id);
    try {
      const sent = await deliver(config, { to: email, subject, html, text: body }, { allowRelayFailover: true });
      run("UPDATE email_outbox SET status = 'envoye', provider = ?, sent_at = ?, attempts = ?, error = NULL, next_attempt_at = NULL WHERE id = ?",
        sent.provider, now(), attempt, id);
      return { status: 'envoye', provider: sent.provider, id };
    } catch (error) {
      lastFailure = error;
      lastError = sensitive
        ? 'Échec de livraison du message confidentiel. Générez un nouveau lien ou un nouvel accès avant toute nouvelle tentative.'
        : String(error?.message ?? error).slice(0, 400);
      if (!isTransient(error) || isGoogleAppsScriptMailQuotaError(error) || attempt === 2) break;
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
  }

  const retryAt = !sensitive && isTransient(lastFailure) && attempts < MAX_AUTOMATIC_MAIL_ATTEMPTS
    ? nextMailAttemptAt(attempts, lastFailure) : null;
  run("UPDATE email_outbox SET status = 'echec', error = ?, attempts = ?, next_attempt_at = ? WHERE id = ?",
    lastError, attempts, retryAt, id);
  return { status: 'echec', provider: config.provider, error: lastError, retryAt, id };
}

/**
 * Relance un e-mail du journal. Le contenu d'origine est réutilisé ; les
 * messages antérieurs à la conservation du contenu sont signalés.
 */
export async function resendEmail(row, { automatic = false } = {}) {
  if (!row) return { status: 'echec', error: 'Message introuvable.' };
  if (!row.html && !row.text_body) {
    const error = row.kind === 'acces-etudiant'
      ? 'Lien de sécurité non conservé. Créez un nouveau lien depuis la fiche de l’étudiant.'
      : row.kind === 'acces-parent'
        ? 'Mot de passe provisoire non conservé pour protéger le compte. Générez un nouveau mot de passe depuis la fiche de l’élève.'
        : row.kind === 'acces-enseignant'
          ? 'Mot de passe provisoire non conservé pour protéger le compte. Générez un nouvel accès depuis Équipe.'
          : row.error || 'Contenu non conservé : renvoyez l’action d’origine.';
    run("UPDATE email_outbox SET status = 'echec', error = ?, next_attempt_at = NULL WHERE id = ?", error, row.id);
    return { status: 'echec', error };
  }
  const config = mailConfig();
  const quotaFallbackAvailable = mailProviderCandidates(config, { allowRelayFailover: true })
    .some((provider) => provider !== 'relay');
  if (isGoogleAppsScriptMailQuotaError(row.error ?? '') && !quotaFallbackAvailable) {
    const scheduledAt = Date.parse(row.next_attempt_at ?? '');
    if (!Number.isFinite(scheduledAt) || scheduledAt > Date.now()) {
      const retryAt = Number.isFinite(scheduledAt)
        ? row.next_attempt_at
        : nextMailAttemptAt(Number(row.attempts ?? 0), row.error);
      if (!Number.isFinite(scheduledAt)) {
        run('UPDATE email_outbox SET next_attempt_at = ? WHERE id = ? AND next_attempt_at IS NULL', retryAt, row.id);
      }
      return {
        status: 'en_attente', error: GOOGLE_APPS_SCRIPT_MAIL_QUOTA_ADVICE,
        retryAt, deferred: true,
      };
    }
  }
  if (!mailReady()) {
    const error = 'Aucun fournisseur e-mail configuré.';
    run("UPDATE email_outbox SET status = 'en_attente', error = ?, next_attempt_at = NULL WHERE id = ?", error, row.id);
    return { status: 'en_attente', error };
  }

  const priorAttempts = Number(row.attempts ?? 0);
  let attempts = priorAttempts;
  let lastError = null;
  let lastFailure = null;
  let provider = config.provider;
  // Une seule tentative fournisseur par passage du worker garde le cron
  // serverless sous sa durée maximale; les actions manuelles peuvent enchaîner 2.
  const attemptLimit = automatic
    ? Math.min(1, Math.max(0, MAX_AUTOMATIC_MAIL_ATTEMPTS - priorAttempts))
    : 2;
  for (let immediateAttempt = 0; immediateAttempt < attemptLimit; immediateAttempt += 1) {
    attempts += 1;
    try {
      const sent = await deliver(config, {
        to: row.to_email, subject: row.subject, html: row.html, text: row.text_body || stripHtml(row.html),
      }, { allowRelayFailover: true });
      provider = sent.provider;
      run("UPDATE email_outbox SET status = 'envoye', provider = ?, sent_at = ?, error = NULL, attempts = ?, next_attempt_at = NULL WHERE id = ?",
        provider, now(), attempts, row.id);
      return { status: 'envoye', provider, attempts };
    } catch (error) {
      lastFailure = error;
      lastError = String(error?.message ?? error).slice(0, 400);
      if (!isTransient(error) || isGoogleAppsScriptMailQuotaError(error) || immediateAttempt === 1) break;
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
  }

  const retryAt = isTransient(lastFailure) && attempts < MAX_AUTOMATIC_MAIL_ATTEMPTS
    ? nextMailAttemptAt(attempts, lastFailure) : null;
  run("UPDATE email_outbox SET status = 'echec', error = ?, attempts = ?, next_attempt_at = ? WHERE id = ?",
    lastError, attempts, retryAt, row.id);
  return { status: 'echec', error: lastError, attempts, retryAt };
}

/**
 * Reprend les e-mails en attente et les échecs temporaires arrivés à échéance.
 * Les lignes échouées de façon permanente restent visibles, sans boucle
 * d'envoi ; les messages sensibles ne sont jamais reconstruits depuis le journal.
 */
let flushing = null;
export function flushMailQueue({ limit = 40 } = {}) {
  if (flushing) return flushing;
  if (!mailReady()) return Promise.resolve({ skipped: true, reason: 'Aucun fournisseur e-mail configuré.' });
  flushing = (async () => {
    const summary = { tentatives: 0, envoye: 0, echec: 0, en_attente: 0, ignore: 0 };
    let context;
    try {
      // Vercel et Render peuvent partager le même instantané : lire/verrouiller
      // avant le choix des lignes évite que deux workers renvoient le même mail.
      context = await beginWrite({ timeoutMs: 8_000 });
      if (context.durable && (!context.leased || context.reload?.error)) {
        return { ...summary, skipped: true, saved: false, reason: 'verrou ou restauration indisponible' };
      }

      const nowIso = new Date().toISOString();
      const quotaFallbackAvailable = mailProviderCandidates(mailConfig(), { allowRelayFailover: true })
        .some((provider) => provider !== 'relay');
      const retentionStart = new Date(Date.now() - MAIL_CONTENT_RETENTION_MS).toISOString();
      // Garder la ligne d'outbox et marquer clairement les messages trop anciens
      // pour être renvoyés : leur contenu est purgé pour limiter la conservation.
      run(`UPDATE email_outbox
              SET status = 'echec', error = ?, html = NULL, text_body = NULL, next_attempt_at = NULL
            WHERE status IN ('en_attente', 'echec') AND created_at <= ?
              AND (html IS NOT NULL OR text_body IS NOT NULL)`,
      MAIL_CONTENT_EXPIRED_ERROR, retentionStart);
      run(`UPDATE email_outbox
              SET status = 'echec',
                  error = COALESCE(NULLIF(error, ''), 'Contenu non conservé : relancez l’action d’origine.'),
                  next_attempt_at = NULL
            WHERE status = 'en_attente' AND html IS NULL AND COALESCE(text_body, '') = ''`);

      const rows = all(
        `SELECT * FROM email_outbox
          WHERE status IN ('en_attente', 'echec')
            AND (NULLIF(html, '') IS NOT NULL OR NULLIF(text_body, '') IS NOT NULL) AND created_at > ?
            AND (status = 'en_attente' OR (
              status = 'echec' AND COALESCE(attempts, 0) < ?
              AND (next_attempt_at IS NULL OR next_attempt_at <= ?
                OR (? = 1
                  AND lower(COALESCE(error, '')) LIKE '%service invoked too many times for one day:%email%'
                  AND lower(COALESCE(error, '')) NOT LIKE '%| brevo:%'))
            ))
          ORDER BY CASE WHEN status = 'en_attente' THEN 0 ELSE 1 END,
                   COALESCE(next_attempt_at, created_at) ASC, created_at ASC
          LIMIT ?`,
        retentionStart, MAX_AUTOMATIC_MAIL_ATTEMPTS, nowIso, quotaFallbackAvailable ? 1 : 0, limit,
      );
      for (const row of rows) {
        // Les erreurs permanentes restent dans l'outbox pour inspection/reprise
        // manuelle, mais ne sont pas réessayées à chaque passage du worker.
        if (row.status === 'echec' && !isTransient(row.error ?? '')) {
          summary.ignore += 1;
          continue;
        }
        const result = await resendEmail(row, { automatic: true }).catch(() => ({ status: 'echec' }));
        summary.tentatives += 1;
        summary[result.status] = (summary[result.status] ?? 0) + 1;
      }

      const committed = await context.commit();
      if (!committed.ok) return { ...summary, saved: false, error: 'Publication de la file e-mail indisponible.' };
      return { ...summary, saved: true };
    } catch {
      return { ...summary, saved: false, error: 'Reprise e-mail indisponible.' };
    } finally {
      context?.release();
    }
  })().finally(() => { flushing = null; });
  return flushing;
}

function stripHtml(html = '') {
  return String(html).replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function recentEmails(limit = 50) {
  return all('SELECT * FROM email_outbox ORDER BY created_at DESC LIMIT ?', limit).map((row) => ({
    id: row.id, to: row.to_email, subject: row.subject, kind: row.kind, status: row.status,
    provider: row.provider, error: row.error, createdAt: row.created_at, sentAt: row.sent_at,
    attempts: Number(row.attempts ?? 0), nextAttemptAt: row.next_attempt_at ?? null,
  }));
}

/* ------------------------------ Gabarits métier --------------------------- */

const absolute = (path = '/') => `${BRAND.site.replace(/\/$/, '')}${path.startsWith('/') ? path : `/${path}`}`;

export function welcomeEmail({ name, tenantName, email, temporaryPassword, loginUrl = '/connexion' }) {
  const blocks = [
    { text: `Bonjour ${name},` },
    { text: `Votre espace ${tenantName} est prêt sur School Net Academy.` },
  ];
  if (email) blocks.push({ text: `Identifiant : ${email}` });
  if (temporaryPassword) {
    blocks.push({ text: `Mot de passe provisoire : ${temporaryPassword}` });
    blocks.push({ text: 'Le mot de passe provisoire doit être remplacé lors de la première connexion, avant l’accès au portail.' });
  }
  return {
    subject: `Votre accès School Net Academy — ${tenantName}`,
    html: renderEmail({
      title: 'Bienvenue sur School Net Academy',
      preheader: `Votre espace ${tenantName} est actif.`,
      intro: null,
      blocks,
      cta: { label: 'Accéder à mon espace', url: absolute(loginUrl) },
      footnote: 'Vous recevez cet e-mail parce qu’un compte a été créé pour vous.',
    }),
  };
}

export function resetEmail({ name, link, minutes = 30 }) {
  // Plafond 72 h : les liens d'accès à usage unique peuvent durer jusqu'à 3 jours.
  const duration = Math.min(4320, Math.max(1, Math.floor(Number(minutes) || 30)));
  const durationText = duration >= 120 && duration % 60 === 0 ? `${duration / 60} heures` : `${duration} minutes`;
  const recipientName = String(name ?? '').trim();
  const greeting = recipientName ? `Bonjour ${recipientName},` : 'Bonjour,';
  const expiryCard = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px;background:#f0fdfa;border:1px solid #ccfbf1;border-radius:12px">
      <tr>
        <td width="82" align="center" valign="middle" style="width:82px;padding:16px 8px">
          <span style="display:inline-block;padding:9px 10px;border-radius:9px;background:#ccfbf1;color:#0f766e;font-size:12px;font-weight:700;letter-spacing:.04em">${duration >= 120 && duration % 60 === 0 ? `${duration / 60} H` : `${duration} MIN`}</span>
        </td>
        <td valign="middle" style="padding:16px 16px 16px 4px;color:#334155;font-size:14px;line-height:1.6">
          <strong style="color:#0f172a;font-size:14px">Un lien privé, à usage unique</strong><br>
          Il expire dans ${durationText}. Si vous ne l’avez pas demandé, ignorez ce message.
        </td>
      </tr>
    </table>
  `.trim();

  return {
    subject: 'Réinitialisation de votre mot de passe — School Net Academy',
    html: renderEmail({
      title: 'Sécurisons votre compte',
      preheader: `Votre lien sécurisé expire dans ${durationText}.`,
      intro: `${greeting} nous avons reçu une demande pour choisir un nouveau mot de passe associé à votre compte School Net Academy.`,
      blocks: [{ html: expiryCard }],
      cta: { label: 'Créer mon nouveau mot de passe', url: link, fallbackUrl: link },
      footnote: 'Votre mot de passe ne change pas tant que le lien n’est pas utilisé. Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail et contactez notre assistance en cas de doute.',
    }),
  };
}

export function passwordChangedEmail({ name }) {
  return {
    subject: 'Votre mot de passe a été modifié — School Net Academy',
    html: renderEmail({
      title: 'Mot de passe modifié',
      intro: `Bonjour ${name || ''}, le mot de passe de votre compte vient d’être modifié.`,
      blocks: [{ text: 'Si vous n’êtes pas à l’origine de ce changement, réinitialisez immédiatement votre mot de passe et contactez notre équipe.' }],
      cta: { label: 'Sécuriser mon compte', url: absolute('/mot-de-passe-oublie') },
    }),
  };
}

export function paymentReceiptEmail({ guardianName, studentName, amount, reference, tenantName }) {
  return {
    subject: `Paiement reçu — ${tenantName}`,
    html: renderEmail({
      title: 'Paiement enregistré',
      intro: `Bonjour ${guardianName || ''}, nous confirmons la réception d’un paiement pour ${studentName}.`,
      blocks: [
        { text: `Montant : ${amount}` },
        { text: `Référence : ${reference || '—'}` },
        { text: 'Le reçu est disponible à tout moment dans votre espace parent.' },
      ],
      cta: { label: 'Voir mes paiements', url: absolute('/connexion') },
    }),
  };
}

function newsletterTextWithLinks(text) {
  return String(text ?? '').split(/(https:\/\/[^\s]+)/g).map((part) => {
    if (!part.startsWith('https://')) return escapeHtml(part).replace(/\n/g, '<br>');
    const match = /[),.;!?]+$/.exec(part);
    const trailing = match?.[0] ?? '';
    const candidate = trailing ? part.slice(0, -trailing.length) : part;
    try {
      const url = new URL(candidate);
      if (url.protocol !== 'https:' || url.username || url.password) return escapeHtml(part).replace(/\n/g, '<br>');
      const safe = escapeHtml(url.toString());
      return `<a href="${safe}" style="color:${BRAND.color};text-decoration:underline">${escapeHtml(candidate)}</a>${escapeHtml(trailing)}`;
    } catch { return escapeHtml(part).replace(/\n/g, '<br>'); }
  }).join('');
}

export function newsletterEmail({ subject, body, imageUrl, unsubscribeUrl }) {
  const paragraphs = String(body || '')
    .split(/\n{2,}/)
    .map((block) => `<p style="margin:0 0 16px;color:#334155;font-size:15px;line-height:1.75">${newsletterTextWithLinks(block)}</p>`)
    .join('');
  return {
    subject,
    html: renderEmail({
      title: subject,
      preheader: String(body || '').slice(0, 120),
      intro: null,
      blocks: [
        ...(imageUrl ? [{ html: `<img src="${escapeHtml(imageUrl)}" alt="Illustration de la newsletter" style="display:block;width:100%;max-width:504px;height:auto;border-radius:10px;margin:0 0 20px">` }] : []),
        { html: paragraphs },
      ],
      cta: { label: 'Découvrir School Net Academy', url: absolute('/') },
      footnoteHtml: unsubscribeUrl
        ? `Vous recevez cette lettre car vous êtes abonné. <a href="${escapeHtml(unsubscribeUrl)}" style="color:${BRAND.color}">Se désinscrire</a>.`
        : null,
    }),
  };
}

export const emailBrand = Object.freeze({
  ...BRAND,
  get contact() { return supportContact().email; },
  get phone() { return supportContact().phone; },
});
