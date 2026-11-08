export class ApiError extends Error {
  constructor(
    message: string,
    public readonly responsePreview?: string,
    public readonly status?: number,
    public readonly code?: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export async function readHttpError(response: Response): Promise<ApiError> {
  const body = await response.text()
  let message = ''
  let code: string | undefined
  try {
    const parsed: unknown = JSON.parse(body)
    if (isObject(parsed)) {
      if (nonBlank(parsed.detail)) message = parsed.detail
      else if (nonBlank(parsed.message)) message = parsed.message
      if (nonBlank(parsed.code)) code = parsed.code
    }
  } catch { /* ordinary text is the next fallback */ }
  message ||= body.trim() || `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`
  return new ApiError(message, body.slice(0, 8000), response.status, code)
}

export interface CsrfToken { headerName: string; token: string }
export type SecurityEvent = { type: 'unauthenticated' | 'csrf-invalid'; error: ApiError }
type RequestOptions = RequestInit & { onResponse?: (response: Response) => void }
type Fetcher = typeof fetch

function waitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return promise
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    promise.then(
      (value) => { signal.removeEventListener('abort', abort); resolve(value) },
      (error: unknown) => { signal.removeEventListener('abort', abort); reject(error) },
    )
  })
}

/** Same-origin Cookie + Session transport. CSRF stays in memory only. */
export function createHttpClient(fetcher: Fetcher = (...args) => fetch(...args)) {
  let generation = 0
  let csrf: CsrfToken | undefined
  let pendingCsrf: Promise<CsrfToken> | undefined
  const listeners = new Set<(event: SecurityEvent) => void>()

  function invalidateCsrf() {
    generation += 1
    csrf = undefined
    pendingCsrf = undefined
  }

  function subscribe(listener: (event: SecurityEvent) => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  async function getCsrf(signal?: AbortSignal | null): Promise<CsrfToken> {
    signal?.throwIfAborted()
    if (csrf) return csrf
    if (!pendingCsrf) {
      const version = generation
      const request = (async () => {
        const response = await fetcher('/api/auth/csrf', {
          method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
          headers: { Accept: 'application/json, application/problem+json' },
          // Shared token fetch has its own deadline. Cancelling a chat must not
          // cancel the token needed by a concurrent logout.
          signal: AbortSignal.timeout(10_000),
        })
        if (!response.ok) throw await readHttpError(response)
        let value: unknown
        try { value = await response.json() } catch { throw new ApiError('CSRF 协议错误：响应不是合法 JSON') }
        if (!isObject(value) || !nonBlank(value.headerName) || !nonBlank(value.token)) {
          throw new ApiError('CSRF 协议错误：响应缺少 headerName 或 token')
        }
        // Header validation errors must never expose token values in the UI.
        try { new Headers({ [value.headerName]: value.token }) } catch { throw new ApiError('CSRF 协议错误：令牌请求头无效') }
        if (generation !== version) throw new DOMException('会话已切换，请重试', 'AbortError')
        csrf = { headerName: value.headerName, token: value.token }
        return csrf
      })()
      pendingCsrf = request
      void request.then(
        () => { if (pendingCsrf === request) pendingCsrf = undefined },
        () => { if (pendingCsrf === request) pendingCsrf = undefined },
      )
    }
    return waitWithSignal(pendingCsrf, signal)
  }

  async function request(path: string, options: RequestOptions = {}): Promise<Response> {
    if (!path.startsWith('/') || path.startsWith('//')) throw new ApiError('API 必须使用同源相对路径')
    const { onResponse, ...init } = options
    const method = (init.method || 'GET').toUpperCase()
    const headers = new Headers(init.headers)
    if (!headers.has('Accept')) headers.set('Accept', 'application/json, application/problem+json')
    const version = generation
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      const token = await getCsrf(init.signal)
      init.signal?.throwIfAborted()
      headers.set(token.headerName, token.token)
    }
    const response = await fetcher(path, {
      ...init, method, headers, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    })
    init.signal?.throwIfAborted()
    onResponse?.(response)
    if (!response.ok) {
      const error = await readHttpError(response)
      init.signal?.throwIfAborted()
      // Do not allow a response from a previous login to expire a new session.
      if (generation === version) {
        if (error.status === 403 && error.code === 'CSRF_INVALID') {
          invalidateCsrf()
          for (const listener of listeners) listener({ type: 'csrf-invalid', error })
        } else if (error.status === 401 && path !== '/api/auth/login') {
          invalidateCsrf()
          for (const listener of listeners) listener({ type: 'unauthenticated', error })
        }
      }
      // Never replay a chat POST automatically, including after CSRF failure.
      throw error
    }
    return response
  }

  return { request, getCsrf, invalidateCsrf, subscribe }
}

export const http = createHttpClient()
