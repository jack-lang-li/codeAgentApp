import { computed, getCurrentScope, onScopeDispose, reactive, ref, watch } from 'vue'
import {
  ChatApiError,
  createConversation,
  errorMessage,
  getConversationMessages,
  listConversations,
  requestChat,
} from '../api/chat'
import { MODES, modeFromChannelCode } from '../types/chat'
import type {
  ChatMode,
  ChatRecord,
  ChatRequest,
  ConversationDetail,
  ConversationSummary,
  SseEvent,
} from '../types/chat'

interface ActiveRequest { id: number; mode: ChatMode; controller: AbortController; record: ChatRecord }

export interface ConversationApi {
  listConversations: typeof listConversations
  createConversation: typeof createConversation
  getConversationMessages: typeof getConversationMessages
}

const defaultConversationApi: ConversationApi = {
  listConversations,
  createConversation,
  getConversationMessages,
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

/** 解析后端 LocalDateTime(UTC) 字符串为本地时间戳毫秒值。 */
export function parseServerTime(value: string | undefined): number {
  if (!value) return Date.now()
  const trimmed = value.trim()
  if (!trimmed) return Date.now()
  const normalized = trimmed.includes(' ') && !trimmed.includes('T')
    ? trimmed.replace(' ', 'T')
    : trimmed
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)
  const parsed = Date.parse(hasTimezone ? normalized : `${normalized}Z`)
  return Number.isNaN(parsed) ? Date.now() : parsed
}

/** 将后端扁平消息列表（USER / ASSISTANT）配对映射为前端展示的交互记录。 */
export function mapMessagesToRecords(
  detail: ConversationDetail,
  nextId: () => number,
): { mode: ChatMode; records: ChatRecord[] } {
  const targetMode = modeFromChannelCode(detail.conversation.channelCode) ?? 'agent'
  const sorted = [...detail.messages].sort((a, b) => a.seqNo - b.seqNo)
  const mapped: ChatRecord[] = []

  for (let index = 0; index < sorted.length; index += 1) {
    const current = sorted[index]!
    if (current.role === 'USER') {
      const next = sorted[index + 1]
      if (next && next.role === 'ASSISTANT') {
        index += 1
        const failed = next.status === 'FAILED'
        const failureReason = failed ? (next.content || '本次生成失败') : undefined
        mapped.push({
          id: nextId(),
          question: current.content,
          answer: failed ? '' : next.content,
          state: failed ? 'failed' : 'complete',
          status: failed ? '失败（历史）' : '历史记录',
          ...(failureReason ? { error: failureReason } : {}),
          fromHistory: true,
          messageId: next.messageId,
          toolTraces: next.toolTraces,
          debug: {
            path: MODES[targetMode].path,
            body: { message: current.content, conversationId: detail.conversation.conversationId },
            startedAt: parseServerTime(current.createdAt),
            endedAt: parseServerTime(next.createdAt),
            responseMode: 'unknown',
            conversationId: detail.conversation.conversationId,
            events: [],
            eventCount: 0,
            ...(failureReason ? { error: failureReason } : {}),
          },
        })
      } else {
        mapped.push({
          id: nextId(),
          question: current.content,
          answer: '',
          state: 'failed',
          status: '未收到回复（历史）',
          error: '该轮未记录到助手回复',
          fromHistory: true,
          messageId: current.messageId,
          toolTraces: [],
          debug: {
            path: MODES[targetMode].path,
            body: { message: current.content, conversationId: detail.conversation.conversationId },
            startedAt: parseServerTime(current.createdAt),
            endedAt: parseServerTime(current.createdAt),
            responseMode: 'unknown',
            conversationId: detail.conversation.conversationId,
            events: [],
            eventCount: 0,
            error: '该轮未记录到助手回复',
          },
        })
      }
    } else {
      const failed = current.status === 'FAILED'
      const failureReason = failed ? (current.content || '本次生成失败') : undefined
      mapped.push({
        id: nextId(),
        question: '（未记录用户提问）',
        answer: failed ? '' : current.content,
        state: failed ? 'failed' : 'complete',
        status: failed ? '失败（历史）' : '历史记录',
        ...(failureReason ? { error: failureReason } : {}),
        fromHistory: true,
        messageId: current.messageId,
        toolTraces: current.toolTraces,
        debug: {
          path: MODES[targetMode].path,
          body: { message: '', conversationId: detail.conversation.conversationId },
          startedAt: parseServerTime(current.createdAt),
          endedAt: parseServerTime(current.createdAt),
          responseMode: 'unknown',
          conversationId: detail.conversation.conversationId,
          events: [],
          eventCount: 0,
          ...(failureReason ? { error: failureReason } : {}),
        },
      })
    }
  }

  return { mode: targetMode, records: mapped }
}

