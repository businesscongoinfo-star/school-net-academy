import { lazy, Suspense, useState } from 'react';
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { useLanguage, translate } from '../lib/language';
import { formatMoney, TONES } from '../lib/format';
import { StaticText } from './static-text';

// Moteur 3D chargé à la demande (Three.js) : n'alourdit pas le bundle initial.
const Chart3D = lazy(() => import('./charts-3d'));

// Détection WebGL : sur un appareil sans 3D, on garde le graphique 2D.
let cached3D: boolean | null = null;
function supports3D(): boolean {
  if (cached3D !== null) return cached3D;
  try {
    const canvas = document.createElement('canvas');
    cached3D = Boolean(window.WebGLRenderingContext
      && (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')));
  } catch { cached3D = false; }
  return cached3D;
}
function useCan3D(): boolean {
  const [can] = useState(() => supports3D());
  return can;
}


type TooltipRow = { value?: number | string };
type TooltipProps = {
  active?: boolean;
  payload?: TooltipRow[];
  label?: string;
};

const FRENCH_MONTHS = ['janv', 'févr', 'mars', 'avr', 'mai', 'juin', 'juil', 'août', 'sept', 'oct', 'nov', 'déc'];

function monthLabel(value: string, language: ReturnType<typeof useLanguage>): string {
  let year: number | null = null;
  let monthIndex: number | null = null;
  const iso = value.match(/^(\d{4})-(\d{1,2})$/);
  if (iso) {
    year = Number(iso[1]);
    monthIndex = Number(iso[2]) - 1;
  } else {
    const french = value.match(/^([a-zà-ÿ.]+)\s+(\d{2,4})$/i);
    if (french) {
      const monthToken = french[1].replace(/\.$/, '').toLocaleLowerCase('fr-FR');
      monthIndex = FRENCH_MONTHS.indexOf(monthToken);
      const parsedYear = Number(french[2]);
      year = parsedYear < 100 ? 2000 + parsedYear : parsedYear;
    }
  }
  if (year === null || monthIndex === null || monthIndex < 0 || monthIndex > 11) return value;
  const locale = language === 'fr' ? 'fr-FR' : language;
  const date = new Date(Date.UTC(year, monthIndex, 1));
  const month = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }).format(date);
  const yearShort = new Intl.DateTimeFormat(locale, { year: '2-digit', timeZone: 'UTC' }).format(date);
  return `${month} ${yearShort}`;
}

function TooltipBox({ label, rows }: { label?: string; rows: { name: string; value: string }[] }) {
  return (
    <div className="chart-tooltip">
      {label && <div className="label">{label}</div>}
      {rows.map((row) => (
        <div key={row.name} className="value">{row.name} · {row.value}</div>
      ))}
    </div>
  );
}

function MoneyTooltip({ active, payload, label }: TooltipProps) {
  const language = useLanguage();
  const t = (source: string) => translate(language, source);
  if (!active || !payload?.length) return null;
  return <TooltipBox label={label} rows={[{ name: t('Encaissé'), value: formatMoney(Number(payload[0].value ?? 0)) }]} />;
}

function CountTooltip({ active, payload, label, rowLabel = 'Nombre' }: TooltipProps & { rowLabel?: string }) {
  const language = useLanguage();
  const t = (source: string) => translate(language, source);
  if (!active || !payload?.length) return null;
  return <TooltipBox label={label} rows={[{ name: t(rowLabel), value: String(payload[0].value ?? 0) }]} />;
}

function MethodTooltip({ active, payload }: TooltipProps) {
  const language = useLanguage();
  const t = (source: string) => translate(language, source);
  if (!active || !payload?.length) return null;
  const row = payload[0] as TooltipRow & { name?: string };
  return <TooltipBox rows={[{ name: t(String(row.name ?? '')), value: formatMoney(Number(row.value ?? 0)) }]} />;
}

