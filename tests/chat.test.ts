import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ChatApiError,
  checkHealth,
  createConversation,
  getConversationMessages,
  listConversations,
  requestChat,
} from '../src/api/chat'
import { handlers, stubApiResponse, textStream } from './helpers'
import { http } from '../src/api/http'

beforeEach(() => http.invalidateCsrf())
afterEach(() => vi.unstubAllGlobals())

describe('chat HTTP transport', () => {
  it.each([['agent', '/api/chat/chat'], ['dify', '/api/chat/dify']] as const)('sends only message to %s and renders JSON once', async (mode, path) => {
    const fetchMock = stubApiResponse(new Response(JSON.stringify({ answer: '完整回答\n  代码缩进' }), { headers: { 'Content-Type': 'application/json;charset=UTF-8' } }))
    const hooks = handlers()
    const controller = new AbortController()
    await requestChat(mode, { message: '测试' }, controller.signal, hooks)
    expect(fetchMock).toHaveBeenCalledWith(path, {
      method: 'POST', headers: expect.any(Headers), credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      body: '{"message":"测试"}', signal: controller.signal,
    })
    const sentHeaders = new Headers(fetchMock.mock.calls.find(([url]) => url === path)?.[1]?.headers)
    expect(sentHeaders.get('X-CSRF-TOKEN')).toBe('test-csrf')
    expect(sentHeaders.get('Content-Type')).toBe('application/json')
    expect(sentHeaders.get('Accept')).toBe('text/event-stream, application/json, application/problem+json')
    expect(hooks.onResponse).toHaveBeenCalledWith({ httpStatus: 200, contentType: 'application/json;charset=UTF-8', responseMode: 'JSON' })
    expect(hooks.onDelta).toHaveBeenCalledExactlyOnceWith('完整回答\n  代码缩进')
    expect(hooks.onEvent).not.toHaveBeenCalled()
  })

  it('chooses SSE from Content-Type without calling response.text/json', async () => {
    const response = new Response(textStream('event: delta\ndata: {"text":"增量"}\n\nevent: done\ndata: {}\n\n'), { headers: { 'Content-Type': 'text/event-stream;charset=UTF-8' } })
    const textSpy = vi.spyOn(response, 'text')
    const jsonSpy = vi.spyOn(response, 'json')
    stubApiResponse(response)
    const hooks = handlers()
    await requestChat('agent', { message: 'SSE' }, new AbortController().signal, hooks)
    expect(textSpy).not.toHaveBeenCalled()
    expect(jsonSpy).not.toHaveBeenCalled()
    expect(hooks.onDelta).toHaveBeenCalledWith('增量')
    expect(hooks.onResponse).toHaveBeenCalledWith(expect.objectContaining({ responseMode: 'SSE' }))
  })

  it('treats an HTTP 200 error event as failure without making it an assistant answer', async () => {
    stubApiResponse(new Response(textStream('event: error\ndata: {"message":"业务失败"}\n\n'), { headers: { 'Content-Type': 'text/event-stream' } }))
    const hooks = handlers()
    await expect(requestChat('agent', { message: 'x' }, new AbortController().signal, hooks)).rejects.toThrow('业务失败')
    expect(hooks.onDelta).not.toHaveBeenCalled()
  })

  it.each([
    ['{"detail":"参数错误","message":"次要信息"}', '参数错误'],
    ['{"message":"Dify 不可用"}', 'Dify 不可用'],
    ['普通错误文本', '普通错误文本'],
    ['', 'HTTP 502 Bad Gateway'],
  ])('prioritizes HTTP error details: %s', async (body, expected) => {
    stubApiResponse(new Response(body, { status: 502, statusText: 'Bad Gateway', headers: { 'Content-Type': 'application/problem+json' } }))
    const hooks = handlers()
    await expect(requestChat('dify', { message: 'x' }, new AbortController().signal, hooks)).rejects.toThrow(expected)
    expect(hooks.onDelta).not.toHaveBeenCalled()
    expect(hooks.onResponse).toHaveBeenCalledWith(expect.objectContaining({ httpStatus: 502 }))
  })

  it('handles non-2xx before the successful SSE protocol branch', async () => {
    stubApiResponse(new Response('{"detail":"HTTP 错误优先"}', { status: 400, headers: { 'Content-Type': 'text/event-stream' } }))
    await expect(requestChat('agent', { message: 'x' }, new AbortController().signal, handlers())).rejects.toThrow('HTTP 错误优先')
  })

  it.each(['{"data":{"outputs":{"answer":"不是前端协议"}}}', 'not-json', '{"answer":null}'])('rejects malformed successful JSON instead of silently rendering it', async (body) => {
    stubApiResponse(new Response(body, { headers: { 'Content-Type': 'application/json' } }))
    await expect(requestChat('agent', { message: 'x' }, new AbortController().signal, handlers())).rejects.toThrow('JSON 协议错误')
  })

  it('rejects an unknown Content-Type immediately even if the body never produces a byte', async () => {
    const body = new ReadableStream<Uint8Array>({})
    stubApiResponse(new Response(body, { headers: { 'Content-Type': 'text/html' } }))
    await expect(requestChat('agent', { message: 'x' }, new AbortController().signal, handlers())).rejects.toThrow('不支持的 Content-Type「text/html」')
  })

  it('sends conversationId when provided and exposes X-Conversation-Id response header', async () => {
    const fetchMock = stubApiResponse(new Response(
      textStream('event: delta\ndata: {"text":"续聊回复"}\n\nevent: done\ndata: {}\n\n'),
      {
        headers: {
          'Content-Type': 'text/event-stream;charset=UTF-8',
          'X-Conversation-Id': 'conv-001',
        },
      },
    ))
    const hooks = handlers()
    await requestChat('agent', { message: '继续查物流', conversationId: 'conv-001' }, new AbortController().signal, hooks)
    const chatCall = fetchMock.mock.calls.find(([url]) => url === '/api/chat/chat')
    expect(chatCall?.[1]?.body).toBe('{"message":"继续查物流","conversationId":"conv-001"}')
    expect(hooks.onResponse).toHaveBeenCalledWith({
      httpStatus: 200,
      contentType: 'text/event-stream;charset=UTF-8',
      responseMode: 'SSE',
      conversationId: 'conv-001',
    })
    expect(hooks.onDelta).toHaveBeenCalledWith('续聊回复')
  })
})

