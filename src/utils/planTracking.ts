import type { ActivityDetail, ActivitySummary } from '../types/garmin'
import { addDays, type PlannedSession, type PlanWeek } from '../data/trainingPlan'

export type ActivityKind = 'indoor' | 'outdoor' | null

/** Rodillo = "Ciclismo en sala"; salida = MTB, o ruta con FC. */
export function activityKind(a: ActivitySummary): ActivityKind {
  const t = a.title.toLowerCase()
  if (t.includes('en sala')) return 'indoor'
  if (t.includes('montaña')) return 'outdoor'
  if (t.includes('ruta') && a.avgHR > 0) return 'outdoor'
  return null
}

export interface SessionScore {
  total: number // 0–100
  durationRatio: number
  focusMin: number | null // minutos reales en zonas objetivo (null = sin FC)
  capPct: number | null // % real en zonas limitadas
  capExceeded: boolean
  noHR: boolean
  notes: string[]
}

export function zoneSeconds(detail: ActivityDetail | undefined): number[] | null {
  if (!detail?.hrZones?.length) return null
  const z = [0, 0, 0, 0, 0]
  for (const hz of detail.hrZones) if (hz.zone >= 1 && hz.zone <= 5) z[hz.zone - 1] += hz.seconds
  return z.some(s => s > 0) ? z : null
}

export function scoreSession(
  plan: PlannedSession,
  act: ActivitySummary,
  detail: ActivityDetail | undefined,
): SessionScore {
  const notes: string[] = []
  const durMin = act.duration / 60
  const durationRatio = durMin / plan.durationMin
  const durScore = durationRatio >= 1 ? (durationRatio > 1.5 ? 0.85 : 1) : Math.max(0, durationRatio)
  if (durationRatio < 0.85) notes.push(`Duración corta: ${Math.round(durMin)}′ de ${plan.durationMin}′`)
  if (durationRatio > 1.5) notes.push('Bastante más larga de lo previsto')

  const z = zoneSeconds(detail)
  if (!z) {
    notes.push('Sin datos de FC: solo se valora la duración')
    return {
      total: Math.round(durScore * 70),
      durationRatio,
      focusMin: null,
      capPct: null,
      capExceeded: false,
      noHR: true,
      notes,
    }
  }

  const total = z.reduce((a, b) => a + b, 0)
  const focusMin = plan.focusZones.reduce((s, zn) => s + z[zn - 1], 0) / 60
  let zoneScore = Math.min(1, focusMin / plan.focusMin)
  if (zoneScore < 0.8) {
    notes.push(`Poco tiempo en Z${plan.focusZones.join('–Z')}: ${Math.round(focusMin)}′ de ${plan.focusMin}′`)
    const high = plan.focusZones[plan.focusZones.length - 1]
    const above = z.slice(high).reduce((a, b) => a + b, 0) / 60
    const below = z.slice(0, plan.focusZones[0] - 1).reduce((a, b) => a + b, 0) / 60
    if (above > below && above > 3) notes.push(`Ibas por encima: ${Math.round(above)}′ sobre la zona objetivo`)
    // en series, el tiempo bajo zona (calentamiento, recuperaciones) es normal
    else if (below > 3 && plan.capZones) notes.push(`Ibas por debajo: ${Math.round(below)}′ bajo la zona objetivo`)
  }

  let capPct: number | null = null
  let capExceeded = false
  if (plan.capZones && plan.capPct != null && total > 0) {
    capPct = plan.capZones.reduce((s, zn) => s + z[zn - 1], 0) / total
    if (capPct > plan.capPct) {
      capExceeded = true
      zoneScore *= Math.max(0.4, 1 - (capPct - plan.capPct) * 2)
      notes.push(
        `Demasiado en Z${plan.capZones.join('–Z')}: ${Math.round(capPct * 100)}% (máx ${Math.round(plan.capPct * 100)}%)`,
      )
    }
  }

  return {
    total: Math.round(100 * (0.4 * durScore + 0.6 * zoneScore)),
    durationRatio,
    focusMin,
    capPct,
    capExceeded,
    noHR: false,
    notes,
  }
}

export interface SessionResult {
  plan: PlannedSession
  activity: ActivitySummary | null
  score: SessionScore | null
  status: 'done' | 'missed' | 'pending'
}

export interface WeekResult {
  week: PlanWeek
  state: 'past' | 'current' | 'future'
  sessions: SessionResult[]
  extras: ActivitySummary[]
  compliance: number | null // 0–100 media de las sesiones (las no hechas cuentan 0)
}

function localDate(a: ActivitySummary): string {
  return a.startTime.slice(0, 10)
}

/** Asigna actividades reales a sesiones planificadas buscando la combinación con mejor nota. */
function assign(
  plans: PlannedSession[],
  acts: ActivitySummary[],
  details: Record<number, ActivityDetail>,
): (ActivitySummary | null)[] {
  let best: (ActivitySummary | null)[] = plans.map(() => null)
  let bestScore = -1
  const used = new Set<number>()
  const current: (ActivitySummary | null)[] = []
  const rec = (i: number, acc: number) => {
    if (i === plans.length) {
      if (acc > bestScore) {
        bestScore = acc
        best = [...current]
      }
      return
    }
    // dejar la sesión vacía
    current.push(null)
    rec(i + 1, acc)
    current.pop()
    for (const a of acts) {
      if (used.has(a.id)) continue
      used.add(a.id)
      current.push(a)
      // +1000 para preferir siempre cubrir más sesiones
      rec(i + 1, acc + 1000 + scoreSession(plans[i], a, details[a.id]).total)
      current.pop()
      used.delete(a.id)
    }
  }
  rec(0, 0)
  return best
}

export function trackPlan(
  plan: PlanWeek[],
  activities: ActivitySummary[],
  details: Record<number, ActivityDetail>,
  today: string,
): WeekResult[] {
  const mine = activities.filter(a => activityKind(a))
  return plan.map(week => {
    const end = addDays(week.start, 6)
    const state = today > end ? 'past' : today >= week.start ? 'current' : 'future'
    const inWeek = mine.filter(a => localDate(a) >= week.start && localDate(a) <= end)
    const sessions: SessionResult[] = []
    const usedIds = new Set<number>()
    for (const kind of ['indoor', 'outdoor'] as const) {
      const plans = week.sessions.filter(s => s.kind === kind)
      const acts = inWeek.filter(a => activityKind(a) === kind)
      const chosen = assign(plans, acts, details)
      plans.forEach((p, i) => {
        const act = chosen[i]
        if (act) usedIds.add(act.id)
        sessions.push({
          plan: p,
          activity: act,
          score: act ? scoreSession(p, act, details[act.id]) : null,
          status: act ? 'done' : state === 'past' ? 'missed' : 'pending',
        })
      })
    }
    sessions.sort((a, b) => week.sessions.indexOf(a.plan) - week.sessions.indexOf(b.plan))
    const extras = inWeek.filter(a => !usedIds.has(a.id))
    const compliance =
      state === 'future'
        ? null
        : state === 'current' && sessions.every(s => s.status === 'pending')
          ? null
          : Math.round(
              sessions
                .filter(s => s.status !== 'pending')
                .reduce((sum, s) => sum + (s.score?.total ?? 0), 0) /
                Math.max(1, sessions.filter(s => s.status !== 'pending').length),
            )
    return { week, state, sessions, extras, compliance }
  })
}
