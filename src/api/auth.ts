import { ApiError, http, isObject, nonBlank } from './http'
import type { CurrentUser } from '../types/auth'

async function currentUser(signal?: AbortSignal): Promise<CurrentUser> {
  const response = await http.request('/api/auth/me', { signal: signal || AbortSignal.timeout(10_000) })
  let value: unknown
  try { value = await response.json() } catch { throw new ApiError('用户接口协议错误：响应不是合法 JSON') }
  if (!isObject(value) || !nonBlank(value.tenantId) || !nonBlank(value.callerId)
    || !['USER', 'APPLICATION'].includes(String(value.callerType))) {
    throw new ApiError('用户接口协议错误：缺少有效的 tenantId、callerType 或 callerId')
  }
  return { tenantId: value.tenantId, callerId: value.callerId, callerType: value.callerType as CurrentUser['callerType'] }
}

async function login(username: string, password: string, signal?: AbortSignal): Promise<void> {
  // The pre-login session/token may be old; acquire a fresh masked CSRF value.
  http.invalidateCsrf()
  const response = await http.request('/api/auth/login', {
    method: 'POST', signal: signal || AbortSignal.timeout(10_000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: new URLSearchParams({ username, password }).toString(),
  })
  if (response.status !== 204) throw new ApiError('登录协议错误：预期 HTTP 204', undefined, response.status)
  // Spring changes the session id and invalidates the old CSRF token on login.
  http.invalidateCsrf()
  await http.getCsrf(signal)
}

async function logout(signal?: AbortSignal): Promise<void> {
  const response = await http.request('/api/auth/logout', { method: 'POST', signal: signal || AbortSignal.timeout(10_000) })
  if (response.status !== 204) throw new ApiError('注销协议错误：预期 HTTP 204', undefined, response.status)
  http.invalidateCsrf()
}

export const authApi = {
  currentUser, login, logout,
  subscribe: http.subscribe,
  invalidateCsrf: http.invalidateCsrf,
}
