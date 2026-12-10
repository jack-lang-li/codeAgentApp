import type {
  ChatChannelCode,
  ChatHandlers,
  ChatMode,
  ChatRequest,
  ConversationDetail,
  ConversationMessageItem,
  ConversationSummary,
  CreateConversationRequest,
  ResponseMetadata,
  ResponseMode,
  SseEvent,
  ToolTraceItem,
} from '../types/chat'
import { MODES } from '../types/chat'
import { createSseParser } from '../utils/sse'
import { ApiError as ChatApiError, errorMessage, http, isObject, nonBlank, readHttpError } from './http'
export { ApiError as ChatApiError, errorMessage, readHttpError } from './http'

export function responseMode(contentType: string): ResponseMode {
  const mediaType = contentType.split(';')[0]?.trim().toLowerCase()
  if (mediaType === 'text/event-stream') return 'SSE'
  if (mediaType === 'application/json') return 'JSON'
  return 'unknown'
}

function parseEventData(event: SseEvent): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(event.data)
    if (!isObject(value)) throw new Error('expected object')
    return value
  } catch {
    throw new ChatApiError(`SSE 协议错误：${event.event} 事件的 data 必须是合法 JSON 对象`, event.data.slice(0, 8000))
  }
}

export async function consumeSse(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  handlers: ChatHandlers,
): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8')
  let terminal: 'done' | 'error' | undefined
  let businessError: ChatApiError | undefined

  const parser = createSseParser((event) => {
    // A terminal event wins even when extra events share its network chunk.
    if (terminal || signal.aborted) return
    handlers.onEvent(event)
    if (!['status', 'delta', 'done', 'error'].includes(event.event)) return
    const data = parseEventData(event)
    switch (event.event) {
      case 'status':
        if (typeof data.message !== 'string') throw new ChatApiError('SSE 协议错误：status 缺少字符串 message')
        handlers.onStatus(data.message)
        break
      case 'delta':
        if (typeof data.text !== 'string') throw new ChatApiError('SSE 协议错误：delta 缺少字符串 text')
        handlers.onDelta(data.text)
        break
      case 'done':
        terminal = 'done'
        break
      case 'error':
        terminal = 'error'
        businessError = new ChatApiError(nonBlank(data.message) ? data.message : '本次生成失败，请稍后重试', event.data.slice(0, 8000))
        break
    }
  })

  // Also make cancellation work for a pending read, including injected streams.
  const abortRead = () => { void reader.cancel().catch(() => undefined) }
  signal.addEventListener('abort', abortRead, { once: true })
  try {
    signal.throwIfAborted()
    while (!terminal) {
      signal.throwIfAborted()
      let chunk: ReadableStreamReadResult<Uint8Array>
      try {
        chunk = await reader.read()
      } catch (error) {
        signal.throwIfAborted()
        throw new ChatApiError('连接中断，未收到完成事件', errorMessage(error))
      }
      signal.throwIfAborted()
      if (chunk.done) {
        parser.push(decoder.decode()) // flush UTF-8 decoder at EOF
        parser.end()
        break
      }
      parser.push(decoder.decode(chunk.value, { stream: true }))
    }
    signal.throwIfAborted()
    if (businessError) throw businessError
    if (terminal !== 'done') throw new ChatApiError('连接中断，未收到完成事件')
  } finally {
    signal.removeEventListener('abort', abortRead)
    // done/error end this POST. Do not wait for the server to close its socket.
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export async function requestChat(
  mode: ChatMode,
  request: ChatRequest,
  signal: AbortSignal,
  handlers: ChatHandlers,
): Promise<void> {
  const conversationId = request.conversationId?.trim()
  const payload: ChatRequest = conversationId
    ? { message: request.message, conversationId }
    : { message: request.message }
  const response = await http.request(MODES[mode].path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json, application/problem+json',
    },
    body: JSON.stringify(payload),
    signal,
    onResponse: (received) => {
      const contentType = received.headers.get('Content-Type') || ''
      const headerConversationId = received.headers.get('X-Conversation-Id')?.trim()
      const metadata: ResponseMetadata = {
        httpStatus: received.status,
        contentType,
        responseMode: responseMode(contentType),
        ...(headerConversationId ? { conversationId: headerConversationId } : {}),
      }
      handlers.onResponse(metadata)
    },
  })
  signal.throwIfAborted()
  const contentType = response.headers.get('Content-Type') || ''
  const modeReceived = responseMode(contentType)

  if (modeReceived === 'JSON') {
    const raw = await response.text()
    signal.throwIfAborted()
    let value: unknown
    try { value = JSON.parse(raw) } catch {
      throw new ChatApiError('JSON 协议错误：响应不是合法 JSON', raw.slice(0, 8000))
    }
    if (!isObject(value) || typeof value.answer !== 'string') {
      throw new ChatApiError('JSON 协议错误：响应缺少字符串 answer', raw.slice(0, 8000))
    }
    handlers.onDelta(value.answer)
    return
  }
  if (modeReceived === 'SSE') {
    if (!response.body) throw new ChatApiError('SSE 协议错误：响应流为空')
    await consumeSse(response.body, signal, handlers)
    return
  }
  // Metadata is already retained. Fail immediately even if this invalid body
  // is a never-ending stream; waiting for its first byte could hang forever.
  if (response.body) void response.body.cancel().catch(() => undefined)
  throw new ChatApiError(`协议错误：不支持的 Content-Type「${contentType || '未提供'}」`)
}

