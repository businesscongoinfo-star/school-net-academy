import { all, run } from './db.js';
import { rest, supabaseConfigured } from './supabase.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_COUNT = 90;
const WEEK_COUNT = 53;
const MONTH_COUNT = 36;
const sharedStorageRequired = () => process.env.NODE_ENV === 'production'
  || Boolean(process.env.VERCEL) || Boolean(process.env.RENDER);

function utcDay(value) {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

function isoWeekKey(day) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((date - yearStart) / DAY_MS) + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function currentBuckets(today = utcDay(new Date())) {
  const day = (offset) => new Date(today.getTime() - offset * DAY_MS).toISOString().slice(0, 10);
  const monday = new Date(today);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const week = (offset) => isoWeekKey(new Date(monday.getTime() - offset * 7 * DAY_MS).toISOString().slice(0, 10));
  const month = (offset) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - offset, 1))
    .toISOString().slice(0, 7);
  return {
    day: Array.from({ length: DAY_COUNT }, (_, index) => day(index)),
    week: Array.from({ length: WEEK_COUNT }, (_, index) => week(index)),
    month: Array.from({ length: MONTH_COUNT }, (_, index) => month(index)),
  };
}

function emptyPeriods() {
  return { day: [], week: [], month: [] };
}

/**
 * Store page-view totals only: never accept or persist a URL, identity, cookie,
 * address, referrer or user-agent. One page open produces one aggregate write.
 * Production uses an atomic Supabase RPC so concurrent app instances share the
 * same counter without publishing a full SQLite snapshot for every view.
 */
export async function recordPageView() {
  if (supabaseConfigured) {
    await rest('/rpc/record_page_view', {
      method: 'POST',
      body: {},
      timeout: 5_000,
    });
    return;
  }
  if (sharedStorageRequired()) throw new Error('Le stockage partagé des vues n’est pas configuré.');

  const day = new Date().toISOString().slice(0, 10);
  run(`INSERT INTO page_view_counts (day, views) VALUES (?, 1)
       ON CONFLICT(day) DO UPDATE SET views = views + 1`, day);
}

function normalizeRpcRows(rows) {
  const periods = emptyPeriods();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!Object.hasOwn(periods, row.period) || typeof row.bucket !== 'string') continue;
    periods[row.period].push({ period: row.bucket, views: Number(row.views) || 0 });
  }
  Object.values(periods).forEach((items) => items.sort((a, b) => b.period.localeCompare(a.period)));
  return periods;
}

function readLocalPageViews() {
  const buckets = currentBuckets();
  const earliestMonth = `${buckets.month.at(-1)}-01`;
  const rows = all(
    'SELECT day, views FROM page_view_counts WHERE day >= ? ORDER BY day DESC',
    earliestMonth,
  );
  const totals = { day: new Map(), week: new Map(), month: new Map() };
  for (const row of rows) {
    const day = String(row.day).slice(0, 10);
    const views = Number(row.views) || 0;
    const week = isoWeekKey(day);
    const month = day.slice(0, 7);
    totals.day.set(day, (totals.day.get(day) ?? 0) + views);
    totals.week.set(week, (totals.week.get(week) ?? 0) + views);
    totals.month.set(month, (totals.month.get(month) ?? 0) + views);
  }
  return Object.fromEntries(Object.entries(buckets).map(([period, values]) => [
    period,
    values.map((value) => ({ period: value, views: totals[period].get(value) ?? 0 })),
  ]));
}

export async function pageViewTotals() {
  if (!supabaseConfigured && sharedStorageRequired()) {
    throw new Error('Le stockage partagé des vues n’est pas configuré.');
  }
  const periods = supabaseConfigured
    ? normalizeRpcRows(await rest('/rpc/get_page_view_totals', { method: 'POST', body: {}, timeout: 5_000 }))
    : readLocalPageViews();
  return { generatedAt: new Date().toISOString(), periods };
}
