import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAuth } from '../src/composables/useAuth'
import { authApi } from '../src/api/auth'
import { ApiError } from '../src/api/http'
import type { SecurityEvent } from '../src/api/http'
import type { CurrentUser } from '../src/types/auth'
import { deferred } from './helpers'

const identity: CurrentUser = { tenantId: 'demo-tenant-1', callerType: 'USER', callerId: 'demo-user-1' }
const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

function setup() {
  let listener: ((event: SecurityEvent) => void) | undefined
  const api = {
    currentUser: vi.fn<typeof authApi.currentUser>().mockResolvedValue(identity),
    login: vi.fn<typeof authApi.login>().mockResolvedValue(undefined),
    logout: vi.fn<typeof authApi.logout>().mockResolvedValue(undefined),
    invalidateCsrf: vi.fn(),
    subscribe: vi.fn<typeof authApi.subscribe>().mockImplementation((next) => { listener = next; return () => { listener = undefined } }),
  }
  const auth = useAuth(api)
  cleanups.push(auth.dispose)
  return { api, auth, event: (event: SecurityEvent) => listener?.(event) }
}

describe('verified user state and view gate', () => {
  it('starts behind a checking gate and only restores a real /me identity', async () => {
    const { api, auth } = setup()
    expect(auth.status.value).toBe('checking')
    expect(auth.user.value).toBeUndefined()
    await auth.restore()
    expect(api.currentUser).toHaveBeenCalledTimes(1)
    expect(auth.status.value).toBe('authenticated')
    expect(auth.user.value).toEqual(identity)
  })

  it('sends an unauthenticated visitor to login', async () => {
    const { api, auth } = setup()
    api.currentUser.mockRejectedValue(new ApiError('请先登录', undefined, 401, 'UNAUTHENTICATED'))
    await auth.restore()
    expect(auth.status.value).toBe('anonymous')
    expect(auth.user.value).toBeUndefined()
  })

  it('does not mount a console on network or identity protocol errors', async () => {
    const { api, auth } = setup()
    api.currentUser.mockRejectedValue(new Error('连接失败'))
    await auth.restore()
    expect(auth.status.value).toBe('unavailable')
    expect(auth.user.value).toBeUndefined()
    expect(auth.error.value).toContain('无法确认登录状态')
  })

  it('waits for /me after the 204 login instead of fabricating a user', async () => {
    const { api, auth } = setup()
    const me = deferred<CurrentUser>()
    api.currentUser.mockReturnValue(me.promise)
    const login = auth.login(' alice ', 'exact password ')
    await Promise.resolve()
    expect(auth.status.value).not.toBe('authenticated')
    expect(auth.user.value).toBeUndefined()
    expect(api.login).toHaveBeenCalledWith('alice', 'exact password ', expect.any(AbortSignal))
    me.resolve(identity)
    await expect(login).resolves.toBe(true)
    expect(auth.status.value).toBe('authenticated')
    expect(auth.busy.value).toBe(false)
  })

  it('shows wrong-password errors and never queries /me as if login succeeded', async () => {
    const { api, auth } = setup()
    api.login.mockRejectedValue(new ApiError('用户名或密码错误', undefined, 401, 'LOGIN_FAILED'))
    await expect(auth.login('alice', 'wrong')).resolves.toBe(false)
    expect(auth.status.value).toBe('anonymous')
    expect(auth.error.value).toBe('用户名或密码错误')
    expect(api.currentUser).not.toHaveBeenCalled()
  })

  it('rejects empty credentials before transmission', async () => {
    const { api, auth } = setup()
    await expect(auth.login(' ', '')).resolves.toBe(false)
    expect(api.login).not.toHaveBeenCalled()
  })

  it('a session-expired response immediately clears the identity and console key', async () => {
    const { auth, event } = setup()
    await auth.restore()
    event({ type: 'unauthenticated', error: new ApiError('请先登录', undefined, 401) })
    expect(auth.status.value).toBe('anonymous')
    expect(auth.user.value).toBeUndefined()
    expect(auth.userKey.value).toBe('')
    expect(auth.notice.value).toContain('登录已失效')
  })

  it('rechecks /me on CSRF_INVALID and distinguishes expiry from a rotated token', async () => {
    const { api, auth, event } = setup()
    await auth.restore()
    event({ type: 'csrf-invalid', error: new ApiError('令牌失效', undefined, 403, 'CSRF_INVALID') })
    await Promise.resolve()
    await Promise.resolve()
    expect(auth.status.value).toBe('authenticated')
    api.currentUser.mockRejectedValue(new ApiError('请先登录', undefined, 401))
    await auth.restore(true)
    expect(auth.status.value).toBe('anonymous')
  })

  it('unmounts the console while logging out and confirms anonymous state only on server success', async () => {
    const { api, auth } = setup()
    await auth.restore()
    const logout = deferred()
    api.logout.mockReturnValue(logout.promise)
    const task = auth.logout()
    expect(auth.status.value).toBe('checking')
    logout.resolve()
    await task
    expect(auth.status.value).toBe('anonymous')
    expect(auth.user.value).toBeUndefined()
    expect(auth.notice.value).toBe('已退出登录。')
    expect(auth.busy.value).toBe(false)
  })

  it('does not claim logout success when the server rejects it', async () => {
    const { api, auth } = setup()
    await auth.restore()
    api.logout.mockRejectedValue(new ApiError('令牌失效', undefined, 403, 'CSRF_INVALID'))
    await auth.logout()
    expect(auth.status.value).toBe('authenticated')
    expect(auth.error.value).toContain('退出未完成')
    expect(auth.notice.value).not.toBe('已退出登录。')
  })

  it('changes the console key when another tab changes the account', async () => {
    const { api, auth } = setup()
    await auth.restore()
    const previous = auth.userKey.value
    api.currentUser.mockResolvedValue({ ...identity, callerId: 'demo-user-2' })
    await auth.restore(true)
    expect(auth.userKey.value).not.toBe(previous)
    expect(api.invalidateCsrf).toHaveBeenCalled()
  })

  it('recognizes an expired session when logout first hits the CSRF filter', async () => {
    const { api, auth } = setup()
    await auth.restore()
    api.logout.mockRejectedValue(new ApiError('安全令牌缺失或已失效', undefined, 403, 'CSRF_INVALID'))
    api.currentUser.mockRejectedValue(new ApiError('请先登录', undefined, 401))
    await auth.logout()
    expect(auth.status.value).toBe('anonymous')
    expect(auth.user.value).toBeUndefined()
  })

  it('ignores a previous session check that completes after a new login', async () => {
    const { api, auth } = setup()
    const old = deferred<CurrentUser>()
    api.currentUser.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ ...identity, callerId: 'new-user' })
    const restore = auth.restore()
    await auth.login('bob', 'password')
    old.resolve(identity)
    await restore
    expect(auth.user.value?.callerId).toBe('new-user')
  })
})
