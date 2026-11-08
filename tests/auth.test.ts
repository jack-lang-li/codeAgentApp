import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authApi } from '../src/api/auth'
import { http } from '../src/api/http'

beforeEach(() => http.invalidateCsrf())
afterEach(() => vi.unstubAllGlobals())
const user = { tenantId: 'demo-tenant-1', callerType: 'USER', callerId: 'demo-user-1' }

describe('actual Spring Security auth contract', () => {
  it('form-encodes credentials, requires 204, and reloads CSRF after login rotation', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ headerName: 'X-CSRF-TOKEN', token: 'before-login' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ headerName: 'X-CSRF-TOKEN', token: 'after-login' }))
    vi.stubGlobal('fetch', fetcher)
    await authApi.login('alice', '密码 &+=123')
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual(['/api/auth/csrf', '/api/auth/login', '/api/auth/csrf'])
    const options = fetcher.mock.calls[1]?.[1]
    expect(new Headers(options?.headers).get('Content-Type')).toContain('application/x-www-form-urlencoded')
    const form = new URLSearchParams(String(options?.body))
    expect([...form.keys()]).toEqual(['username', 'password'])
    expect(form.get('password')).toBe('密码 &+=123')
    expect(new Headers(options?.headers).get('X-CSRF-TOKEN')).toBe('before-login')
    expect((await http.getCsrf()).token).toBe('after-login')
  })

  it('does not treat a JSON response with a fabricated token as login success', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ headerName: 'X-CSRF-TOKEN', token: 'before' }))
      .mockResolvedValueOnce(Response.json({ token: 'not-the-backend-contract' })))
    await expect(authApi.login('alice', 'password')).rejects.toThrow('预期 HTTP 204')
  })

  it('reads the server CallerContext and does not invent username, roles, or permissions', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...user, ignored: true })))
    await expect(authApi.currentUser()).resolves.toEqual(user)
  })

  it.each([{}, { ...user, callerId: '' }, { ...user, callerType: 'ADMIN' }])('rejects incomplete or unsupported identity data', async (identity) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json(identity)))
    await expect(authApi.currentUser()).rejects.toThrow('用户接口协议错误')
  })

  it('POSTs logout with CSRF and discards the old token only after server success', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ headerName: 'X-CSRF-TOKEN', token: 'old' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ headerName: 'X-CSRF-TOKEN', token: 'new-anonymous' }))
    vi.stubGlobal('fetch', fetcher)
    await authApi.logout()
    expect(fetcher.mock.calls[1]?.[0]).toBe('/api/auth/logout')
    expect(fetcher.mock.calls[1]?.[1]?.method).toBe('POST')
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('X-CSRF-TOKEN')).toBe('old')
    expect((await http.getCsrf()).token).toBe('new-anonymous')
  })
})