/** 聊天与多轮历史会话状态管理：保留单次活跃流、代次隔离与独立模式画布。 */
export function useChat(
  sendRequest: typeof requestChat = requestChat,
  conversationApi: ConversationApi = defaultConversationApi,
) {
  const mode = ref<ChatMode>('agent')
  const records = reactive<Record<ChatMode, ChatRecord[]>>({ agent: [], dify: [] })
  const drafts = reactive<Record<ChatMode, string>>({ agent: '', dify: '' })
  const selectedIds = reactive<Record<ChatMode, number | undefined>>({ agent: undefined, dify: undefined })
  const conversationIds = reactive<Record<ChatMode, string | undefined>>({ agent: undefined, dify: undefined })
  const conversations = ref<ConversationSummary[]>([])
  const loadingConversations = ref(false)
  const loadingMessages = ref(false)
  const historyError = ref('')
  const logLimit = ref(100)
  const busy = ref(false)
  const validationError = ref('')

  let sequence = 0
  let active: ActiveRequest | undefined
  let listController: AbortController | undefined
  let listGeneration = 0
  let detailController: AbortController | undefined
  let detailGeneration = 0
  let traceSyncController: AbortController | undefined
  let traceSyncGeneration = 0
  let disposed = false

  const currentRecords = computed(() => records[mode.value])
  const selectedRecord = computed(() => currentRecords.value.find((record) => record.id === selectedIds[mode.value]))
  const latestRecord = computed(() => currentRecords.value.at(-1))
  const activeConversationId = computed(() => conversationIds[mode.value])
  const activeConversation = computed(() => {
    const id = conversationIds[mode.value]
    return id ? conversations.value.find((item) => item.conversationId === id) : undefined
  })
  const draft = computed({ get: () => drafts[mode.value], set: (value: string) => { drafts[mode.value] = value } })
  const status = computed(() => latestRecord.value?.status || '待发送')
  const state = computed(() => latestRecord.value?.state || 'idle')

  function trimEvents(record: ChatRecord) {
    if (record.debug.events.length > logLimit.value) {
      record.debug.events.splice(0, record.debug.events.length - logLimit.value)
    }
  }

  function cancelDetailAndTraceSync() {
    detailGeneration += 1
    detailController?.abort()
    detailController = undefined
    loadingMessages.value = false
    traceSyncGeneration += 1
    traceSyncController?.abort()
    traceSyncController = undefined
  }

  watch(logLimit, (value) => {
    if (![50, 100, 200].includes(value)) { logLimit.value = 100; return }
    for (const record of [...records.agent, ...records.dify]) trimEvents(record)
  })
  watch(mode, () => { validationError.value = '' })

  function logEvent(record: ChatRecord, event: SseEvent) {
    record.debug.eventCount += 1
    record.debug.events.push({
      sequence: record.debug.eventCount,
      time: Date.now(),
      event: event.event.slice(0, 120),
      data: event.data.length > 2000 ? `${event.data.slice(0, 2000)}… [日志已截断]` : event.data,
    })
    trimEvents(record)
  }

  function upsertConversationSummary(summary: ConversationSummary) {
    const existingIndex = conversations.value.findIndex((item) => item.conversationId === summary.conversationId)
    if (existingIndex >= 0) {
      conversations.value.splice(existingIndex, 1, summary)
    } else {
      conversations.value.unshift(summary)
    }
  }

  /** 拉取当前用户历史会话列表；支持首屏自动恢复最近一次会话。 */
  async function loadConversations(
    options: { selectLatest?: boolean; silent?: boolean } = {},
  ): Promise<ConversationSummary[]> {
    listGeneration += 1
    const generation = listGeneration
    listController?.abort()
    const controller = new AbortController()
    listController = controller
    if (!options.silent) {
      loadingConversations.value = true
      historyError.value = ''
    }

    try {
      const items = await conversationApi.listConversations(controller.signal, 50)
      if (generation !== listGeneration || controller.signal.aborted) return conversations.value
      conversations.value = items
      if (
        options.selectLatest
        && items.length > 0
        && !busy.value
        && records[mode.value].length === 0
        && !conversationIds[mode.value]
      ) {
        const latest = items[0]
        if (latest) await selectConversation(latest.conversationId)
      }
      return items
    } catch (error) {
      if (generation !== listGeneration || controller.signal.aborted || isAbortError(error)) {
        return conversations.value
      }
      if (!options.silent) historyError.value = `加载历史会话失败：${errorMessage(error)}`
      return conversations.value
    } finally {
      if (generation === listGeneration) {
        loadingConversations.value = false
        if (listController === controller) listController = undefined
      }
    }
  }

  /** 切换并加载指定历史会话的完整消息与工具调用轨迹。 */
  async function selectConversation(conversationId: string): Promise<boolean> {
    if (busy.value) return false
    const targetId = conversationId.trim()
    if (!targetId) return false

    cancelDetailAndTraceSync()
    const generation = detailGeneration
    const controller = new AbortController()
    detailController = controller
    loadingMessages.value = true
    historyError.value = ''

    try {
      const detail = await conversationApi.getConversationMessages(targetId, controller.signal)
      if (generation !== detailGeneration || controller.signal.aborted) return false
      const targetMode = modeFromChannelCode(detail.conversation.channelCode)
      if (!targetMode) {
        historyError.value = `不支持的会话通道：${detail.conversation.channelCode}`
        return false
      }
      const mapped = mapMessagesToRecords(detail, () => ++sequence)
      mode.value = targetMode
      conversationIds[targetMode] = detail.conversation.conversationId
      records[targetMode] = mapped.records
      selectedIds[targetMode] = mapped.records.at(-1)?.id
      upsertConversationSummary(detail.conversation)
      return true
    } catch (error) {
      if (generation !== detailGeneration || controller.signal.aborted || isAbortError(error)) {
        return false
      }
      if (error instanceof ChatApiError && (error.status === 404 || error.code === 'CONVERSATION_NOT_FOUND')) {
        conversations.value = conversations.value.filter((item) => item.conversationId !== targetId)
        if (conversationIds.agent === targetId) conversationIds.agent = undefined
        if (conversationIds.dify === targetId) conversationIds.dify = undefined
        historyError.value = error.message || '会话不存在或无权访问'
      } else {
        historyError.value = `加载会话详情失败：${errorMessage(error)}`
      }
      return false
    } finally {
      if (generation === detailGeneration) {
        loadingMessages.value = false
        if (detailController === controller) detailController = undefined
      }
    }
  }

  /** 发送结束后静默刷新会话列表，并将该轮持久化的工具调用轨迹回填到当前记录。 */
  async function syncTurnMetadata(conversationId: string, requestMode: ChatMode, record: ChatRecord): Promise<void> {
    if (disposed) return
    void loadConversations({ silent: true })
    if (record.state !== 'complete' && record.state !== 'failed') return
    const status = record.debug.httpStatus
    if (status !== undefined && (status < 200 || status >= 300)) return

    traceSyncGeneration += 1
    const generation = traceSyncGeneration
    traceSyncController?.abort()
    const controller = new AbortController()
    traceSyncController = controller

    try {
      const detail = await conversationApi.getConversationMessages(conversationId, controller.signal)
      if (disposed || generation !== traceSyncGeneration || controller.signal.aborted) return
      if (conversationIds[requestMode] !== conversationId) return
      const modeRecords = records[requestMode]
      if (!modeRecords.includes(record)) return

      upsertConversationSummary(detail.conversation)
      const usedMessageIds = new Set<string>()
      for (const item of modeRecords) {
        if (item !== record && item.messageId) usedMessageIds.add(item.messageId)
      }
      for (let index = detail.messages.length - 1; index >= 0; index -= 1) {
        const message = detail.messages[index]
        if (message && message.role === 'ASSISTANT') {
          if (!usedMessageIds.has(message.messageId)) {
            record.messageId = message.messageId
            record.toolTraces = message.toolTraces
          }
          break
        }
      }
    } catch {
      // 轨迹回填属于非致命增强，不影响已完成的聊天结果与实时调试信息。
    } finally {
      if (generation === traceSyncGeneration && traceSyncController === controller) {
        traceSyncController = undefined
      }
    }
  }

  async function send(): Promise<boolean> {
    if (busy.value) return false
    const message = draft.value
    if (!message.trim()) { validationError.value = '请输入问题，不能只包含空白字符。'; return false }
    validationError.value = ''
    historyError.value = ''
    cancelDetailAndTraceSync()

    const requestMode = mode.value
    const existingConversationId = conversationIds[requestMode]
    const requestBody: ChatRequest = existingConversationId
      ? { message, conversationId: existingConversationId }
      : { message }
    const id = ++sequence
    const controller = new AbortController()
    records[requestMode].push({
      id,
      question: message,
      answer: '',
      state: 'requesting',
      status: '请求中',
      debug: {
        path: MODES[requestMode].path,
        body: requestBody,
        startedAt: Date.now(),
        responseMode: 'unknown',
        ...(existingConversationId ? { conversationId: existingConversationId } : {}),
        events: [],
        eventCount: 0,
      },
    })
    // Read the reactive record, so stream updates are visible to components.
    const record = records[requestMode].at(-1)!
    active = { id, mode: requestMode, controller, record }
    selectedIds[requestMode] = id
    busy.value = true
    drafts[requestMode] = ''
    let resolvedConversationId = existingConversationId
    const isCurrent = () => active?.id === id && !controller.signal.aborted

    try {
      await sendRequest(requestMode, requestBody, controller.signal, {
        onResponse: (metadata) => {
          if (!isCurrent()) return
          Object.assign(record.debug, metadata)
          if (metadata.conversationId) {
            resolvedConversationId = metadata.conversationId
            conversationIds[requestMode] = metadata.conversationId
          }
        },
        onStatus: (statusText) => { if (isCurrent()) record.status = statusText || '请求中' },
        onDelta: (text) => { if (isCurrent()) record.answer += text },
        onEvent: (event) => { if (isCurrent()) logEvent(record, event) },
      })
      if (isCurrent()) { record.state = 'complete'; record.status = '已完成' }
    } catch (error) {
      if (isCurrent()) {
        record.state = 'failed'
        record.status = '失败'
        record.error = errorMessage(error)
        record.debug.error = record.error
        if (error instanceof ChatApiError) {
          record.debug.responsePreview = error.responsePreview
          record.debug.errorCode = error.code
          if (
            existingConversationId
            && (error.status === 404 || error.code === 'CONVERSATION_NOT_FOUND')
            && conversationIds[requestMode] === existingConversationId
          ) {
            conversationIds[requestMode] = undefined
            conversations.value = conversations.value.filter((item) => item.conversationId !== existingConversationId)
            resolvedConversationId = undefined
          }
        }
      }
    } finally {
      // A stopped request may settle after a new send or clear. It must not
      // overwrite the new request's busy state or its diagnostic timestamps.
      if (active?.id === id) {
        record.debug.endedAt = Date.now()
        active = undefined
        busy.value = false
      }
    }

    if (!controller.signal.aborted && resolvedConversationId) {
      void syncTurnMetadata(resolvedConversationId, requestMode, record)
    }
    return true
  }

  function stop() {
    if (!active) return
    const previous = active
    previous.record.state = 'stopped'
    previous.record.status = '已停止接收'
    previous.record.debug.endedAt = Date.now()
    active = undefined
    busy.value = false
    previous.controller.abort()
  }

  /** 开启当前模式的新对话：清空画布并解除 conversationId 绑定，首条消息发送时由后端建库。 */
  function startNewConversation() {
    if (active?.mode === mode.value) stop()
    cancelDetailAndTraceSync()
    conversationIds[mode.value] = undefined
    records[mode.value] = []
    selectedIds[mode.value] = undefined
    validationError.value = ''
    historyError.value = ''
  }

  function clear() { startNewConversation() }

  function selectRecord(id: number) { selectedIds[mode.value] = id }

  function dispose() {
    disposed = true
    stop()
    listGeneration += 1
    listController?.abort()
    listController = undefined
    cancelDetailAndTraceSync()
  }

  if (getCurrentScope()) onScopeDispose(dispose)

  return {
    mode,
    records,
    currentRecords,
    latestRecord,
    selectedRecord,
    conversations,
    conversationIds,
    activeConversationId,
    activeConversation,
    loadingConversations,
    loadingMessages,
    historyError,
    draft,
    status,
    state,
    busy,
    validationError,
    logLimit,
    send,
    stop,
    clear,
    startNewConversation,
    loadConversations,
    selectConversation,
    selectRecord,
    dispose,
  }
}
