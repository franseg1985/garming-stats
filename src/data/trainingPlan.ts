// Plan de entrenamiento por zonas de FC: 2 sesiones de rodillo + 1 salida MTB por semana.
// Los datos personales (inicio, FC máxima, zonas y pulsos objetivo) no están en el código:
// se leen de public/data/training_plan.json, que git ignora. Formato en el README.

export const PLAN_ZONES = [
  { zone: 1, name: 'Z1 Recuperación', color: '#64748b' },
  { zone: 2, name: 'Z2 Fondo aeróbico', color: '#3b82f6' },
  { zone: 3, name: 'Z3 Tempo', color: '#22c55e' },
  { zone: 4, name: 'Z4 Umbral', color: '#f59e0b' },
  { zone: 5, name: 'Z5 VO2máx', color: '#ef4444' },
] as const

/** Rango de pulso [mínimo, máximo] en ppm. */
export type BpmRange = [number, number]

export interface PlanConfig {
  /** Lunes de la semana 1 del plan (YYYY-MM-DD). */
  start: string
  maxHR: number
  /** Z1 a Z5, en orden. */
  zones: BpmRange[]
  /** Pulso objetivo de las series. */
  targets: {
    tempo: BpmRange
    tempoLong: BpmRange
    threshold: BpmRange
    thresholdLong: BpmRange
    /** Pulso mínimo. */
    vo2: number
  }
}

export type SessionKind = 'indoor' | 'outdoor'

export interface PlannedSession {
  id: string
  kind: SessionKind
  name: string
  durationMin: number
  structure: string[]
  /** Zonas objetivo de la sesión. */
  focusZones: number[]
  /** Minutos mínimos a acumular en las zonas objetivo. */
  focusMin: number
  /** Zonas que no deben superar capPct del tiempo total (evitar ir "de más"). */
  capZones?: number[]
  capPct?: number
}

export interface PlanWeek {
  week: number
  start: string // lunes YYYY-MM-DD
  phase: string
  recovery: boolean
  sessions: PlannedSession[] // [rodillo A, rodillo B, MTB]
}

const WARMUP = '10′ calentamiento progresivo Z1→Z2'
const COOLDOWN = '5–10′ vuelta a la calma en Z1'

function z2(minutes: number, zone: BpmRange, extra?: string): Omit<PlannedSession, 'id'> {
  return {
    kind: 'indoor',
    name: `Fondo Z2 ${minutes}′`,
    durationMin: minutes,
    structure: [
      WARMUP,
      `${minutes - 15}′ continuos en Z2 (${bpm(zone)}), cadencia 85–95 rpm`,
      ...(extra ? [extra] : []),
      COOLDOWN,
    ],
    focusZones: [2],
    focusMin: Math.round((minutes - 15) * 0.8),
    capZones: [4, 5],
    capPct: 0.05,
  }
}

function intervals(
  name: string,
  reps: number,
  workMin: number,
  restMin: number,
  zones: number[],
  target: string,
): Omit<PlannedSession, 'id'> {
  const work = reps * workMin
  const total = 15 + work + (reps - 1) * restMin + 5
  return {
    kind: 'indoor',
    name,
    durationMin: total,
    structure: [
      WARMUP + ' + 3×30″ cadencia alta',
      `${reps}×${workMin}′ en ${target}, recuperación ${restMin}′ en Z1–Z2`,
      COOLDOWN,
    ],
    focusZones: zones,
    // la FC tarda 1–2′ en subir en cada serie: se exige ~70 % del tiempo de trabajo
    focusMin: Math.round(work * 0.7),
  }
}

function mtb(hours: number, note: string, capPct: number): Omit<PlannedSession, 'id'> {
  return {
    kind: 'outdoor',
    name: `Salida MTB ${hours} h`,
    durationMin: hours * 60,
    structure: [note, 'Llanos y pistas en Z2; subidas en Z3, como mucho Z4 bajo', 'Come y bebe cada 30–40′'],
    focusZones: [2, 3],
    focusMin: Math.round(hours * 60 * (1 - capPct) * 0.75),
    capZones: [4, 5],
    capPct,
  }
}

