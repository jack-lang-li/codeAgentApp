// Live contract checks against the real backend or the frontend dev proxy.
// Credentials are optional environment variables; never print them or cookies.
import { mkdir, writeFile } from 'node:fs/promises'

const baseUrl = process.env.AUTH_TEST_BASE_URL || 'http://127.0.0.1:8080'
const username = process.env.AUTH_TEST_USERNAME
const password = process.env.AUTH_TEST_PASSWORD
const results = []
const cookies = new Map()

async function request(path, options = {}) {
  const headers = new Headers(options.headers)
  if (cookies.size) headers.set('Cookie', [...cookies].map(([key, value]) => `${key}=${value}`).join('; '))
  const response = await fetch(new URL(path, baseUrl), {
    ...options, headers, redirect: 'manual', signal: AbortSignal.timeout(100_000),
  })
  for (const cookie of response.headers.getSetCookie()) {
    const pair = cookie.split(';')[0]
    const equal = pair.indexOf('=')
    const name = pair.slice(0, equal)
    const value = pair.slice(equal + 1)
    if (value) cookies.set(name, value)
    else cookies.delete(name)
  }
  return response
}

function requireValue(condition, message) { if (!condition) throw new Error(message) }
async function check(name, action) {
  try {
    const detail = await action()
    results.push({ name, result: 'passed', ...detail })
    console.log(`PASS ${name}${detail?.status ? ` (HTTP ${detail.status})` : ''}`)
  } catch (error) {
    // HTTP evidence and static diagnostics only; never include request bodies.
    results.push({ name, result: 'failed', message: error.message })
    console.error(`FAIL ${name}: ${error.message}`)
  }
}

async function csrf() {
  const response = await request('/api/auth/csrf')
  requireValue(response.status === 200, `CSRF HTTP ${response.status}`)
  const body = await response.json()
  requireValue(typeof body.headerName === 'string' && typeof body.token === 'string', 'CSRF shape mismatch')
  return { [body.headerName]: body.token }
}

