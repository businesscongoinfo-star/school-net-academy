/**
 * Client PawaPay (Merchant API v2, encaissement « deposits » par mobile money).
 *
 * Documentation : https://docs.pawapay.io/v2/docs/welcome
 * - Création : POST /v2/deposits (le client valide sur son téléphone).
 * - Confirmation : GET /v2/deposits/{depositId}. Le callback PawaPay sert seulement
 *   de déclencheur : le statut est toujours relu auprès de PawaPay avant de
 *   considérer le paiement comme reçu.
 * - Jeton : `Authorization: Bearer <jeton>` (un jeton sandbox et un jeton production).
 */
import crypto from 'node:crypto';

export const PAWAPAY_BASE_URLS = {
  sandbox: 'https://api.sandbox.pawapay.io',
  production: 'https://api.pawapay.io',
};

function gatewayError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function baseUrlFor(environment) {
  const url = PAWAPAY_BASE_URLS[environment];
  if (!url) throw gatewayError('Environnement PawaPay inconnu (sandbox ou production).');
  return url;
}

/** Numéro sans « + », espaces ni tirets : chiffres seulement, 8 à 15 chiffres. */
export function normalizeMsisdn(value) {
  const digits = String(value ?? '').replace(/[\s+\-().]/g, '');
  if (!/^\d{8,15}$/.test(digits)) throw gatewayError('Numéro de téléphone invalide pour PawaPay.');
  return digits;
}

export const newDepositId = () => crypto.randomUUID();

async function apiCall(fetchImpl, url, { token, method = 'GET', body = undefined }) {
  if (!token || String(token).length < 8) throw gatewayError('Jeton PawaPay absent.', 400);
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw gatewayError('PawaPay ne répond pas. Réessayez dans un instant.', 503);
  }
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!response.ok) {
    const detail = data?.rejectionReason?.rejectionMessage ?? data?.message ?? data?.errorMessage ?? 'Requête refusée par PawaPay.';
    throw gatewayError(`PawaPay (HTTP ${response.status}) : ${detail}`, response.status >= 500 ? 503 : 400);
  }
  return data;
}

/**
 * Demande un encaissement mobile money. `provider` est le code opérateur PawaPay
 * (fourni par PawaPay pour le pays ; à confirmer dans le tableau de bord).
 */
export async function initiateDeposit({
  token, environment, depositId, phone, provider, amount, currency,
  clientReferenceId, customerMessage, fetchImpl = fetch,
}) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(depositId ?? ''))) {
    throw gatewayError('Identifiant de dépôt PawaPay : UUID v4 requis.');
  }
  if (!provider) throw gatewayError('Opérateur PawaPay requis (code fourni par PawaPay).');
  const message = String(customerMessage ?? '').trim();
  if (message.length < 4 || message.length > 22) throw gatewayError('Message au client : entre 4 et 22 caractères.');
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) throw gatewayError('Montant PawaPay invalide.');
  const deposit = await apiCall(fetchImpl, `${baseUrlFor(environment)}/v2/deposits`, {
    token,
    method: 'POST',
    body: {
      depositId,
      payer: { type: 'MMO', accountDetails: { phoneNumber: normalizeMsisdn(phone), provider } },
      amount: String(amount),
      currency: String(currency ?? '').toUpperCase(),
      clientReferenceId: String(clientReferenceId ?? '').slice(0, 100),
      customerMessage: message,
    },
  });
  return { depositId: deposit?.depositId ?? depositId, status: deposit?.status ?? 'UNKNOWN' };
}

/** Statut réel d'un dépôt auprès de PawaPay. */
export async function getDeposit({ token, environment, depositId, fetchImpl = fetch }) {
  if (!/^[0-9a-f-]{36}$/i.test(String(depositId ?? ''))) throw gatewayError('Identifiant de dépôt PawaPay invalide.');
  const response = await apiCall(fetchImpl, `${baseUrlFor(environment)}/v2/deposits/${depositId}`, { token });
  const data = response?.data ?? null;
  return {
    found: response?.status === 'FOUND' && Boolean(data),
    depositId: data?.depositId ?? null,
    status: data?.status ?? null,
    amount: data?.amount ?? null,
    currency: data?.currency ?? null,
    clientReferenceId: data?.clientReferenceId ?? null,
    providerTransactionId: data?.providerTransactionId ?? null,
  };
}

/** Vrai seulement si le dépôt est COMPLETED ET correspond exactement à la demande. */
export function depositPaid(deposit, expected) {
  return Boolean(deposit?.found)
    && deposit.status === 'COMPLETED'
    && deposit.depositId === expected.depositId
    && String(deposit.currency ?? '').toUpperCase() === String(expected.currency ?? '').toUpperCase()
    && Math.abs(Number(deposit.amount) - Number(expected.amount)) < 0.005
    && String(deposit.clientReferenceId ?? '') === String(expected.clientReferenceId ?? '');
}
