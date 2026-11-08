import { computed, ref } from 'vue'
import { authApi } from '../api/auth'
import { ApiError, errorMessage } from '../api/http'
import type { AuthStatus, CurrentUser } from '../types/auth'

export function useAuth(api: typeof authApi = authApi) {
  const status = ref<AuthStatus>('checking')
  const user = ref<CurrentUser>()
  const busy = ref(false)
  const verifying = ref(false)
  const error = ref('')
  const notice = ref('')
  const userKey = computed(() => user.value ? JSON.stringify([user.value.tenantId, user.value.callerType, user.value.callerId]) : '')
  let revision = 0
  let operation: AbortController | undefined
  let verification: Promise<void> | undefined

  function begin() {
    revision += 1
    operation?.abort()
    operation = new AbortController()
    const current = revision
    return { current, signal: AbortSignal.any([operation.signal, AbortSignal.timeout(15_000)]) }
  }

  function anonymous(message = '') {
    revision += 1
    operation?.abort()
    user.value = undefined
    status.value = 'anonymous'
    busy.value = false
    verifying.value = false
    notice.value = message
    error.value = ''
    api.invalidateCsrf()
  }

  async function restore(background = false): Promise<void> {
    if (busy.value) return
    if (background && verification) return verification
    const wasAuthenticated = status.value === 'authenticated'
    const { current, signal } = begin()
    if (!background) status.value = 'checking'
    else verifying.value = true
    error.value = ''
    const task = (async () => {
      try {
        const identity = await api.currentUser(signal)
        if (revision !== current) return
        if (user.value && JSON.stringify(user.value) !== JSON.stringify(identity)) api.invalidateCsrf()
        user.value = identity
        status.value = 'authenticated'
      } catch (failure) {
        if (revision !== current) return
        if (failure instanceof ApiError && failure.status === 401) {
          anonymous(wasAuthenticated ? '登录已失效，请重新登录。' : '')
        } else if (background && wasAuthenticated) {
          // A transient connection error is not proof of logout. Every business
          // request still passes through the real backend security boundary.
          error.value = `暂时无法确认会话状态：${errorMessage(failure)}`
        } else {
          user.value = undefined
          status.value = 'unavailable'
          error.value = `无法确认登录状态：${errorMessage(failure)}`
        }
      } finally {
        if (revision === current) verifying.value = false
      }
    })()
    verification = task
    try { await task } finally { if (verification === task) verification = undefined }
  }

  async function login(username: string, password: string): Promise<boolean> {
    if (busy.value) return false
    if (!username.trim() || !password) { error.value = '请输入用户名和密码。'; return false }
    const { current, signal } = begin()
    busy.value = true
    error.value = ''
    notice.value = ''
    try {
      await api.login(username.trim(), password, signal)
      const identity = await api.currentUser(signal)
      if (revision !== current) return false
      user.value = identity
      status.value = 'authenticated'
      return true
    } catch (failure) {
      if (revision !== current) return false
      user.value = undefined
      status.value = 'anonymous'
      error.value = errorMessage(failure)
      return false
    } finally {
      if (revision === current) busy.value = false
    }
  }

  async function logout(): Promise<void> {
    if (busy.value) return
    const previousUser = user.value
    const { current, signal } = begin()
    busy.value = true
    // Unmount the console now: stop streams and discard user-specific records.
    status.value = 'checking'
    error.value = ''
    try {
      await api.logout(signal)
      if (revision === current) anonymous('已退出登录。')
    } catch (failure) {
      if (revision !== current) return
      if (failure instanceof ApiError && failure.status === 401) anonymous('登录已失效，请重新登录。')
      else {
        if (failure instanceof ApiError && failure.code === 'CSRF_INVALID') {
          try {
            await api.currentUser(signal)
          } catch (verificationFailure) {
            if (revision !== current) return
            if (verificationFailure instanceof ApiError && verificationFailure.status === 401) {
              anonymous('登录已失效，请重新登录。')
              return
            }
          }
          if (revision !== current) return
        }
        user.value = previousUser
        status.value = previousUser ? 'authenticated' : 'anonymous'
        error.value = `退出未完成：${errorMessage(failure)}。请重试退出登录。`
      }
    } finally {
      if (revision === current) busy.value = false
    }
  }

  const unsubscribe = api.subscribe((event) => {
    if (event.type === 'unauthenticated') {
      anonymous(status.value === 'authenticated' || busy.value ? '登录已失效或会话校验失败，请重新登录。' : '')
    } else if (status.value === 'authenticated') {
      // A stale CSRF token may mean the session expired. Probe /me to distinguish
      // that case from CSRF rotation. The original chat POST is never replayed.
      void restore(true)
    }
  })

  function dispose() { revision += 1; operation?.abort(); unsubscribe() }
  return { status, user, userKey, busy, verifying, error, notice, restore, login, logout, dispose }
}
