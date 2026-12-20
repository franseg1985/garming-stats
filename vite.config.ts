import { spawn, type ChildProcess } from 'node:child_process'
import { createConnection } from 'node:net'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const API_PORT = process.env.API_PORT ?? '8787'

// Dev only: start server/server.py (sync API) alongside the Vite dev server.
// The process lives in globalThis so Vite config reloads reuse it instead of racing.
const g = globalThis as { __garminSyncApi?: ChildProcess }

function syncApi(): Plugin {
  return {
    name: 'garmin-sync-api',
    apply: 'serve',
    async configureServer(server) {
      const current = g.__garminSyncApi
      if (current && current.exitCode === null && !current.killed) return

      const inUse = await new Promise<boolean>(resolve => {
        const sock = createConnection({ host: '127.0.0.1', port: Number(API_PORT) })
        sock.once('connect', () => { sock.destroy(); resolve(true) })
        sock.once('error', () => resolve(false))
      })
      if (inUse) {
        server.config.logger.info(`[sync-api] port ${API_PORT} already in use, reusing it`)
        return
      }

      const proc = spawn(process.env.PYTHON ?? 'python3', ['server/server.py'], {
        env: { ...process.env, HOST: '127.0.0.1', PORT: API_PORT },
        stdio: 'inherit',
      })
      proc.on('error', e => server.config.logger.error(`[sync-api] ${e.message}`))
      g.__garminSyncApi = proc
      process.once('exit', () => proc.kill())
    },
  }
}

export default defineConfig({
  plugins: [tailwindcss(), react(), syncApi()],
  server: {
    // /data goes through the API too, so the login also applies in dev
    proxy: Object.fromEntries(
      ['/api', '/data', '/login'].map(path => [path, `http://127.0.0.1:${API_PORT}`]),
    ),
  },
})
