import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick } from 'vue'
import { parseServerTime, useChat } from '../src/composables/useChat'
import type { ConversationApi } from '../src/composables/useChat'
import { ChatApiError, requestChat } from '../src/api/chat'
import type { ConversationDetail, ConversationSummary } from '../src/types/chat'
import { deferred } from './helpers'

afterEach(() => vi.restoreAllMocks())

describe('chat state and cancellation', () => {
  it('rejects blank input before making any HTTP request', async () => {
    const transport = vi.fn<typeof requestChat>()
    const chat = useChat(transport)
    chat.draft.value = ' \n\t '
    await expect(chat.send()).resolves.toBe(false)
    expect(transport).not.toHaveBeenCalled()
    expect(chat.currentRecords.value).toHaveLength(0)
    expect(chat.validationError.value).toContain('不能只包含空白')
  })

  it('keeps status events separate from body and marks done success', async () => {
    const task = deferred()
    const transport = vi.fn<typeof requestChat>((_mode, _body, _signal, hooks) => {
      hooks.onStatus('正在请求模型，第 1 轮')
      hooks.onDelta('正文\n  保留缩进')
      return task.promise
    })
    const chat = useChat(transport)
    chat.draft.value = '问题'
    const sending = chat.send()
    expect(chat.status.value).toBe('正在请求模型，第 1 轮')
    expect(chat.latestRecord.value?.answer).toBe('正文\n  保留缩进')
    task.resolve()
    await sending
    expect(chat.state.value).toBe('complete')
    expect(chat.status.value).toBe('已完成')
    expect(chat.busy.value).toBe(false)
    expect(chat.latestRecord.value?.debug.endedAt).toBeTypeOf('number')
  })

  it('retains partial text on failure and keeps the error outside the answer', async () => {
    const chat = useChat(async (_mode, _body, _signal, hooks) => {
      hooks.onDelta('部分正文')
      throw new ChatApiError('连接中断，未收到完成事件', '诊断信息')
    })
    chat.draft.value = '问题'
    await chat.send()
    expect(chat.latestRecord.value).toMatchObject({ answer: '部分正文', state: 'failed', status: '失败', error: '连接中断，未收到完成事件' })
    expect(chat.latestRecord.value?.debug.responsePreview).toBe('诊断信息')
  })

  it('stop preserves partial body and an old finally cannot unlock or overwrite a new request', async () => {
    const oldTask = deferred()
    const newTask = deferred()
    const transport = vi.fn<typeof requestChat>()
      .mockImplementationOnce((_mode, _body, _signal, hooks) => { hooks.onDelta('旧正文'); return oldTask.promise })
      .mockImplementationOnce((_mode, _body, _signal, hooks) => { hooks.onDelta('新正文'); return newTask.promise })
    const chat = useChat(transport)
    chat.draft.value = '旧问题'
    const oldSending = chat.send()
    chat.stop()
    expect(transport.mock.calls[0]?.[2].aborted).toBe(true)
    expect(chat.currentRecords.value[0]).toMatchObject({ state: 'stopped', answer: '旧正文', status: '已停止接收' })
    chat.draft.value = '新问题'
    const newSending = chat.send()
    transport.mock.calls[0]?.[3].onDelta('迟到的文本')
    transport.mock.calls[0]?.[3].onStatus('迟到的状态')
    oldTask.reject(new DOMException('aborted', 'AbortError'))
    await oldSending
    expect(chat.busy.value).toBe(true)
    expect(chat.latestRecord.value).toMatchObject({ state: 'requesting', answer: '新正文', status: '请求中' })
    expect(chat.currentRecords.value[0]?.answer).toBe('旧正文')
    expect(chat.latestRecord.value?.debug.endedAt).toBeUndefined()
    newTask.resolve()
    await newSending
    expect(chat.state.value).toBe('complete')
    expect(chat.busy.value).toBe(false)
  })

  it('blocks duplicate sends and keeps modes independent when clearing', async () => {
    const task = deferred()
    const transport = vi.fn<typeof requestChat>().mockReturnValueOnce(task.promise).mockResolvedValue(undefined)
    const chat = useChat(transport)
    chat.draft.value = 'Agent 问题'
    const sending = chat.send()
    chat.draft.value = '重复请求'
    await expect(chat.send()).resolves.toBe(false)
    expect(transport).toHaveBeenCalledTimes(1)
    task.resolve()
    await sending
    chat.mode.value = 'dify'
    chat.draft.value = 'Dify 问题'
    await chat.send()
    chat.clear()
    expect(chat.records.dify).toHaveLength(0)
    expect(chat.records.agent).toHaveLength(1)
  })

  it('clearing an active request cancels it and late completion cannot restore records', async () => {
    const task = deferred()
    const chat = useChat(() => task.promise)
    chat.draft.value = '问题'
    const sending = chat.send()
    chat.clear()
    task.resolve()
    await sending
    expect(chat.currentRecords.value).toHaveLength(0)
    expect(chat.selectedRecord.value).toBeUndefined()
    expect(chat.status.value).toBe('待发送')
    expect(chat.busy.value).toBe(false)
  })

  it('bounds diagnostic logs without losing any answer text', async () => {
    const chat = useChat(async (_mode, _body, _signal, hooks) => {
      for (let index = 0; index < 300; index++) {
        hooks.onEvent({ event: 'delta', data: '{"text":"字"}' })
        hooks.onDelta('字')
      }
    })
    chat.logLimit.value = 50
    chat.draft.value = '问题'
    await chat.send()
    expect(chat.latestRecord.value?.answer).toBe('字'.repeat(300))
    expect(chat.latestRecord.value?.debug.events).toHaveLength(50)
    expect(chat.latestRecord.value?.debug.eventCount).toBe(300)
    expect(chat.latestRecord.value?.debug.events[0]?.sequence).toBe(251)
  })

  it('applies a reduced log limit to existing records', async () => {
    const scope = effectScope()
    const chat = scope.run(() => useChat(async (_mode, _body, _signal, hooks) => {
      for (let index = 0; index < 150; index++) hooks.onEvent({ event: 'delta', data: '{}' })
    }))!
    chat.logLimit.value = 200
    chat.draft.value = '问题'
    await chat.send()
    expect(chat.latestRecord.value?.debug.events).toHaveLength(150)
    chat.logLimit.value = 50
    await nextTick()
    expect(chat.latestRecord.value?.debug.events).toHaveLength(50)
    scope.stop()
  })
})

