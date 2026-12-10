export type ChatMode = 'agent' | 'dify'
export type ChatChannelCode = 'local-agent' | 'dify-workflow'
export type RequestState = 'idle' | 'requesting' | 'complete' | 'stopped' | 'failed'
export type ResponseMode = 'JSON' | 'SSE' | 'unknown'
export type ConversationMessageRole = 'USER' | 'ASSISTANT'
export type ConversationMessageStatus = 'COMPLETED' | 'FAILED'
export type ToolTraceStatus = 'SUCCESS' | 'ERROR'

export const MODES = {
  agent: {
    label: '自建 Agent',
    path: '/api/chat/chat',
    channelCode: 'local-agent' as const,
    description: '模型调用 · 工具执行 · Agent 循环',
    short: 'AG',
  },
  dify: {
    label: 'Dify Workflow',
    path: '/api/chat/dify',
    channelCode: 'dify-workflow' as const,
    description: '已发布的 Dify 工作流',
    short: 'DF',
  },
} as const

/** 将后端通道编码映射为前端调用模式。 */
export function modeFromChannelCode(channelCode: string): ChatMode | undefined {
  if (channelCode === MODES.agent.channelCode) return 'agent'
  if (channelCode === MODES.dify.channelCode) return 'dify'
  return undefined
}

export interface ChatRequest {
  message: string
  conversationId?: string
}

export interface CreateConversationRequest {
  channelCode: ChatChannelCode
  title?: string
}

export interface ConversationSummary {
  conversationId: string
  channelCode: ChatChannelCode
  title: string
  lastMessageAt: string
  createdAt: string
}

export interface ToolTraceItem {
  traceId: string
  callId: string
  toolName: string
  argumentsJson: string
  resultJson: string
  status: ToolTraceStatus
  durationMs: number
  createdAt: string
}

export interface ConversationMessageItem {
  messageId: string
  seqNo: number
  role: ConversationMessageRole
  content: string
  status: ConversationMessageStatus
  createdAt: string
  toolTraces: ToolTraceItem[]
}

export interface ConversationDetail {
  conversation: ConversationSummary
  messages: ConversationMessageItem[]
}

export interface SseEvent { event: string; data: string; id?: string }
export interface ResponseMetadata {
  httpStatus: number
  contentType: string
  responseMode: ResponseMode
  conversationId?: string
}
export interface DebugEvent { sequence: number; time: number; event: string; data: string }
export interface DebugInfo {
  path: string
  body: ChatRequest
  startedAt: number
  endedAt?: number
  httpStatus?: number
  contentType?: string
  responseMode: ResponseMode
  conversationId?: string
  events: DebugEvent[]
  eventCount: number
  error?: string
  errorCode?: string
  responsePreview?: string
}
export interface ChatRecord {
  id: number
  question: string
  answer: string
  state: RequestState
  status: string
  error?: string
  fromHistory?: boolean
  messageId?: string
  toolTraces?: ToolTraceItem[]
  debug: DebugInfo
}
export interface ChatHandlers {
  onResponse: (metadata: ResponseMetadata) => void
  onStatus: (message: string) => void
  onDelta: (text: string) => void
  onEvent: (event: SseEvent) => void
}
