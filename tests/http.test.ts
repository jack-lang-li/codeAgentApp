import { describe, expect, it, vi } from 'vitest'
import { createHttpClient } from '../src/api/http'
import { deferred } from './helpers'

function csrf(token = 'csrf-value', headerName = 'X-CSRF-TOKEN') { return Response.json({ headerName, token }) }
function problem(status: number, code: string) { return Response.json({ code, detail: code }, { status }) }

describe('Cookie/Session HTTP boundary', () => {
  it('obtains CSRF first, uses the server-provided header, and explicitly sends same-origin cookies', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(csrf('token', 'X-CUSTOM-CSRF')).mockResolvedValueOnce(Response.json({ answer: 'ok' }))
    const client = createHttpClient(fetcher)
    await client.request('/api/chat/chat', { method: 'POST', body: '{"message":"hi"}' })
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual(['/api/auth/csrf', '/api/chat/chat'])
    const options = fetcher.mock.calls[1]?.[1]
    expect(options).toMatchObject({ credentials: 'same-origin', cache: 'no-store', redirect: 'error' })
    expect(new Headers(options?.headers).get('X-CUSTOM-CSRF')).toBe('token')
    expect(new Headers(options?.headers).has('Authorization')).toBe(false)
  })

  it('does not fetch CSRF for read-only requests', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ callerId: 'user' }))
    await createHttpClient(fetcher).request('/api/auth/me')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0]?.[0]).toBe('/api/auth/me')
  })

  it('shares initial token loading, caches it in memory, and invalidates it on session boundaries', async () => {
    let count = 0
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (path) => path === '/api/auth/csrf' ? csrf(String(++count)) : new Response(null, { status: 204 }))
    const client = createHttpClient(fetcher)
    const [first, second] = await Promise.all([client.getCsrf(), client.getCsrf()])
    expect(first.token).toBe(second.token)
    await client.getCsrf()
    expect(count).toBe(1)
    client.invalidateCsrf()
    expect((await client.getCsrf()).token).toBe('2')
  })

  it('does not let one caller cancellation cancel another caller token acquisition', async () => {
    const tokenResponse = deferred<Response>()
    const client = createHttpClient(vi.fn<typeof fetch>().mockReturnValue(tokenResponse.promise))
    const cancelled = new AbortController()
    const first = client.getCsrf(cancelled.signal)
    const second = client.getCsrf()
    cancelled.abort()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    tokenResponse.resolve(csrf())
    await expect(second).resolves.toMatchObject({ token: 'csrf-value' })
  })

  it('discards a token that arrives after a session transition', async () => {
    const oldResponse = deferred<Response>()
    const fetcher = vi.fn<typeof fetch>().mockReturnValueOnce(oldResponse.promise).mockResolvedValueOnce(csrf('new'))
    const client = createHttpClient(fetcher)
    const oldToken = client.getCsrf()
    client.invalidateCsrf()
    oldResponse.resolve(csrf('old'))
    await expect(oldToken).rejects.toMatchObject({ name: 'AbortError' })
    expect((await client.getCsrf()).token).toBe('new')
  })

  it('reports HTTP metadata before throwing a typed 401 and broadcasts session loss', async () => {
    const client = createHttpClient(vi.fn<typeof fetch>().mockResolvedValue(problem(401, 'UNAUTHENTICATED')))
    const listener = vi.fn()
    const onResponse = vi.fn()
    client.subscribe(listener)
    await expect(client.request('/api/auth/me', { onResponse })).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' })
    expect(onResponse).toHaveBeenCalledWith(expect.objectContaining({ status: 401 }))
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ type: 'unauthenticated' }))
  })

  it('does not broadcast a wrong-password login failure as session expiry', async () => {
    const client = createHttpClient(vi.fn<typeof fetch>().mockResolvedValueOnce(csrf()).mockResolvedValueOnce(problem(401, 'LOGIN_FAILED')))
    const listener = vi.fn()
    client.subscribe(listener)
    await expect(client.request('/api/auth/login', { method: 'POST' })).rejects.toMatchObject({ code: 'LOGIN_FAILED' })
    expect(listener).not.toHaveBeenCalled()
  })

  it('distinguishes CSRF_INVALID from FORBIDDEN and never replays the rejected business POST', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(csrf()).mockResolvedValueOnce(problem(403, 'CSRF_INVALID'))
      .mockResolvedValueOnce(csrf('rotated')).mockResolvedValueOnce(problem(403, 'FORBIDDEN'))
    const client = createHttpClient(fetcher)
    const listener = vi.fn()
    client.subscribe(listener)
    await expect(client.request('/api/chat/chat', { method: 'POST' })).rejects.toMatchObject({ code: 'CSRF_INVALID' })
    expect(fetcher.mock.calls.filter(([path]) => path === '/api/chat/chat')).toHaveLength(1)
    expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'csrf-invalid' }))
    await expect(client.request('/api/chat/dify', { method: 'POST' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(new Headers(fetcher.mock.calls[3]?.[1]?.headers).get('X-CSRF-TOKEN')).toBe('rotated')
  })

  it('ignores a late unauthorized response from a previous login generation', async () => {
    const response = deferred<Response>()
    const client = createHttpClient(vi.fn<typeof fetch>().mockReturnValue(response.promise))
    const listener = vi.fn()
    client.subscribe(listener)
    const request = client.request('/api/auth/me')
    client.invalidateCsrf()
    response.resolve(problem(401, 'UNAUTHENTICATED'))
    await expect(request).rejects.toMatchObject({ status: 401 })
    expect(listener).not.toHaveBeenCalled()
  })

  it.each([{}, { headerName: 'X-CSRF-TOKEN', token: '' }, { headerName: 'invalid\nheader', token: 'secret' }])('rejects malformed CSRF replies before sending credentials or business data', async (body) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(body))
    const client = createHttpClient(fetcher)
    await expect(client.request('/api/auth/login', { method: 'POST', body: 'username=alice' })).rejects.toThrow('CSRF 协议错误')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('rejects off-origin URL inputs', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const client = createHttpClient(fetcher)
    await expect(client.request('https://external.invalid/api')).rejects.toThrow('同源相对路径')
    await expect(client.request('//external.invalid/api')).rejects.toThrow('同源相对路径')
    expect(fetcher).not.toHaveBeenCalled()
  })
})