function mockConversationApi(overrides: Partial<ConversationApi> = {}): ConversationApi {
  return {
    listConversations: vi.fn<ConversationApi['listConversations']>().mockResolvedValue([]),
    createConversation: vi.fn<ConversationApi['createConversation']>(),
    getConversationMessages: vi.fn<ConversationApi['getConversationMessages']>(),
    ...overrides,
  }
}

describe('multi-turn conversation history and tool traces', () => {
  it('parses backend LocalDateTime without timezone suffix as UTC', () => {
    expect(parseServerTime('2026-12-10T12:24:44')).toBe(Date.UTC(2026, 11, 10, 12, 24, 44))
    expect(parseServerTime('2026-12-10 12:24:44')).toBe(Date.UTC(2026, 11, 10, 12, 24, 44))
  })

  it('restores latest conversation on load, switches mode, and maps failed turns safely', async () => {
    const summary: ConversationSummary = {
      conversationId: 'conv-dify-1',
      channelCode: 'dify-workflow',
      title: '现在北京时间几点',
      lastMessageAt: '2026-12-10T12:25:00',
      createdAt: '2026-12-10T12:24:00',
    }
    const detail: ConversationDetail = {
      conversation: summary,
      messages: [
        {
          messageId: 'm-1',
          seqNo: 1,
          role: 'USER',
          content: '现在几点？',
          status: 'COMPLETED',
          createdAt: '2026-12-10T12:24:00',
          toolTraces: [],
        },
        {
          messageId: 'm-2',
          seqNo: 2,
          role: 'ASSISTANT',
          content: '北京时间 20:24',
          status: 'COMPLETED',
          createdAt: '2026-12-10T12:24:05',
          toolTraces: [],
        },
        {
          messageId: 'm-3',
          seqNo: 3,
          role: 'USER',
          content: '触发失败的问题',
          status: 'COMPLETED',
          createdAt: '2026-12-10T12:24:50',
          toolTraces: [],
        },
        {
          messageId: 'm-4',
          seqNo: 4,
          role: 'ASSISTANT',
          content: '本次生成失败',
          status: 'FAILED',
          createdAt: '2026-12-10T12:25:00',
          toolTraces: [],
        },
      ],
    }
    const api = mockConversationApi({
      listConversations: vi.fn().mockResolvedValue([summary]),
      getConversationMessages: vi.fn().mockResolvedValue(detail),
    })
    const chat = useChat(vi.fn(), api)
    await chat.loadConversations({ selectLatest: true })
    expect(chat.mode.value).toBe('dify')
    expect(chat.activeConversationId.value).toBe('conv-dify-1')
    expect(chat.currentRecords.value).toHaveLength(2)
    expect(chat.currentRecords.value[0]).toMatchObject({
      question: '现在几点？',
      answer: '北京时间 20:24',
      state: 'complete',
      fromHistory: true,
    })
    expect(chat.currentRecords.value[1]).toMatchObject({
      question: '触发失败的问题',
      answer: '',
      state: 'failed',
      error: '本次生成失败',
      fromHistory: true,
    })
  })

  it('binds X-Conversation-Id on turn 1, sends conversationId on turn 2, and backfills toolTraces without losing SSE logs', async () => {
    const summary: ConversationSummary = {
      conversationId: 'conv-agent-1',
      channelCode: 'local-agent',
      title: '帮我查订单 10001',
      lastMessageAt: '2026-12-10T12:30:00',
      createdAt: '2026-12-10T12:29:00',
    }
    const turn1Detail: ConversationDetail = {
      conversation: summary,
      messages: [
        { messageId: 'm-1', seqNo: 1, role: 'USER', content: '查订单 10001', status: 'COMPLETED', createdAt: '2026-12-10T12:29:00', toolTraces: [] },
        {
          messageId: 'm-2',
          seqNo: 2,
          role: 'ASSISTANT',
          content: '订单 10001 运单号 SF10001',
          status: 'COMPLETED',
          createdAt: '2026-12-10T12:29:05',
          toolTraces: [
            {
              traceId: 'tr-1',
              callId: 'c-1',
              toolName: 'query_order',
              argumentsJson: '{"orderId":"10001"}',
              resultJson: '{"trackingNo":"SF10001"}',
              status: 'SUCCESS',
              durationMs: 25,
              createdAt: '2026-12-10T12:29:02',
            },
          ],
        },
      ],
    }
    const api = mockConversationApi({
      listConversations: vi.fn().mockResolvedValue([summary]),
      getConversationMessages: vi.fn().mockResolvedValue(turn1Detail),
    })
    const transport = vi.fn<typeof requestChat>()
      .mockImplementationOnce(async (_mode, _body, _signal, hooks) => {
        hooks.onResponse({ httpStatus: 200, contentType: 'text/event-stream', responseMode: 'SSE', conversationId: 'conv-agent-1' })
        hooks.onEvent({ event: 'delta', data: '{"text":"订单 10001 运单号 SF10001"}' })
        hooks.onDelta('订单 10001 运单号 SF10001')
      })
      .mockImplementationOnce(async (_mode, _body, _signal, hooks) => {
        hooks.onResponse({ httpStatus: 200, contentType: 'text/event-stream', responseMode: 'SSE', conversationId: 'conv-agent-1' })
        hooks.onDelta('物流已签收')
      })

    const chat = useChat(transport, api)
    chat.draft.value = '查订单 10001'
    await chat.send()
    await Promise.resolve()
    await Promise.resolve()

    expect(transport.mock.calls[0]?.[1]).toEqual({ message: '查订单 10001' })
    expect(chat.activeConversationId.value).toBe('conv-agent-1')
    expect(chat.currentRecords.value[0]?.debug.events).toHaveLength(1)
    expect(chat.currentRecords.value[0]?.toolTraces).toHaveLength(1)
    expect(chat.currentRecords.value[0]?.toolTraces?.[0]?.toolName).toBe('query_order')

    chat.draft.value = '它的物流呢？'
    await chat.send()
    await Promise.resolve()
    await Promise.resolve()

    expect(transport.mock.calls[1]?.[1]).toEqual({ message: '它的物流呢？', conversationId: 'conv-agent-1' })
    // Turn 2's mock returned turn1Detail whose last assistant message m-2 was already assigned to turn 1;
    // ensure turn 1's toolTraces are not erroneously copied onto turn 2.
    expect(chat.currentRecords.value[1]?.toolTraces).toBeUndefined()

    chat.startNewConversation()
    expect(chat.activeConversationId.value).toBeUndefined()
    expect(chat.currentRecords.value).toHaveLength(0)
  })

  it('cancels stale conversation selection and removes 404 conversations cleanly', async () => {
    const slow = deferred<ConversationDetail>()
    const fastDetail: ConversationDetail = {
      conversation: {
        conversationId: 'conv-2',
        channelCode: 'local-agent',
        title: '会话二',
        lastMessageAt: '2026-12-10T12:40:00',
        createdAt: '2026-12-10T12:40:00',
      },
      messages: [
        { messageId: 'm-21', seqNo: 1, role: 'USER', content: '问题二', status: 'COMPLETED', createdAt: '2026-12-10T12:40:00', toolTraces: [] },
        { messageId: 'm-22', seqNo: 2, role: 'ASSISTANT', content: '回答二', status: 'COMPLETED', createdAt: '2026-12-10T12:40:02', toolTraces: [] },
      ],
    }
    const slowDetail: ConversationDetail = {
      conversation: {
        conversationId: 'conv-1',
        channelCode: 'dify-workflow',
        title: '会话一',
        lastMessageAt: '2026-12-10T12:30:00',
        createdAt: '2026-12-10T12:30:00',
      },
      messages: [],
    }
    const getMessages = vi.fn<ConversationApi['getConversationMessages']>()
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce(fastDetail)
      .mockRejectedValueOnce(new ChatApiError('会话不存在或无权访问', undefined, 404, 'CONVERSATION_NOT_FOUND'))

    const api = mockConversationApi({
      listConversations: vi.fn().mockResolvedValue([fastDetail.conversation, slowDetail.conversation]),
      getConversationMessages: getMessages,
    })
    const chat = useChat(vi.fn(), api)
    await chat.loadConversations()

    const first = chat.selectConversation('conv-1')
    const second = chat.selectConversation('conv-2')
    await expect(second).resolves.toBe(true)
    slow.resolve(slowDetail)
    await expect(first).resolves.toBe(false)
    expect(chat.activeConversationId.value).toBe('conv-2')
    expect(chat.mode.value).toBe('agent')
    expect(chat.currentRecords.value[0]?.question).toBe('问题二')

    await expect(chat.selectConversation('conv-1')).resolves.toBe(false)
    expect(chat.conversations.value.map((item) => item.conversationId)).toEqual(['conv-2'])
    expect(chat.historyError.value).toBe('会话不存在或无权访问')
  })
})
