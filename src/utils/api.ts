/** fetch for our own server: sends the user to the login page when the session is gone. */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  // The server requires this header on POST; other sites cannot send it (CSRF)
  headers.set('X-Requested-With', 'garmin-stats')
  const res = await fetch(path, { ...init, headers })
  if (res.status === 401) window.location.assign('/login')
  return res
}

export async function logout(): Promise<void> {
  const res = await apiFetch('/api/logout', { method: 'POST' })
  if (res.ok) window.location.assign('/login')
}