await check('公开健康检查', async () => {
  const response = await request('/actuator/health')
  requireValue(response.status === 200, `HTTP ${response.status}`)
  const body = await response.json()
  requireValue(typeof body.status === 'string', 'missing health status')
  return { status: response.status, health: body.status }
})
await check('未登录查询当前用户', async () => {
  const response = await request('/api/auth/me')
  const body = await response.json()
  requireValue(response.status === 401 && body.code === 'UNAUTHENTICATED', 'expected 401 UNAUTHENTICATED')
  requireValue(!response.headers.has('Location'), 'unexpected login redirect')
  return { status: response.status, code: body.code }
})
await check('登录缺少 CSRF', async () => {
  const response = await request('/api/auth/login', { method: 'POST', body: new URLSearchParams({ username: '__frontend_invalid__', password: 'invalid' }) })
  const body = await response.json()
  requireValue(response.status === 403 && body.code === 'CSRF_INVALID', 'expected 403 CSRF_INVALID')
  return { status: response.status, code: body.code }
})
await check('错误账号/密码', async () => {
  const headers = await csrf()
  const response = await request('/api/auth/login', { method: 'POST', headers, body: new URLSearchParams({ username: '__frontend_invalid__', password: 'invalid' }) })
  const body = await response.json()
  requireValue(response.status === 401 && body.code === 'LOGIN_FAILED', 'expected 401 LOGIN_FAILED')
  return { status: response.status, code: body.code }
})
for (const path of ['/api/chat/chat', '/api/chat/dify']) {
  await check(`未登录业务请求 ${path}`, async () => {
    const headers = { ...await csrf(), 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json, application/problem+json' }
    const response = await request(path, { method: 'POST', headers, body: JSON.stringify({ message: '前端鉴权检查' }) })
    const body = await response.json()
    requireValue(response.status === 401 && body.code === 'UNAUTHENTICATED', 'expected 401 before business execution')
    return { status: response.status, code: body.code }
  })
}

if (username && password) {
  let preLoginCsrf
  await check('真实账号登录成功与当前用户', async () => {
    const headers = await csrf()
    preLoginCsrf = headers
    const response = await request('/api/auth/login', { method: 'POST', headers, body: new URLSearchParams({ username, password }) })
    requireValue(response.status === 204, `login HTTP ${response.status}`)
    const me = await request('/api/auth/me')
    const user = await me.json()
    requireValue(me.status === 200 && user.callerId && user.tenantId && user.callerType === 'USER', 'invalid current caller')
    return { status: response.status }
  })
  await check('登录后旧 CSRF 失效', async () => {
    requireValue(preLoginCsrf, 'no pre-login CSRF available')
    const response = await request('/api/chat/dify', { method: 'POST', headers: { ...preLoginCsrf, 'Content-Type': 'application/json' }, body: '{"message":"不会进入业务"}' })
    const body = await response.json()
    requireValue(response.status === 403 && body.code === 'CSRF_INVALID', 'expected 403 CSRF_INVALID')
    return { status: response.status, code: body.code }
  })
  await check('已登录访问未放行路径', async () => {
    const response = await request('/api/not-registered')
    const body = await response.json()
    requireValue(response.status === 403 && body.code === 'FORBIDDEN', 'expected 403 FORBIDDEN')
    return { status: response.status, code: body.code }
  })
  for (const [path, expected] of [['/api/chat/chat', 'text/event-stream'], ['/api/chat/dify', 'application/json']]) {
    await check(`已登录业务请求 ${path}`, async () => {
      const headers = { ...await csrf(), 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json, application/problem+json' }
      const response = await request(path, { method: 'POST', headers, body: '{"message":"请只回复：联调成功。"}' })
      const contentType = response.headers.get('Content-Type') || ''
      requireValue(response.status === 200 && contentType.includes(expected), `HTTP ${response.status}, unexpected response mode`)
      if (expected === 'application/json') {
        requireValue(typeof (await response.json()).answer === 'string', 'missing answer')
      } else {
        requireValue(response.body, 'empty SSE body')
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let content = ''
        let done = false
        try {
          while (!done) {
            const chunk = await reader.read()
            content += decoder.decode(chunk.value, { stream: !chunk.done })
            if (/event: error\r?\n/.test(content)) throw new Error('SSE business error')
            done = /event: done\r?\ndata: \{\}\r?\n\r?\n/.test(content)
            if (chunk.done) break
          }
          requireValue(done, 'stream did not receive done')
        } finally { void reader.cancel().catch(() => {}); reader.releaseLock() }
      }
      return { status: response.status, contentType }
    })
  }
  await check('退出登录与原会话失效', async () => {
    const previousCookies = new Map(cookies)
    const response = await request('/api/auth/logout', { method: 'POST', headers: await csrf() })
    requireValue(response.status === 204, `logout HTTP ${response.status}`)
    cookies.clear()
    for (const [key, value] of previousCookies) cookies.set(key, value)
    const me = await request('/api/auth/me')
    requireValue(me.status === 401, 'previous session still authenticated')
    cookies.clear()
    return { status: response.status, invalidatedSessionStatus: me.status }
  })
} else {
  results.push({ name: '登录成功、普通403、已登录业务、退出及会话失效', result: 'skipped', reason: '未提供 AUTH_TEST_USERNAME / AUTH_TEST_PASSWORD；不猜测真实密码。' })
  // Clean up the temporary anonymous CSRF session without claiming a user logout test.
  try { await request('/api/auth/logout', { method: 'POST', headers: await csrf() }) } catch { /* diagnostic checks already recorded */ }
}

await mkdir(new URL('../.qa/', import.meta.url), { recursive: true })
await writeFile(new URL('../.qa/backend-verification.json', import.meta.url), `${JSON.stringify({ baseUrl, checkedAt: new Date().toISOString(), results }, null, 2)}\n`)
console.log('已保存不含密码、Cookie、CSRF 令牌的验证结果：.qa/backend-verification.json')
if (results.some((result) => result.result === 'failed')) process.exitCode = 1
