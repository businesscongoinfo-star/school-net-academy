import crypto from 'node:crypto';
import { parseCookies } from './auth.js';

const secret = process.env.SESSION_SECRET || (process.env.NODE_ENV === 'production' ? '' : 'school-net-academy-stateless-secret');
if (!secret) throw new Error('SESSION_SECRET est requis.');
const cookieName = 'sna_google_signup';
const macFor = (body) => crypto.createHmac('sha256', secret).update(`google-signup:${body}`).digest('base64url');
const cookieAttrs = () => `Path=/; HttpOnly; SameSite=Lax${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;

export function googleSignupCookie(profile) {
  const body = Buffer.from(JSON.stringify({ sub: profile.sub, email: profile.email, name: profile.name, exp: Date.now() + 30 * 60 * 1000 })).toString('base64url');
  return `${cookieName}=${body}.${macFor(body)}; ${cookieAttrs()}; Max-Age=1800`;
}
export function clearGoogleSignupCookie() { return `${cookieName}=; ${cookieAttrs()}; Max-Age=0`; }
export function readGoogleSignup(req) {
  const token = parseCookies(req.headers.cookie)[cookieName] || '';
  const parts = token.split('.');
  if (parts.length !== 2 || parts[0].length > 4096) return null;
  const expected = macFor(parts[0]);
  const supplied = parts[1];
  if (supplied.length !== expected.length || !/^[A-Za-z0-9_-]+$/.test(supplied) || !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) return null;
  try {
    const profile = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (typeof profile.sub !== 'string' || !profile.sub || profile.sub.length > 255 || typeof profile.email !== 'string' || profile.email.length > 160 || !Number.isFinite(profile.exp) || profile.exp <= Date.now()) return null;
    return profile;
  } catch { return null; }
}
