/**
 * Moteur de graphiques 3D (WebGL / Three.js) pour les tableaux de bord.
 *
 * Rendu réaliste : éclairage studio (lumière clé + remplissage), matériaux
 * physiques (métal/rugosité), ombres de contact portées sur un sol et
 * apparition animée. Chaque graphique reste interactif : rotation à la souris,
 * survol. Chargé à la demande (import paresseux) et toujours doublé d'un repli
 * 2D côté appelant (charts.tsx).
 */
import { Suspense, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { ContactShadows, Html, OrbitControls, RoundedBox } from '@react-three/drei';
import * as THREE from 'three';
import { useLanguage, translate } from '../lib/language';
import { formatMoney, TONES } from '../lib/format';

const PALETTE = [TONES.primary, TONES.info, TONES.amber, TONES.violet, TONES.success, TONES.danger];
const FR_MONTHS = ['janv', 'févr', 'mars', 'avr', 'mai', 'juin', 'juil', 'août', 'sept', 'oct', 'nov', 'déc'];

/** Libellé de mois localisé court (« août 26 »), identique au graphique 2D. */
function monthLabel(value: string, language: string): string {
  let year: number | null = null;
  let monthIndex: number | null = null;
  const iso = value.match(/^(\d{4})-(\d{1,2})$/);
  if (iso) { year = Number(iso[1]); monthIndex = Number(iso[2]) - 1; }
  else {
    const fr = value.match(/^([a-zà-ÿ.]+)\s+(\d{2,4})$/i);
    if (fr) {
      monthIndex = FR_MONTHS.indexOf(fr[1].replace(/\.$/, '').toLocaleLowerCase('fr-FR'));
      const y = Number(fr[2]); year = y < 100 ? 2000 + y : y;
    }
  }
  if (year === null || monthIndex === null || monthIndex < 0 || monthIndex > 11) return value;
  const locale = language === 'fr' ? 'fr-FR' : language;
  const date = new Date(Date.UTC(year, monthIndex, 1));
  const m = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }).format(date);
  const y = new Intl.DateTimeFormat(locale, { year: '2-digit', timeZone: 'UTC' }).format(date);
  return `${m} ${y}`;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Progression d'apparition partagée (0 → 1) pour l'animation de croissance. */
function useGrow(speed = 1.9) {
  const progress = useRef(0);
  useFrame((_, delta) => {
    if (progress.current < 1) progress.current = Math.min(1, progress.current + delta * speed);
  });
  return progress;
}

function AxisLabel({ position, children }: { position: [number, number, number]; children: React.ReactNode }) {
  return (
    <Html position={position} center zIndexRange={[8, 0]} style={{ pointerEvents: 'none' }}>
      <div className="chart3d-axis">{children}</div>
    </Html>
  );
}

function Tip({ position, children }: { position: [number, number, number]; children: React.ReactNode }) {
  return (
    <Html position={position} center zIndexRange={[30, 0]} style={{ pointerEvents: 'none' }}>
      <div className="chart3d-tip">{children}</div>
    </Html>
  );
}

function Floor() {
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.002, 0]} receiveShadow>
      <planeGeometry args={[40, 40]} />
      <shadowMaterial opacity={0.18} />
    </mesh>
  );
}

/* ----------------------------- Histogramme 3D ----------------------------- */

type Bar = { label: string; value: number; display: string; color: string };

function Bar3D({ bar, x, height, reduced }: { bar: Bar; x: number; height: number; reduced: boolean }) {
  const mesh = useRef<THREE.Group>(null);
  const grow = useGrow();
  const [hovered, setHovered] = useState(false);
  useFrame(() => {
    const h = Math.max(0.001, height * (reduced ? 1 : grow.current));
    if (mesh.current) { mesh.current.scale.y = h; mesh.current.position.y = h / 2; }
  });
  return (
    <group position={[x, 0, 0]}>
      <group ref={mesh}>
        <RoundedBox
          args={[0.58, 1, 0.58]} radius={0.05} smoothness={4} castShadow receiveShadow
          onPointerOver={(e) => { e.stopPropagation(); setHovered(true); }}
          onPointerOut={() => setHovered(false)}
        >
          <meshStandardMaterial color={bar.color} metalness={0.28} roughness={0.32} emissive={bar.color} emissiveIntensity={hovered ? 0.4 : 0.1} />
        </RoundedBox>
      </group>
      {hovered && <Tip position={[0, height + 0.3, 0]}>{bar.label} · <strong>{bar.display}</strong></Tip>}
      <AxisLabel position={[0, -0.26, 0.32]}>{bar.label}</AxisLabel>
    </group>
  );
}

