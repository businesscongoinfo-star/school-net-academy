#!/usr/bin/env node
/**
 * Lance l'audit fonctionnel sur une instance éphémère et isolée.
 *
 * `scripts/audit.mjs` reste disponible pour auditer explicitement un serveur
 * existant via BASE. Le contrôle de validation, lui, ne doit jamais modifier
 * une instance partagée ou des données de démonstration persistantes.
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tempDir = await mkdtemp(join(tmpdir(), 'sna-audit-'));
const databaseFile = join(tempDir, 'audit.db');
const reservation = createServer();
await new Promise((resolveListen, reject) => {
  reservation.once('error', reject);
  reservation.listen(0, '127.0.0.1', resolveListen);
});
const port = reservation.address().port;
await new Promise((resolveClose, reject) => reservation.close((error) => error ? reject(error) : resolveClose()));
const base = `http://127.0.0.1:${port}`;

const isolatedEnv = {
  ...process.env,
  NODE_ENV: 'development',
  PORT: String(port),
  DB_FILE: databaseFile,
  DATA_DIR: tempDir,
  SEED_DEMO: '1',
  APP_URL: base,
  SESSION_MODE: 'stateful',
  SESSION_SECRET: 'isolated-audit-session-secret',
  SUPERADMIN_EMAIL: 'superadmin@schoolnet.academy',
  SUPERADMIN_PASSWORD: 'demo1234',
  SUPABASE_URL: '',
  SUPABASE_SERVICE_ROLE_KEY: '',
  SUPABASE_SECRET_KEY: '',
  SUPABASE_PUBLISHABLE_KEY: '',
  NEXT_PUBLIC_SUPABASE_URL: '',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '',
  OPENAI_API_KEY: '',
  MONERAILS_API_KEY: '',
  MONERAILS_WEBHOOK_SECRET: '',
  MONERAILS_BASE_URL: 'https://api.monerails.com/v1',
  RESEND_API_KEY: '',
  BREVO_API_KEY: '',
  SMTP_HOST: '',
  SMTP_USER: '',
  SMTP_PASS: '',
  MAIL_RELAY_URL: '',
  MAIL_RELAY_SECRET: '',
  SMS_PROVIDER: 'none',
  SMS_API_KEY: '',
  BREVO_SMS_API_KEY: '',
  SMS_API_URL: '',
  BREVO_SMS_API_URL: '',
  SMS_USERNAME: '',
  SMS_DEVICE_TOKEN: '',
  GOOGLE_CLIENT_ID: '',
  GOOGLE_CLIENT_SECRET: '',
  FACEBOOK_APP_ID: '',
  FACEBOOK_APP_SECRET: '',
};

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function stop(child, graceMs = 5000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolveExit) => child.once('exit', resolveExit));
  child.kill('SIGTERM');
  const graceful = await Promise.race([exited.then(() => true), sleep(graceMs).then(() => false)]);
  if (graceful) return;
  const killed = new Promise((resolveExit) => child.once('exit', resolveExit));
  child.kill('SIGKILL');
  await Promise.race([killed, sleep(2000)]);
}

async function waitForHealth(child, getSpawnError) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (getSpawnError()) throw getSpawnError();
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Le serveur isolé s'est arrêté avant de démarrer (code ${child.exitCode ?? child.signalCode}).`);
    }
    try {
      const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (response.ok && (await response.json()).ok === true) return;
    } catch { /* Le serveur démarre encore. */ }
    await sleep(250);
  }
  throw new Error('Le serveur isolé ne répond pas à /api/health dans le délai prévu.');
}

function runAudit(child) {
  return new Promise((resolveRun, rejectRun) => {
    const timeout = setTimeout(() => {
      child.kill('SIGTERM');
      resolveRun({ timedOut: true, code: null, signal: null });
    }, 10 * 60_000);
    child.once('error', (error) => {
      clearTimeout(timeout);
      rejectRun(error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timeout);
      resolveRun({ timedOut: false, code, signal });
    });
  });
}

let server = null;
let audit = null;
let brevoMock = null;
let serverSpawnError = null;

try {
  brevoMock = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch { /* réponse invalide */ }
    const valid = req.method === 'POST' && req.url === '/v3/transactionalSMS/sms'
      && req.headers['api-key'] === 'brevo-audit-test-key'
      && String(req.headers['content-type']).includes('application/json')
      && body.sender === 'SchoolNet' && body.recipient === '242061234567'
      && typeof body.content === 'string' && body.content.length > 10
      && body.type === 'transactional' && typeof body.unicodeEnabled === 'boolean';
    res.writeHead(valid ? 201 : 400, { 'content-type': 'application/json' });
    res.end(JSON.stringify(valid ? { messageId: 123456 } : { message: 'Requête SMS Brevo invalide dans le test isolé.' }));
  });
  await new Promise((resolveListen, reject) => {
    brevoMock.once('error', reject);
    brevoMock.listen(0, '127.0.0.1', resolveListen);
  });
  isolatedEnv.BREVO_SMS_API_URL = `http://127.0.0.1:${brevoMock.address().port}/v3/transactionalSMS/sms`;

  server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: isolatedEnv,
    stdio: 'inherit',
  });
  server.on('error', (error) => { serverSpawnError = error; });
  await waitForHealth(server, () => serverSpawnError);
  console.log(`\nAudit isolé → ${base} (base temporaire)\n`);

  audit = spawn(process.execPath, ['scripts/audit.mjs'], {
    cwd: root,
    env: { ...isolatedEnv, BASE: base },
    stdio: 'inherit',
  });
  const result = await runAudit(audit);
  if (result.timedOut) throw new Error('L’audit a dépassé le délai de 10 minutes.');
  if (result.code !== 0) throw new Error(`L’audit a échoué (code ${result.code ?? result.signal}).`);
  console.log('\n✓ Audit terminé sur une base temporaire.');
} catch (error) {
  console.error(`\n✗ Vérification isolée : ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  await stop(audit);
  await stop(server);
  if (brevoMock?.listening) await new Promise((resolveClose) => brevoMock.close(resolveClose));
  await rm(tempDir, { recursive: true, force: true });
}