describe('conversation history API', () => {
  it('lists conversations with clamped limit and validates payload', async () => {
    const summaries = [
      {
        conversationId: 'conv-1',
        channelCode: 'local-agent',
        title: '查询订单 10001',
        lastMessageAt: '2026-12-10T12:24:44',
        createdAt: '2026-12-10T12:24:00',
      },
    ]
    const fetchMock = stubApiResponse(Response.json(summaries))
    await expect(listConversations(new AbortController().signal, 999)).resolves.toEqual(summaries)
    expect(fetchMock).toHaveBeenCalledWith('/api/chat/conversations?limit=50', expect.objectContaining({
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    }))
  })

  it('rejects malformed conversation list items', async () => {
    stubApiResponse(Response.json([{ conversationId: 'conv-1', channelCode: 'unknown-channel' }]))
    await expect(listConversations()).rejects.toThrow('会话协议错误')
  })

  it('creates conversation with CSRF token and validates returned summary', async () => {
    const summary = {
      conversationId: 'conv-new',
      channelCode: 'dify-workflow',
      title: '测试工作流',
      lastMessageAt: '2026-12-10T12:30:00',
      createdAt: '2026-12-10T12:30:00',
    }
    const fetchMock = stubApiResponse(Response.json(summary))
    await expect(createConversation({ channelCode: 'dify-workflow', title: '测试工作流' })).resolves.toEqual(summary)
    const call = fetchMock.mock.calls.find(([url]) => url === '/api/chat/conversations')
    expect(call?.[1]?.method).toBe('POST')
    expect(call?.[1]?.body).toBe('{"channelCode":"dify-workflow","title":"测试工作流"}')
    expect(new Headers(call?.[1]?.headers).get('X-CSRF-TOKEN')).toBe('test-csrf')
  })

  it('loads conversation messages with tool traces and propagates 404 code', async () => {
    const detail = {
      conversation: {
        conversationId: 'conv/1',
        channelCode: 'local-agent',
        title: '订单查询',
        lastMessageAt: '2026-12-10T12:24:44',
        createdAt: '2026-12-10T12:24:00',
      },
      messages: [
        {
          messageId: 'm-1',
          seqNo: 1,
          role: 'USER',
          content: '查订单 10001',
          status: 'COMPLETED',
          createdAt: '2026-12-10T12:24:00',
          toolTraces: [],
        },
        {
          messageId: 'm-2',
          seqNo: 2,
          role: 'ASSISTANT',
          content: '订单 10001 已发货',
          status: 'COMPLETED',
          createdAt: '2026-12-10T12:24:44',
          toolTraces: [
            {
              traceId: 't-1',
              callId: 'call_1',
              toolName: 'query_order',
              argumentsJson: '{"orderId":"10001"}',
              resultJson: '{"status":"SHIPPED"}',
              status: 'SUCCESS',
              durationMs: 42,
              createdAt: '2026-12-10T12:24:20',
            },
          ],
        },
      ],
    }
    const fetchMock = stubApiResponse(Response.json(detail))
    await expect(getConversationMessages('conv/1')).resolves.toEqual(detail)
    expect(fetchMock).toHaveBeenCalledWith('/api/chat/conversations/conv%2F1/messages', expect.objectContaining({ method: 'GET' }))

    stubApiResponse(new Response(JSON.stringify({ detail: '会话不存在或无权访问', code: 'CONVERSATION_NOT_FOUND' }), {
      status: 404,
      headers: { 'Content-Type': 'application/problem+json' },
    }))
    await expect(getConversationMessages('missing-id')).rejects.toMatchObject({
      name: 'ApiError',
      status: 404,
      code: 'CONVERSATION_NOT_FOUND',
      message: '会话不存在或无权访问',
    } satisfies Partial<ChatApiError>)
  })
})

describe('health check', () => {
  it('uses the relative actuator path and recognizes UP', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ status: 'UP' }))
    vi.stubGlobal('fetch', fetchMock)
    const signal = new AbortController().signal
    await expect(checkHealth(signal)).resolves.toEqual({ status: 'UP', ok: true })
    expect(fetchMock).toHaveBeenCalledWith('/actuator/health', { signal, headers: { Accept: 'application/json' } })
  })

  it('retains the DOWN health status even for HTTP 503', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ status: 'DOWN' }, { status: 503 })))
    await expect(checkHealth(new AbortController().signal)).resolves.toEqual({ status: 'DOWN', ok: false })
  })
})
