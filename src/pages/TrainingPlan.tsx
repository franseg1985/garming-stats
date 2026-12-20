import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts'
import { useActivityStore } from '../stores/activityStore'
import { PLAN_ZONES, addDays, buildPlan, type PlanConfig } from '../data/trainingPlan'
import { activityKind, trackPlan, zoneSeconds, type SessionResult, type WeekResult } from '../utils/planTracking'
import { apiFetch } from '../utils/api'
import { formatDuration } from '../utils/formatters'
import type { ActivityDetail } from '../types/garmin'

function todayLocal(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function scoreColor(score: number): string {
  if (score >= 80) return 'text-emerald-400'
  if (score >= 55) return 'text-amber-400'
  return 'text-red-400'
}

function ZoneBar({ seconds }: { seconds: number[] }) {
  const total = seconds.reduce((a, b) => a + b, 0) || 1
  return (
    <div className="flex h-2.5 w-full rounded overflow-hidden bg-slate-700/40">
      {seconds.map((s, i) => (
        <div
          key={i}
          style={{ width: `${(s / total) * 100}%`, background: PLAN_ZONES[i].color }}
          title={`Z${i + 1}: ${Math.round(s / 60)}′ (${Math.round((s / total) * 100)}%)`}
        />
      ))}
    </div>
  )
}

function SessionRow({ r, zones }: { r: SessionResult; zones: number[] | null }) {
  const { plan, activity, score, status } = r
  return (
    <div className="border border-slate-700/50 rounded-lg p-3 bg-slate-900/40">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-xs text-slate-500">{plan.kind === 'indoor' ? 'Rodillo' : 'Salida MTB'}</div>
          <div className="text-sm font-medium text-slate-200">
            {plan.name} <span className="text-slate-500 font-normal">· {plan.durationMin}′</span>
          </div>
        </div>
        {status === 'done' && score && (
          <div className={`text-lg font-bold tabular-nums ${scoreColor(score.total)}`}>{score.total}</div>
        )}
        {status === 'missed' && <span className="text-xs px-2 py-0.5 rounded bg-red-500/15 text-red-400">No realizada</span>}
        {status === 'pending' && <span className="text-xs px-2 py-0.5 rounded bg-slate-700/50 text-slate-400">Pendiente</span>}
      </div>
      <ul className="mt-2 text-xs text-slate-400 space-y-0.5 list-disc list-inside">
        {plan.structure.map(s => <li key={s}>{s}</li>)}
      </ul>
      {activity && score && (
        <div className="mt-3 pt-3 border-t border-slate-700/50 space-y-2">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
            <Link to={`/activity/${activity.id}`} className="text-blue-400 hover:text-blue-300">
              {activity.startTime.slice(0, 10)} · {activity.title}
            </Link>
            <span>{formatDuration(activity.duration)}</span>
            {activity.avgHR > 0 && <span>FC media {activity.avgHR} ppm</span>}
            {score.focusMin != null && (
              <span>
                En zona objetivo: {Math.round(score.focusMin)}′ / {plan.focusMin}′
              </span>
            )}
          </div>
          {zones && <ZoneBar seconds={zones} />}
          {score.notes.length > 0 && (
            <ul className="text-xs text-amber-300/80 space-y-0.5">
              {score.notes.map(n => <li key={n}>• {n}</li>)}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

function WeekCard({ w, details }: { w: WeekResult; details: Record<number, ActivityDetail> }) {
  const [open, setOpen] = useState(w.state === 'current')
  const done = w.sessions.filter(s => s.status === 'done').length
  return (
    <div
      className={`bg-slate-800/60 border rounded-xl p-4 ${w.state === 'current' ? 'border-blue-500/60' : 'border-slate-700/50'}`}
    >
      <button className="w-full flex items-center justify-between text-left" onClick={() => setOpen(o => !o)}>
        <div>
          <div className="text-sm font-medium text-slate-200">
            Semana {w.week.week} · {w.week.phase}
            {w.week.recovery && <span className="ml-2 text-xs text-sky-400">descarga</span>}
            {w.state === 'current' && <span className="ml-2 text-xs text-blue-400">esta semana</span>}
          </div>
          <div className="text-xs text-slate-500">
            {w.week.start} → {addDays(w.week.start, 6)} · {done}/3 sesiones
          </div>
        </div>
        <div className="flex items-center gap-3">
          {w.compliance != null && (
            <span className={`text-xl font-bold tabular-nums ${scoreColor(w.compliance)}`}>{w.compliance}%</span>
          )}
          <span className="text-slate-500 text-xs">{open ? '▲' : '▼'}</span>
        </div>
      </button>
      {open && (
        <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-3">
          {w.sessions.map(s => (
            <SessionRow key={s.plan.id} r={s} zones={s.activity ? zoneSeconds(details[s.activity.id]) : null} />
          ))}
          {w.extras.length > 0 && (
            <div className="lg:col-span-3 text-xs text-slate-500">
              Extra fuera de plan:{' '}
              {w.extras.map(a => (
                <Link key={a.id} to={`/activity/${a.id}`} className="text-blue-400 hover:text-blue-300 mr-3">
                  {a.startTime.slice(0, 10)} {a.title}
                </Link>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function TrainingPlan() {
  const [config, setConfig] = useState<PlanConfig | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    apiFetch('/data/training_plan.json')
      .then(async res => {
        if (res.status === 404) throw new Error('Falta public/data/training_plan.json. El README explica cómo crearlo.')
        if (!res.ok) throw new Error(`No se pudo cargar el plan (HTTP ${res.status})`)
        setConfig(await res.json())
      })
      .catch((e: Error) => setError(e.message))
  }, [])

  if (!config) return <div className="flex-1 p-4 md:p-6 text-sm text-slate-400">{error ?? 'Cargando plan...'}</div>
  return <PlanView config={config} />
}

function PlanView({ config }: { config: PlanConfig }) {
  const planStart = config.start
  const plan = useMemo(() => buildPlan(config), [config])
  const activities = useActivityStore(s => s.activities)
  const loadDetails = useActivityStore(s => s.loadDetails)
  const details = useActivityStore(s => s.detailCache)
  const today = todayLocal()

  const analysisFrom = addDays(planStart, -84)
  const relevant = useMemo(
    () => activities.filter(a => activityKind(a) && a.startTime.slice(0, 10) >= analysisFrom),
    [activities, analysisFrom],
  )

  useEffect(() => {
    void loadDetails(relevant.map(a => a.id))
  }, [relevant, loadDetails])

  const results = useMemo(
    () => trackPlan(plan, activities, details, today),
    [plan, activities, details, today],
  )

  // Análisis de las 12 semanas previas al plan
  const baseline = useMemo(() => {
    const out = { indoor: { n: 0, sec: 0, z: [0, 0, 0, 0, 0] }, outdoor: { n: 0, sec: 0, z: [0, 0, 0, 0, 0] } }
    for (const a of relevant) {
      if (a.startTime.slice(0, 10) >= planStart) continue
      const k = activityKind(a)!
      out[k].n++
      out[k].sec += a.duration
      const z = zoneSeconds(details[a.id])
      if (z) z.forEach((s, i) => { out[k].z[i] += s })
    }
    return out
  }, [relevant, details, planStart])

  const outZ = baseline.outdoor.z
  const outTotal = outZ.reduce((a, b) => a + b, 0) || 1
  const highPct = Math.round(((outZ[3] + outZ[4]) / outTotal) * 100)
  const lowPct = Math.round(((outZ[0] + outZ[1]) / outTotal) * 100)

  const started = results.filter(r => r.compliance != null)
  const globalCompliance = started.length
    ? Math.round(started.reduce((s, r) => s + (r.compliance ?? 0), 0) / started.length)
    : null
  const doneCount = results.flatMap(r => r.sessions).filter(s => s.status === 'done').length
  const dueCount = results.flatMap(r => r.sessions).filter(s => s.status !== 'pending').length
  const current = results.find(r => r.state === 'current')

  const chartData = useMemo(() => results.map(r => ({
    name: `S${r.week.week}`,
    value: r.compliance ?? 0,
    future: r.compliance == null,
  })), [results])

  return (
    <div className="flex-1 p-4 md:p-6 overflow-y-auto space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-100 mb-1">Plan de entrenamiento</h1>
        <p className="text-sm text-slate-500">
          12 semanas · 2 rodillos + 1 salida MTB por semana · por zonas de FC · inicio {planStart}
        </p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-slate-800/60 border border-slate-700/50 rounded-xl p-4">
          <div className="text-xs text-slate-500 uppercase tracking-wider">Semana actual</div>
          <div className="text-2xl font-bold text-slate-100">
            {current ? `${current.week.week}/12` : today < planStart ? '—' : 'Fin'}
          </div>
          <div className="text-xs text-slate-500">{current?.week.phase}</div>
        </div>
        <div className="bg-slate-800/60 border border-slate-700/50 rounded-xl p-4">
          <div className="text-xs text-slate-500 uppercase tracking-wider">Cumplimiento</div>
          <div className={`text-2xl font-bold ${globalCompliance != null ? scoreColor(globalCompliance) : 'text-slate-400'}`}>
            {globalCompliance != null ? `${globalCompliance}%` : '—'}
          </div>
          <div className="text-xs text-slate-500">media de semanas iniciadas</div>
        </div>
        <div className="bg-slate-800/60 border border-slate-700/50 rounded-xl p-4">
          <div className="text-xs text-slate-500 uppercase tracking-wider">Sesiones hechas</div>
          <div className="text-2xl font-bold text-slate-100">
            {doneCount}
            <span className="text-sm font-normal text-slate-400"> / {dueCount} vencidas</span>
          </div>
          <div className="text-xs text-slate-500">36 en total</div>
        </div>
        <div className="bg-slate-800/60 border border-slate-700/50 rounded-xl p-4">
          <div className="text-xs text-slate-500 uppercase tracking-wider">Esta semana</div>
          <div className="text-2xl font-bold text-slate-100">
            {current ? `${current.sessions.filter(s => s.status === 'done').length}/3` : '—'}
          </div>
          <div className="text-xs text-slate-500">
            {current?.sessions.filter(s => s.status === 'pending').map(s => s.plan.name).join(' · ') || 'completa'}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="bg-slate-800/60 border border-slate-700/50 rounded-xl p-4">
          <h2 className="text-sm font-medium text-slate-200 mb-3">Punto de partida (12 semanas previas)</h2>
          {(['outdoor', 'indoor'] as const).map(k => {
            const b = baseline[k]
            const t = b.z.reduce((x, y) => x + y, 0) || 1
            return (
              <div key={k} className="mb-4">
                <div className="flex flex-wrap justify-between gap-x-3 text-xs text-slate-400 mb-1">
                  <span>{k === 'outdoor' ? 'MTB / exterior' : 'Rodillo'} · {b.n} actividades · {Math.round(b.sec / 3600)} h</span>
                  <span>{b.z.map((s, i) => `Z${i + 1} ${Math.round((s / t) * 100)}%`).join(' · ')}</span>
                </div>
                <ZoneBar seconds={b.z} />
              </div>
            )
          })}
          <p className="text-xs text-slate-400 leading-relaxed">
            En las salidas pasas el <b className="text-amber-400">{highPct}%</b> del tiempo en Z4–Z5 y solo el{' '}
            <b className="text-sky-400">{lowPct}%</b> en Z1–Z2. El plan usa el rodillo para meter Z2 controlada y una sesión de calidad, y limita la Z4–Z5 en la
            salida MTB.
          </p>
        </div>

        <div className="bg-slate-800/60 border border-slate-700/50 rounded-xl p-4">
          <h2 className="text-sm font-medium text-slate-200 mb-3">Zonas de FC (Garmin, FC máx ≈ {config.maxHR})</h2>
          <table className="w-full text-xs">
            <tbody>
              {PLAN_ZONES.map((z, i) => (
                <tr key={z.zone} className="border-b border-slate-700/40">
                  <td className="py-1.5 pr-2"><span className="inline-block w-2.5 h-2.5 rounded-sm mr-2" style={{ background: z.color }} />{z.name}</td>
                  <td className="py-1.5 font-mono text-slate-300 text-right">{config.zones[i][0]}–{config.zones[i][1]} ppm</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3 className="text-xs font-medium text-slate-300 mt-4 mb-1">Cómo se puntúa cada sesión</h3>
          <p className="text-xs text-slate-400 leading-relaxed">
            40% duración + 60% minutos en la zona objetivo. Resta si te pasas de Z4–Z5 en sesiones de fondo o MTB.
            Las actividades sin pulsómetro valen como máximo 70. Cuentan "Ciclismo en sala" como rodillo y
            MTB (o ruta con FC) como salida. Las actividades de <code>excluded.json</code> se excluyen en toda la app.
          </p>
        </div>
      </div>

      <div className="bg-slate-800/60 border border-slate-700/50 rounded-xl p-4">
        <h2 className="text-sm font-medium text-slate-200 mb-3">Cumplimiento semanal</h2>
        <ResponsiveContainer width="100%" height={180}>
          <BarChart data={chartData}>
            <CartesianGrid strokeDasharray="3 3" stroke="#334155" vertical={false} />
            <XAxis dataKey="name" tick={{ fill: '#94a3b8', fontSize: 11 }} />
            <YAxis domain={[0, 100]} tick={{ fill: '#94a3b8', fontSize: 11 }} width={30} />
            <Tooltip
              contentStyle={{ background: '#1e293b', border: '1px solid #334155', fontSize: 12 }}
              formatter={(v) => [`${v}%`, 'Cumplimiento']}
            />
            <Bar dataKey="value" radius={[4, 4, 0, 0]}>
              {chartData.map(d => (
                <Cell key={d.name} fill={d.future ? '#334155' : d.value >= 80 ? '#10b981' : d.value >= 55 ? '#f59e0b' : '#ef4444'} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>

      <div className="space-y-3">
        {results.map(w => <WeekCard key={w.week.week} w={w} details={details} />)}
      </div>
    </div>
  )
}