function RevenueChart2D({ data }: { data: { month: string; total: number }[] }) {
  const language = useLanguage();
  const localizedData = data.map((row) => ({ ...row, month: monthLabel(row.month, language) }));
  return (
    <div className="chart-wrap">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={localizedData} margin={{ top: 10, right: 8, left: -12, bottom: 0 }}>
          <defs>
            <linearGradient id="revenueFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#1d4390" stopOpacity={0.28} />
              <stop offset="100%" stopColor="#1d4390" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="#eef2f0" vertical={false} />
          <XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#7a8aa3' }} dy={8} />
          <YAxis
            tickLine={false} axisLine={false} width={62}
            tick={{ fontSize: 11, fill: '#7a8aa3' }}
            tickFormatter={(value: number) => (value >= 1_000_000 ? `${(value / 1_000_000).toFixed(0)} M` : `${Math.round(value / 1000)} k`)}
          />
          <Tooltip cursor={{ stroke: '#cfd4e0', strokeWidth: 1 }} content={<MoneyTooltip />} />
          <Area
            type="monotone" dataKey="total" stroke="#1d4390" strokeWidth={2.4}
            fill="url(#revenueFill)" dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: '#fff' }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

const METHOD_COLORS = [TONES.primary, TONES.info, TONES.amber, TONES.violet, TONES.success, TONES.danger];

function MethodDonut2D({ data }: { data: { method: string; total: number; count: number }[] }) {
  const language = useLanguage();
  const t = (source: string) => translate(language, source);
  const total = data.reduce((sum, row) => sum + row.total, 0);
  return (
    <div className="row gap-20 wrap">
      <div style={{ position: 'relative', width: 168, height: 168, flex: 'none' }}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={data} dataKey="total" nameKey="method" innerRadius={56} outerRadius={80} paddingAngle={2} stroke="none">
              {data.map((entry, index) => (
                <Cell key={entry.method} fill={METHOD_COLORS[index % METHOD_COLORS.length]} />
              ))}
            </Pie>
            <Tooltip content={<MethodTooltip />} />
          </PieChart>
        </ResponsiveContainer>
        <div style={{ position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', textAlign: 'center', pointerEvents: 'none' }}>
          <div className="tiny muted">{t('Total')}</div>
          <div style={{ fontFamily: 'var(--font-display)', fontWeight: 600, fontSize: 15 }}>
            {formatMoney(total, true).replace(' FCFA', '')}
          </div>
          <div className="tiny muted">{<StaticText source={"FCFA"} />}</div>
        </div>
      </div>
      <div className="legend grow">
        {data.map((row, index) => (
          <div className="legend-item" key={row.method}>
            <span className="legend-dot" style={{ background: METHOD_COLORS[index % METHOD_COLORS.length] }} />
            <span className="grow">{t(row.method)}</span>
            <span className="strong">{formatMoney(row.total, true).replace(' FCFA', '')}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function LevelBars2D({ data }: { data: { level: string; total: number }[] }) {
  const language = useLanguage();
  const t = (source: string) => translate(language, source);
  const localizedData = data.map((row) => ({ ...row, displayLevel: t(row.level) }));
  return (
    <div className="chart-wrap" style={{ height: 210 }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={localizedData} margin={{ top: 10, right: 4, left: -22, bottom: 0 }} barCategoryGap="32%">
          <CartesianGrid stroke="#eef2f0" vertical={false} />
          <XAxis dataKey="displayLevel" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#7a8aa3' }} dy={6} />
          <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#7a8aa3' }} allowDecimals={false} />
          <Tooltip cursor={{ fill: 'rgba(29,67,144,0.06)' }} content={<CountTooltip rowLabel="Élèves" />} />
          <Bar dataKey="total" fill="#1d4390" radius={[6, 6, 0, 0]} maxBarSize={38} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/* ------------------------- Analyses avancées ------------------------- */

function RateTooltip({ active, payload, label }: TooltipProps) {
  const language = useLanguage();
  const t = (source: string) => translate(language, source);
  if (!active || !payload?.length) return null;
  const value = payload[0].value;
  return <TooltipBox label={label} rows={[{ name: t('Présence'), value: `${Number(value ?? 0)} %` }]} />;
}

/** Taux de présence mensuel (%). Les mois sans pointage ne sont pas dessinés. */
function PresenceChart2D({ data }: { data: { month: string; presence: number | null }[] }) {
  const language = useLanguage();
  const localizedData = data.map((row) => ({ ...row, month: monthLabel(row.month, language) }));
  return (
    <div className="chart-wrap" style={{ height: 200 }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={localizedData} margin={{ top: 10, right: 4, left: -24, bottom: 0 }} barCategoryGap="34%">
          <CartesianGrid stroke="#eef2f0" vertical={false} />
          <XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#7a8aa3' }} dy={6} />
          <YAxis domain={[0, 100]} tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#7a8aa3' }} />
          <Tooltip cursor={{ fill: 'rgba(29,67,144,0.06)' }} content={<RateTooltip />} />
          <Bar dataKey="presence" fill="#1d4390" radius={[6, 6, 0, 0]} maxBarSize={40} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Répartition des risques : critique / élevé / modéré. */
function RiskBars2D({ data }: { data: { label: string; count: number; tone: string }[] }) {
  const language = useLanguage();
  const t = (source: string) => translate(language, source);
  const localizedData = data.map((row) => ({ ...row, displayLabel: t(row.label) }));
  const colors: Record<string, string> = { danger: TONES.danger, amber: TONES.amber, info: TONES.info, success: TONES.success };
  return (
    <div className="chart-wrap" style={{ height: 180 }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={localizedData} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 0 }} barCategoryGap="26%">
          <CartesianGrid stroke="#eef2f0" horizontal={false} />
          <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#7a8aa3' }} />
          <YAxis type="category" dataKey="displayLabel" width={72} tickLine={false} axisLine={false} tick={{ fontSize: 11.5, fill: '#55657d' }} />
          <Tooltip cursor={{ fill: 'rgba(29,67,144,0.06)' }} content={<CountTooltip />} />
          <Bar dataKey="count" radius={[0, 6, 6, 0]} maxBarSize={26}>
            {data.map((row) => <Cell key={row.label} fill={colors[row.tone] ?? TONES.primary} />)}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}


/* ------------------------- Enrobage 3D (repli 2D) ------------------------- */
// Chaque graphique s'affiche en 3D (WebGL) par défaut. Pendant le chargement du
// moteur, ou sur un appareil sans WebGL, la version 2D reste affichée.

export function RevenueChart({ data }: { data: { month: string; total: number }[] }) {
  if (!useCan3D()) return <RevenueChart2D data={data} />;
  return <Suspense fallback={<RevenueChart2D data={data} />}><Chart3D kind="revenue" data={data} /></Suspense>;
}

export function MethodDonut({ data }: { data: { method: string; total: number; count: number }[] }) {
  if (!useCan3D()) return <MethodDonut2D data={data} />;
  return <Suspense fallback={<MethodDonut2D data={data} />}><Chart3D kind="methods" data={data} /></Suspense>;
}

export function LevelBars({ data }: { data: { level: string; total: number }[] }) {
  if (!useCan3D()) return <LevelBars2D data={data} />;
  return <Suspense fallback={<LevelBars2D data={data} />}><Chart3D kind="levels" data={data} /></Suspense>;
}

export function PresenceChart({ data }: { data: { month: string; presence: number | null }[] }) {
  if (!useCan3D()) return <PresenceChart2D data={data} />;
  return <Suspense fallback={<PresenceChart2D data={data} />}><Chart3D kind="presence" data={data} /></Suspense>;
}

export function RiskBars({ data }: { data: { label: string; count: number; tone: string }[] }) {
  if (!useCan3D()) return <RiskBars2D data={data} />;
  return <Suspense fallback={<RiskBars2D data={data} />}><Chart3D kind="risk" data={data} /></Suspense>;
}
