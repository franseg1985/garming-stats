import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { ActivitySummary, ActivityDetail, GlobalStats, UserSettings } from '../types/garmin'
import { DEFAULT_SETTINGS } from '../types/garmin'
import { apiFetch } from '../utils/api'

interface ActivityState {
  activities: ActivitySummary[]
  stats: GlobalStats | null
  settings: UserSettings
  loading: boolean
  error: string | null
  detailCache: Record<number, ActivityDetail>

  loadActivities: () => Promise<void>
  loadStats: () => Promise<void>
  updateSettings: (s: Partial<UserSettings>) => void
  loadDetail: (id: number) => Promise<ActivityDetail | null>
  loadDetails: (ids: number[]) => Promise<void>
}

export const useActivityStore = create<ActivityState>()(
  persist(
    (set, get) => ({
      activities: [],
      stats: null,
      settings: DEFAULT_SETTINGS,
      loading: false,
      error: null,
      detailCache: {},

      loadActivities: async () => {
        set({ loading: true, error: null })
        try {
          const res = await apiFetch('/data/activities.json')
          if (!res.ok) throw new Error(`No se encontró /data/activities.json (status ${res.status})`)
          let data: ActivitySummary[] = await res.json()
          // Actividades de otra persona: ids listados en excluded.json
          try {
            const ex = await apiFetch('/data/excluded.json')
            if (ex.ok) {
              const ids = new Set<number>(await ex.json())
              data = data.filter(a => !ids.has(a.id))
            }
          } catch {
            // excluded.json es opcional
          }
          data.sort((a, b) => b.startTime.localeCompare(a.startTime))
          set({ activities: data, loading: false })
        } catch (e) {
          set({ loading: false, error: (e as Error).message })
        }
      },

      loadStats: async () => {
        try {
          const res = await apiFetch('/data/stats.json')
          if (!res.ok) return
          const data: GlobalStats = await res.json()
          set({ stats: data })
        } catch {
          // stats are optional
        }
      },

      updateSettings: (s) => {
        set(state => ({ settings: { ...state.settings, ...s } }))
      },

      // Fetch several details in parallel and commit them in a single update
      loadDetails: async (ids: number[]) => {
        const cache = get().detailCache
        const missing = [...new Set(ids)].filter(id => !cache[id])
        if (missing.length === 0) return
        const loaded = await Promise.all(missing.map(async id => {
          try {
            const res = await apiFetch(`/data/activity_${id}.json`)
            return res.ok ? [id, (await res.json()) as ActivityDetail] as const : null
          } catch {
            return null
          }
        }))
        const found = loaded.filter(x => x !== null)
        if (found.length === 0) return
        set(state => ({ detailCache: { ...state.detailCache, ...Object.fromEntries(found) } }))
      },

      loadDetail: async (id: number) => {
        const cached = get().detailCache[id]
        if (cached) return cached
        try {
          const res = await apiFetch(`/data/activity_${id}.json`)
          if (!res.ok) return null
          const detail: ActivityDetail = await res.json()
          set(state => ({ detailCache: { ...state.detailCache, [id]: detail } }))
          return detail
        } catch {
          return null
        }
      },
    }),
    {
      name: 'garmin-settings',
      partialize: (state) => ({ settings: state.settings }),
    }
  )
)