function BarsScene({ series }: { series: Bar[] }) {
  const reduced = prefersReducedMotion();
  const max = Math.max(1, ...series.map((r) => r.value));
  const gap = 0.82;
  const width = (series.length - 1) * gap;
  const scale = Math.min(1, 6 / Math.max(6, width));
  return (
    <group scale={scale} position={[0, -1.15, 0]}>
      <Floor />
      {series.map((bar, i) => (
        <Bar3D key={`${bar.label}-${i}`} bar={bar} x={i * gap - width / 2} height={0.1 + (bar.value / max) * 2.15} reduced={reduced} />
      ))}
    </group>
  );
}

/* ------------------------------- Donut 3D -------------------------------- */

type Seg = { name: string; display: string; raw: number; color: string };

function DonutSegment({ inner, outer, start, end, color, label, value }: {
  inner: number; outer: number; start: number; end: number; color: string; label: string; value: string;
}) {
  const [hovered, setHovered] = useState(false);
  const geometry = useMemo(() => {
    const shape = new THREE.Shape();
    shape.absarc(0, 0, outer, start, end, false);
    shape.absarc(0, 0, inner, end, start, true);
    return new THREE.ExtrudeGeometry(shape, {
      depth: 0.55, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.04, bevelSegments: 3, curveSegments: 72,
    });
  }, [inner, outer, start, end]);
  const mid = (start + end) / 2;
  const pop = hovered ? 0.14 : 0;
  return (
    <group position={[Math.cos(mid) * pop, Math.sin(mid) * pop, hovered ? 0.06 : 0]}>
      <mesh geometry={geometry} castShadow receiveShadow
        onPointerOver={(e) => { e.stopPropagation(); setHovered(true); }}
        onPointerOut={() => setHovered(false)}>
        <meshStandardMaterial color={color} metalness={0.42} roughness={0.24} emissive={color} emissiveIntensity={hovered ? 0.5 : 0.12} />
      </mesh>
      {hovered && <Tip position={[Math.cos(mid) * (outer + 0.2), Math.sin(mid) * (outer + 0.2), 0.7]}>{label} · <strong>{value}</strong></Tip>}
    </group>
  );
}

function DonutScene({ series, reduced }: { series: Seg[]; reduced: boolean }) {
  const group = useRef<THREE.Group>(null);
  const total = Math.max(1, series.reduce((s, r) => s + r.raw, 0));
  useFrame((_, delta) => {
    if (group.current && !reduced) group.current.rotation.z += delta * 0.25;
  });
  let angle = Math.PI / 2;
  const segs = series.map((row) => {
    const sweep = (row.raw / total) * Math.PI * 2;
    const start = angle; const end = angle + Math.max(sweep, 0.015); angle = end;
    return { ...row, start, end };
  });
  return (
    <group rotation={[-0.72, 0, 0]}>
      <group ref={group}>
        {segs.map((seg) => (
          <DonutSegment key={seg.name} inner={1.02} outer={1.8} start={seg.start} end={seg.end} color={seg.color} label={seg.name} value={seg.display} />
        ))}
      </group>
    </group>
  );
}

/* ------------------------------- Aire 3D -------------------------------- */

function AreaScene({ series }: { series: { label: string; value: number }[] }) {
  const reduced = prefersReducedMotion();
  const group = useRef<THREE.Group>(null);
  const grow = useGrow(1.3);
  const max = Math.max(1, ...series.map((r) => r.value));
  const span = 5;
  const step = series.length > 1 ? span / (series.length - 1) : 0;
  const pts = series.map((r, i) => new THREE.Vector2(i * step - span / 2, 0.05 + (r.value / max) * 1.85));
  const geometry = useMemo(() => {
    if (pts.length < 2) return null;
    const shape = new THREE.Shape();
    shape.moveTo(pts[0].x, 0);
    pts.forEach((p) => shape.lineTo(p.x, p.y));
    shape.lineTo(pts[pts.length - 1].x, 0);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.6, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 1, curveSegments: 12 });
    geo.translate(0, 0, -0.3);
    return geo;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series.map((r) => `${r.label}:${r.value}`).join('|')]);
  useFrame(() => { if (group.current) group.current.scale.y = Math.max(0.001, reduced ? 1 : grow.current); });
  if (!geometry) return null;
  const every = series.length > 8 ? 2 : 1;
  return (
    <group position={[0, -1.1, 0]}>
      <Floor />
      <group ref={group}>
        <mesh geometry={geometry} castShadow receiveShadow>
          <meshStandardMaterial color={TONES.primary} metalness={0.3} roughness={0.32} emissive={TONES.primary} emissiveIntensity={0.14} />
        </mesh>
        {pts.map((p, i) => (
          <mesh key={i} position={[p.x, p.y, 0.32]} castShadow>
            <sphereGeometry args={[0.07, 20, 20]} />
            <meshStandardMaterial color="#ffffff" emissive={TONES.info} emissiveIntensity={0.55} metalness={0.2} roughness={0.2} />
          </mesh>
        ))}
      </group>
      {series.map((r, i) => (i % every === 0
        ? <AxisLabel key={r.label + i} position={[i * step - span / 2, -0.22, 0.34]}>{r.label}</AxisLabel>
        : null))}
    </group>
  );
}