function isChannelCode(value: unknown): value is ChatChannelCode {
  return value === MODES.agent.channelCode || value === MODES.dify.channelCode
}

function optionalString(value: unknown, field: string, preview: string): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new ChatApiError(`会话协议错误：字段 ${field} 必须是字符串`, preview)
  return value
}

async function readJsonResponse(response: Response, label: string, signal?: AbortSignal): Promise<{ value: unknown; preview: string }> {
  const raw = await response.text()
  signal?.throwIfAborted()
  const preview = raw.slice(0, 8000)
  try {
    return { value: JSON.parse(raw) as unknown, preview }
  } catch {
    throw new ChatApiError(`${label}协议错误：响应不是合法 JSON`, preview)
  }
}

function parseConversationSummary(value: unknown, preview: string): ConversationSummary {
  if (!isObject(value) || !nonBlank(value.conversationId) || !isChannelCode(value.channelCode)) {
    throw new ChatApiError('会话协议错误：会话摘要缺少合法的 conversationId 或 channelCode', preview)
  }
  return {
    conversationId: value.conversationId,
    channelCode: value.channelCode,
    title: optionalString(value.title, 'title', preview),
    lastMessageAt: optionalString(value.lastMessageAt, 'lastMessageAt', preview),
    createdAt: optionalString(value.createdAt, 'createdAt', preview),
  }
}

function parseToolTrace(value: unknown, preview: string): ToolTraceItem {
  if (
    !isObject(value)
    || !nonBlank(value.traceId)
    || typeof value.callId !== 'string'
    || !nonBlank(value.toolName)
    || typeof value.argumentsJson !== 'string'
    || typeof value.resultJson !== 'string'
    || (value.status !== 'SUCCESS' && value.status !== 'ERROR')
    || typeof value.durationMs !== 'number'
    || !Number.isFinite(value.durationMs)
  ) {
    throw new ChatApiError('会话协议错误：工具调用轨迹字段不合法', preview)
  }
  return {
    traceId: value.traceId,
    callId: value.callId,
    toolName: value.toolName,
    argumentsJson: value.argumentsJson,
    resultJson: value.resultJson,
    status: value.status,
    durationMs: value.durationMs,
    createdAt: optionalString(value.createdAt, 'createdAt', preview),
  }
}

