import { useCallback, useEffect, useRef, useState } from 'react'
import { useActivityStore } from '../stores/activityStore'
import { apiFetch } from '../utils/api'

interface SyncStatus {
  running: boolean
  exitCode: number | null
  startedAt: number | null
  finishedAt: number | null
  log: string[]
}

type Phase = 'idle' | 'running' | 'ok' | 'error'

export default function SyncButton() {
  const loadActivities = useActivityStore(s => s.loadActivities)
  const loadStats = useActivityStore(s => s.loadStats)
  const [phase, setPhase] = useState<Phase>('idle')
  const [message, setMessage] = useState<string | null>(null)
  const timer = useRef<number | null>(null)

  const stopPolling = () => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
  }

  const poll = useCallback(async () => {
    try {
      const res = await apiFetch('/api/sync')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const st: SyncStatus = await res.json()
      if (st.running) {
        setPhase('running')
        setMessage(st.log.at(-1) ?? null)
        timer.current = window.setTimeout(poll, 2000)
        return
      }
      if (st.exitCode === 0) {
        setPhase('ok')
        setMessage('Sincronizado')
        useActivityStore.setState({ detailCache: {} })
        await Promise.all([loadActivities(), loadStats()])
      } else {
        setPhase('error')
        setMessage(st.log.at(-1) ?? `Error (código ${st.exitCode})`)
      }
    } catch (e) {
      setPhase('error')
      setMessage((e as Error).message)
    }
  }, [loadActivities, loadStats])

  // If a sync is already running (e.g. started from another tab), follow it
  useEffect(() => {
    apiFetch('/api/sync')
      .then(r => (r.ok ? r.json() : null))
      .then((st: SyncStatus | null) => {
        if (st?.running) {
          setPhase('running')
          poll()
        }
      })
      .catch(() => {})
    return stopPolling
  }, [poll])

  const start = async () => {
    stopPolling()
    setPhase('running')
    setMessage('Iniciando...')
    try {
      const res = await apiFetch('/api/sync', { method: 'POST' })
      if (res.status !== 202 && res.status !== 409) throw new Error(`HTTP ${res.status}`)
      timer.current = window.setTimeout(poll, 1000)
    } catch (e) {
      setPhase('error')
      setMessage((e as Error).message)
    }
  }

  const running = phase === 'running'
  const color =
    phase === 'error' ? 'text-red-300 border-red-800/60'
    : phase === 'ok' ? 'text-green-300 border-green-800/60'
    : 'text-slate-200 border-slate-700'

  return (
    <div className="flex flex-col items-end gap-1 max-w-xs">
      <button
        onClick={start}
        disabled={running}
        className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border bg-slate-900/70 text-xs font-medium hover:bg-slate-800 disabled:opacity-70 disabled:cursor-wait transition ${color}`}
        title="Descargar actividades nuevas de Garmin Connect"
      >
        <svg viewBox="0 0 24 24" className={`w-4 h-4 ${running ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" strokeWidth={2}>
          <path d="M21 12a9 9 0 1 1-3-6.7L21 8" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M21 3v5h-5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {running ? 'Sincronizando...' : 'Sincronizar'}
      </button>
      {message && phase !== 'idle' && (
        <div className="text-[10px] text-slate-500 truncate max-w-full" title={message}>{message}</div>
      )}
    </div>
  )
}