/* ------------------------------- Scène ---------------------------------- */

function Stage({ children, camera, rotate = false }: {
  children: React.ReactNode; camera: [number, number, number]; rotate?: boolean;
}) {
  const reduced = prefersReducedMotion();
  return (
    <Canvas shadows dpr={[1, 2]} camera={{ position: camera, fov: 36 }} gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}>
      <ambientLight intensity={0.7} />
      <directionalLight castShadow position={[5, 9, 6]} intensity={1.6} shadow-mapSize-width={1024} shadow-mapSize-height={1024} shadow-camera-near={1} shadow-camera-far={30} />
      <directionalLight position={[-6, 5, -5]} intensity={0.4} color="#cfe0ff" />
      <Suspense fallback={null}>{children}</Suspense>
      <ContactShadows position={[0, -1.17, 0]} opacity={0.32} blur={2.6} far={10} resolution={512} color="#16233f" />
      <OrbitControls makeDefault enablePan={false} enableZoom={false} autoRotate={rotate && !reduced} autoRotateSpeed={0.7} minPolarAngle={0.55} maxPolarAngle={1.45} minAzimuthAngle={-0.9} maxAzimuthAngle={0.9} />
    </Canvas>
  );
}

const TONE_COLORS: Record<string, string> = {
  danger: TONES.danger, amber: TONES.amber, info: TONES.info, success: TONES.success, primary: TONES.primary,
};

export type Chart3DProps =
  | { kind: 'revenue'; data: { month: string; total: number }[] }
  | { kind: 'presence'; data: { month: string; presence: number | null }[] }
  | { kind: 'levels'; data: { level: string; total: number }[] }
  | { kind: 'risk'; data: { label: string; count: number; tone: string }[] }
  | { kind: 'methods'; data: { method: string; total: number; count: number }[] };

export default function Chart3D(props: Chart3DProps) {
  const language = useLanguage();
  const reduced = prefersReducedMotion();
  const t = (source: string) => translate(language, source);

  if (props.kind === 'methods') {
    const series: Seg[] = props.data.map((row, i) => ({
      name: t(row.method), raw: row.total,
      display: formatMoney(row.total, true).replace(' FCFA', ''), color: PALETTE[i % PALETTE.length],
    }));
    const total = props.data.reduce((s, r) => s + r.total, 0);
    return (
      <div className="row gap-20 wrap">
        <div className="chart3d" style={{ width: 200, height: 200, flex: 'none' }}>
          <Stage camera={[0, 1.5, 4.4]} rotate>
            <DonutScene series={series} reduced={reduced} />
          </Stage>
          <div className="chart3d-center">
            <div className="tiny muted">{t('Total')}</div>
            <div className="chart3d-center-value">{formatMoney(total, true).replace(' FCFA', '')}</div>
            <div className="tiny muted">FCFA</div>
          </div>
        </div>
        <div className="legend grow">
          {series.map((row) => (
            <div className="legend-item" key={row.name}>
              <span className="legend-dot" style={{ background: row.color }} />
              <span className="grow">{row.name}</span>
              <span className="strong">{row.display}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (props.kind === 'revenue') {
    const series = props.data.map((r) => ({ label: monthLabel(r.month, language), value: Math.max(0, r.total) }));
    return (
      <div className="chart3d chart3d-block">
        <Stage camera={[2.6, 2.1, 5.6]}>
          <AreaScene series={series} />
        </Stage>
      </div>
    );
  }

  if (props.kind === 'presence') {
    const bars: Bar[] = props.data.map((r) => ({
      label: monthLabel(r.month, language), value: Math.max(0, r.presence ?? 0),
      display: `${Math.round(r.presence ?? 0)} %`, color: TONES.info,
    }));
    return (
      <div className="chart3d chart3d-block">
        <Stage camera={[2.8, 2.3, 5.8]}><BarsScene series={bars} /></Stage>
      </div>
    );
  }

  const bars: Bar[] = props.kind === 'levels'
    ? props.data.map((r) => ({ label: t(r.level), value: Math.max(0, r.total), display: r.total.toLocaleString('fr-FR'), color: TONES.primary }))
    : props.data.map((r) => ({ label: t(r.label), value: Math.max(0, r.count), display: r.count.toLocaleString('fr-FR'), color: TONE_COLORS[r.tone] ?? TONES.primary }));

  return (
    <div className="chart3d chart3d-block">
      <Stage camera={[2.8, 2.4, 5.8]}><BarsScene series={bars} /></Stage>
    </div>
  );
}