function parseConversationMessage(value: unknown, preview: string): ConversationMessageItem {
  if (
    !isObject(value)
    || !nonBlank(value.messageId)
    || typeof value.seqNo !== 'number'
    || !Number.isFinite(value.seqNo)
    || (value.role !== 'USER' && value.role !== 'ASSISTANT')
    || typeof value.content !== 'string'
    || (value.status !== 'COMPLETED' && value.status !== 'FAILED')
  ) {
    throw new ChatApiError('会话协议错误：历史消息字段不合法', preview)
  }
  const rawTraces = value.toolTraces === undefined || value.toolTraces === null ? [] : value.toolTraces
  if (!Array.isArray(rawTraces)) {
    throw new ChatApiError('会话协议错误：toolTraces 必须是数组', preview)
  }
  const toolTraces: ToolTraceItem[] = []
  for (const item of rawTraces) toolTraces.push(parseToolTrace(item, preview))
  return {
    messageId: value.messageId,
    seqNo: value.seqNo,
    role: value.role,
    content: value.content,
    status: value.status,
    createdAt: optionalString(value.createdAt, 'createdAt', preview),
    toolTraces,
  }
}

/** 获取当前登录用户的历史会话列表（按最近活跃时间倒序）。 */
export async function listConversations(signal?: AbortSignal, limit = 50): Promise<ConversationSummary[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 20, 1), 50)
  const response = await http.request(`/api/chat/conversations?limit=${safeLimit}`, { method: 'GET', signal })
  const { value, preview } = await readJsonResponse(response, '会话列表', signal)
  if (!Array.isArray(value)) throw new ChatApiError('会话列表协议错误：响应必须是数组', preview)
  const summaries: ConversationSummary[] = []
  for (const item of value) summaries.push(parseConversationSummary(item, preview))
  return summaries
}

/** 显式创建一条指定通道的会话记录。 */
export async function createConversation(
  request: CreateConversationRequest,
  signal?: AbortSignal,
): Promise<ConversationSummary> {
  const title = request.title?.trim()
  const payload: CreateConversationRequest = title
    ? { channelCode: request.channelCode, title }
    : { channelCode: request.channelCode }
  const response = await http.request('/api/chat/conversations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  })
  const { value, preview } = await readJsonResponse(response, '新建会话', signal)
  return parseConversationSummary(value, preview)
}

/** 加载指定会话的完整历史消息及关联的工具调用轨迹。 */
export async function getConversationMessages(
  conversationId: string,
  signal?: AbortSignal,
): Promise<ConversationDetail> {
  const id = conversationId.trim()
  if (!id) throw new ChatApiError('会话 ID 不能为空')
  const response = await http.request(`/api/chat/conversations/${encodeURIComponent(id)}/messages`, {
    method: 'GET',
    signal,
  })
  const { value, preview } = await readJsonResponse(response, '会话详情', signal)
  if (!isObject(value) || !Array.isArray(value.messages)) {
    throw new ChatApiError('会话详情协议错误：缺少 conversation 或 messages', preview)
  }
  const conversation = parseConversationSummary(value.conversation, preview)
  const messages: ConversationMessageItem[] = []
  for (const item of value.messages) messages.push(parseConversationMessage(item, preview))
  return { conversation, messages }
}

export async function checkHealth(signal: AbortSignal): Promise<{ status: string; ok: boolean }> {
  const response = await fetch('/actuator/health', { signal, headers: { Accept: 'application/json' } })
  // Actuator can legitimately report DOWN with HTTP 503: it is still reachable.
  if (!response.ok) {
    try {
      const health: unknown = await response.clone().json()
      if (isObject(health) && nonBlank(health.status)) return { status: health.status, ok: false }
    } catch { /* fall through to the normal HTTP error details */ }
  }
  if (!response.ok) throw await readHttpError(response)
  const value: unknown = await response.json()
  if (!isObject(value) || !nonBlank(value.status)) throw new ChatApiError('后端可达，但健康检查响应缺少 status')
  return { status: value.status, ok: value.status.toUpperCase() === 'UP' }
}
