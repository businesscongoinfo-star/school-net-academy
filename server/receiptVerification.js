import crypto from 'node:crypto';

const DEV_SECRET = 'school-net-academy-stateless-secret';
const ALLOWED_KINDS = new Set(['fee', 'resource']);

function receiptSecret() {
  return process.env.RECEIPT_VERIFY_SECRET || process.env.SESSION_SECRET
    || (process.env.NODE_ENV === 'production' ? '' : DEV_SECRET);
}

/** Jeton signé non réversible, destiné au QR de vérification des reçus. */
export function createReceiptVerificationToken({ kind, schoolId, recordId }) {
  if (!ALLOWED_KINDS.has(kind) || !schoolId || !recordId) return null;
  const secret = receiptSecret();
  if (!secret) return null;
  const payload = Buffer.from(JSON.stringify({ v: 1, kind, schoolId, recordId })).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(`receipt:${payload}`).digest('base64url');
  return `${payload}.${signature}`;
}

export function readReceiptVerificationToken(token) {
  if (typeof token !== 'string' || token.length > 1024) return null;
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra !== undefined) return null;
  const secret = receiptSecret();
  if (!secret) return null;
  const expected = crypto.createHmac('sha256', secret).update(`receipt:${payload}`).digest();
  let received;
  try { received = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) return null;
  try {
    const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (value?.v !== 1 || !ALLOWED_KINDS.has(value.kind)
        || typeof value.schoolId !== 'string' || typeof value.recordId !== 'string'
        || !value.schoolId || !value.recordId) return null;
    return { kind: value.kind, schoolId: value.schoolId, recordId: value.recordId };
  } catch { return null; }
}
