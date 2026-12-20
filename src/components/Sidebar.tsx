import { useEffect, useState } from 'react'
import { NavLink } from 'react-router-dom'
import { useActivityStore } from '../stores/activityStore'
import { logout } from '../utils/api'

const NAV = [
  { to: '/', label: 'Dashboard', icon: '◉' },
  { to: '/activities', label: 'Actividades', icon: '▤' },
  { to: '/fitness', label: 'Fitness & Forma', icon: '📈' },
  { to: '/zones', label: 'Zonas', icon: '🔥' },
  { to: '/performance', label: 'Rendimiento', icon: '⚡' },
  { to: '/plan', label: 'Plan rodillo', icon: '🎯' },
  { to: '/records', label: 'Récords', icon: '🏅' },
  { to: '/settings', label: 'Ajustes', icon: '⚙' },
]

export default function Sidebar() {
  const stats = useActivityStore(s => s.stats)
  const activities = useActivityStore(s => s.activities)
  // Solo en móvil: en pantallas md o mayores el menú está siempre visible
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <>
    <header className="md:hidden sticky top-0 z-30 flex items-center gap-2 h-14 px-2 bg-slate-900 border-b border-slate-700/50">
      <button
        onClick={() => setOpen(true)}
        aria-label="Abrir menú"
        aria-expanded={open}
        aria-controls="main-menu"
        className="w-11 h-11 flex items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800"
      >
        <svg viewBox="0 0 24 24" className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
          <path d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>
      <span className="text-blue-400 font-bold tracking-tight">Garmin Stats</span>
    </header>

    {open && <div className="md:hidden fixed inset-0 z-40 bg-black/60" onClick={() => setOpen(false)} />}

    <aside
      id="main-menu"
      className={`w-64 md:w-56 shrink-0 bg-slate-900 border-r border-slate-700/50 flex flex-col h-dvh overflow-y-auto
        fixed inset-y-0 left-0 z-50 transition-[translate,visibility] md:sticky md:top-0 md:z-auto md:translate-x-0 md:visible ${
          open ? 'translate-x-0' : '-translate-x-full invisible'
        }`}
    >
      {/* Logo */}
      <div className="px-5 py-5 border-b border-slate-700/50">
        <div className="text-blue-400 font-bold text-lg tracking-tight">Garmin Stats</div>
        <div className="text-slate-500 text-xs mt-0.5">
          {activities.length > 0 ? `${activities.length} actividades` : 'Sin datos aún'}
        </div>
      </div>

      {/* Nav */}
      <nav className="flex-1 py-4 px-2 space-y-0.5">
        {NAV.map(({ to, label, icon }) => (
          <NavLink
            key={to}
            to={to}
            end={to === '/'}
            onClick={() => setOpen(false)}
            className={({ isActive }) =>
              `flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm transition-colors ${
                isActive
                  ? 'bg-blue-600/20 text-blue-300 font-medium'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
              }`
            }
          >
            <span className="text-base">{icon}</span>
            {label}
          </NavLink>
        ))}
      </nav>

      <button
        onClick={logout}
        className="mx-2 mb-2 flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition-colors"
      >
        <span className="text-base">⏻</span>
        Cerrar sesión
      </button>

      {/* Sync info */}
      {stats && (
        <div className="px-5 py-4 border-t border-slate-700/50">
          <div className="text-xs text-slate-500">
            Última sync
          </div>
          <div className="text-xs text-slate-400 mt-0.5">
            {new Date(stats.syncedAt).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' })}
          </div>
          <div className="mt-3 text-xs text-slate-600 leading-relaxed">
            Para actualizar:<br />
            <code className="text-slate-500">cd fetch && python sync.py</code>
          </div>
        </div>
      )}
    </aside>
    </>
  )
}