type Builder = Omit<PlannedSession, 'id'>
const bpm = ([low, high]: BpmRange) => `${low}–${high} ppm`

export function buildPlan({ start, zones, targets }: PlanConfig): PlanWeek[] {
  const fondo = (minutes: number, extra?: string) => z2(minutes, zones[1], extra)
  const tempo = `Z3 (${bpm(targets.tempo)})`
  const tempoLong = `Z3 (${bpm(targets.tempoLong)})`
  const threshold = `Z4 baja (${bpm(targets.threshold)})`
  const thresholdLong = `Z4 baja (${bpm(targets.thresholdLong)})`
  const vo2 = `Z4 alta–Z5 (${targets.vo2}+ ppm)`

  const weeks: { phase: string; recovery?: boolean; a: Builder; b: Builder; c: Builder }[] = [
    // Bloque 1 · Base aeróbica
    { phase: 'Base', a: fondo(50), b: intervals('Tempo 3×8′', 3, 8, 4, [3], tempo), c: mtb(2, 'Rodada controlada: prohibido ir "a tope"', 0.2) },
    { phase: 'Base', a: fondo(60), b: intervals('Tempo 3×10′', 3, 10, 4, [3], tempo), c: mtb(2.5, 'Rodada controlada', 0.2) },
    { phase: 'Base', a: fondo(70), b: intervals('Tempo 2×15′', 2, 15, 5, [3], tempoLong), c: mtb(2.5, 'Rodada controlada', 0.2) },
    { phase: 'Base', recovery: true, a: fondo(45), b: fondo(40, '5×30″ a cadencia 110+ rpm sin subir de Z2'), c: mtb(2, 'Semana de descarga: suave y disfrutar', 0.1) },
    // Bloque 2 · Umbral
    { phase: 'Umbral', a: fondo(60), b: intervals('Umbral 3×8′', 3, 8, 4, [4], threshold), c: mtb(2.5, 'Una subida larga en Z3–Z4, resto Z2', 0.25) },
    { phase: 'Umbral', a: fondo(70), b: intervals('Umbral 3×10′', 3, 10, 5, [4], threshold), c: mtb(3, 'Una o dos subidas en Z4, resto Z2', 0.25) },
    { phase: 'Umbral', a: fondo(75), b: intervals('Umbral 2×15′', 2, 15, 5, [4], thresholdLong), c: mtb(3, 'Fondo largo, subidas en Z3–Z4', 0.25) },
    { phase: 'Umbral', recovery: true, a: fondo(45), b: fondo(40, '5×30″ a cadencia 110+ rpm sin subir de Z2'), c: mtb(2, 'Semana de descarga', 0.1) },
    // Bloque 3 · VO2máx / específico MTB
    { phase: 'VO2máx', a: fondo(75, '3×5′ en Z3 al final del bloque Z2'), b: intervals('VO2 5×3′', 5, 3, 3, [4, 5], vo2), c: mtb(3, 'Ritmo libre; cambios de ritmo en subidas cortas', 0.3) },
    { phase: 'VO2máx', a: fondo(75, '3×5′ en Z3 al final del bloque Z2'), b: intervals('VO2 6×3′', 6, 3, 3, [4, 5], vo2), c: mtb(3, 'Ritmo libre', 0.3) },
    { phase: 'VO2máx', a: fondo(80), b: intervals('VO2 5×4′', 5, 4, 3, [4, 5], vo2), c: mtb(3.5, 'Salida larga de referencia', 0.3) },
    { phase: 'Test', recovery: true, a: fondo(45), b: intervals('Test 20′', 1, 20, 0, [4, 5], 'máximo esfuerzo sostenible (anota FC media)'), c: mtb(2, 'Suave', 0.15) },
  ]

  return weeks.map((w, i) => ({
    week: i + 1,
    start: addDays(start, i * 7),
    phase: w.phase,
    recovery: !!w.recovery,
    sessions: [
      { ...w.a, id: `w${i + 1}-a` },
      { ...w.b, id: `w${i + 1}-b` },
      { ...w.c, id: `w${i + 1}-c` },
    ],
  }))
}

export function addDays(iso: string, days: number): string {
  const d = new Date(iso + 'T00:00:00')
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
