let controlToken: string | null = null
let pendingToken: Promise<string> | null = null

interface ControlSessionResponse {
  success: boolean
  data?: { token?: string }
  error?: string
}

export function getCachedControlToken(): string | null {
  return controlToken
}

export function getControlTokenForRequest(): Promise<string> {
  return initializeControlSession()
}

export async function controlFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const method = (init?.method || 'GET').toUpperCase()
  const headers = new Headers(init?.headers)
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    headers.set('x-ai-factory-control-token', await initializeControlSession())
  }
  return fetch(input, {
    ...init,
    method,
    headers,
    credentials: 'same-origin'
  })
}

export async function initializeControlSession(): Promise<string> {
  if (controlToken) return controlToken
  if (pendingToken) return pendingToken

  pendingToken = (async () => {
    const response = await fetch('/api/v1/control-session', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store'
    })
    const payload = (await response.json().catch(() => null)) as ControlSessionResponse | null
    const token = payload?.data?.token
    if (!response.ok || !payload?.success || typeof token !== 'string' || !token) {
      throw new Error(payload?.error || `Unable to initialize local control session (${response.status})`)
    }
    controlToken = token
    return token
  })()

  try {
    return await pendingToken
  } finally {
    pendingToken = null
  }
}

export function resetControlSessionForTests(): void {
  controlToken = null
  pendingToken = null
}
