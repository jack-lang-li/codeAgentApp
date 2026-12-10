<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import ChatPanel from './ChatPanel.vue'
import DebugPanel from './DebugPanel.vue'
import UiIcon from './UiIcon.vue'
import { parseServerTime, useChat } from '../composables/useChat'
import { checkHealth, errorMessage } from '../api/chat'
import { MODES, modeFromChannelCode } from '../types/chat'
import type { ChatMode, ConversationSummary } from '../types/chat'
import type { CurrentUser } from '../types/auth'

defineProps<{ user: CurrentUser; authError: string; verifying: boolean }>()
const emit = defineEmits<{ logout: []; verify: [] }>()

const {
  mode,
  currentRecords,
  selectedRecord,
  conversations,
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
  startNewConversation,
  loadConversations,
  selectConversation,
  selectRecord,
} = useChat()

const healthState = ref<'unchecked' | 'checking' | 'up' | 'down' | 'warning'>('unchecked')
const healthLabel = ref('尚未检测')
const healthDetail = ref('健康检查仅说明后端可达，不代表模型或 Dify 调用正常。')
let healthController: AbortController | undefined

async function health() {
  if (healthState.value === 'checking') return
  healthController = new AbortController()
  const controller = healthController
  const timeout = setTimeout(() => controller.abort(), 8000)
  healthState.value = 'checking'
  healthLabel.value = '检测中'
  try {
    const result = await checkHealth(controller.signal)
    healthState.value = result.ok ? 'up' : 'warning'
    healthLabel.value = `后端可达 · ${result.status}`
    healthDetail.value = '健康检查仅说明后端可达，不代表模型或 Dify 调用正常。'
  } catch (error) {
    healthState.value = 'down'
    healthLabel.value = '检测失败'
    healthDetail.value = controller.signal.aborted ? '健康检查超时（8 秒），请检查后端和代理目标。' : `健康检查失败：${errorMessage(error)}。请检查后端和 Vite 代理目标。`
  } finally {
    clearTimeout(timeout)
    if (healthController === controller) healthController = undefined
  }
}

onMounted(() => { void loadConversations({ selectLatest: true }) })
onBeforeUnmount(() => healthController?.abort())

function switchMode(nextMode: ChatMode) { if (!busy.value) mode.value = nextMode }

function channelShort(item: ConversationSummary): string {
  const mapped = modeFromChannelCode(item.channelCode)
  return mapped ? MODES[mapped].short : '??'
}

function channelTagClass(item: ConversationSummary): string {
  const mapped = modeFromChannelCode(item.channelCode)
  return mapped || 'unknown'
}

function formatConversationTime(value: string): string {
  if (!value) return ''
  const date = new Date(parseServerTime(value))
  const now = new Date()
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
  if (sameDay) {
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  }
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  return `${month}-${day} ${time}`
}
</script>

<template>
  <div class="app-shell">
    <aside class="sidebar">
      <a class="brand" href="/" aria-label="Agent Lab 首页"><span class="brand-mark"><UiIcon name="code" :size="23" /></span><span>Agent<span class="brand-light"> Lab</span><small>LOCAL DEVELOPMENT</small></span></a>

      <div class="sidebar-section">
        <p class="nav-label">调用模式 <span>02</span></p>
        <nav class="mode-navigation" aria-label="调用模式">
          <button v-for="(item, key) in MODES" :key="key" class="mode-button" :class="{ active: mode === key }" :aria-pressed="mode === key" :disabled="busy" @click="switchMode(key)">
            <span class="mode-icon"><UiIcon :name="key === 'agent' ? 'terminal' : 'workflow'" :size="20" /></span>
            <span><strong>{{ item.label }}</strong><small>{{ key === 'agent' ? 'Java 原生调用链路' : 'Dify 工作流调用' }}</small></span>
            <span v-if="mode === key" class="active-dot" />
          </button>
        </nav>
      </div>

      <div class="sidebar-section history-section">
        <div class="history-header">
          <p class="nav-label">历史会话 <span>{{ String(conversations.length).padStart(2, '0') }}</span></p>
          <button class="icon-action-button" title="刷新历史会话" aria-label="刷新历史会话" :disabled="busy || loadingConversations" @click="loadConversations()">
            <UiIcon name="refresh" :size="13" />
          </button>
        </div>
        <button class="button new-chat-button" :disabled="busy" @click="startNewConversation">
          <UiIcon name="plus" :size="14" />新建对话（{{ MODES[mode].short }}）
        </button>
        <div v-if="loadingConversations && !conversations.length" class="history-placeholder">
          <span class="mini-spinner" /><span>正在加载历史会话…</span>
        </div>
        <div v-else-if="!conversations.length" class="history-placeholder">暂无历史会话，发送消息后自动保存</div>
        <ul v-else class="conversation-list" aria-label="历史会话列表">
          <li v-for="item in conversations" :key="item.conversationId">
            <button
              class="conversation-item"
              :class="{ active: item.conversationId === activeConversationId }"
              :aria-current="item.conversationId === activeConversationId ? 'true' : undefined"
              :disabled="busy"
              :title="`${item.title || '新对话'} (${item.channelCode})`"
              @click="selectConversation(item.conversationId)"
            >
              <span class="conversation-item-top">
                <span class="channel-badge" :class="channelTagClass(item)">{{ channelShort(item) }}</span>
                <span class="conversation-title">{{ item.title || '新对话' }}</span>
              </span>
              <span class="conversation-time">{{ formatConversationTime(item.lastMessageAt || item.createdAt) }}</span>
            </button>
          </li>
        </ul>
      </div>

      <div class="route-card">
        <span class="field-caption">CURRENT ENDPOINT</span>
        <code>{{ MODES[mode].path }}</code>
        <div><span class="method">POST</span><span>{{ activeConversationId ? '已绑定多轮会话' : '首轮自动创建会话' }}</span></div>
      </div>

      <div class="sidebar-bottom">
        <div class="session-card">
          <span class="field-caption">CURRENT CALLER</span>
          <strong>{{ user.callerId }}</strong>
          <span>{{ user.tenantId }} · {{ user.callerType }}</span>
          <button class="button secondary-button" @click="emit('logout')"><UiIcon name="logout" :size="14" />退出登录</button>
        </div>
        <div class="local-indicator"><span class="state-dot" />Cookie + Session</div>
        <p>会话由后端验证，支持多轮上下文持久化。<br />密钥由 Java 后端管理。</p>
        <div class="sidebar-version"><span>Vue 3 + TypeScript</span><span>v1.2</span></div>
      </div>
    </aside>

    <main class="main-content">
      <header class="page-header"><div><div class="breadcrumb">开发工具<span>/</span>接口调试</div><div class="page-title-row"><h1>Agent 接口调试台</h1><span class="local-badge">LOCAL</span></div><p>调试请求，观察响应，了解 Agent 的每一步。</p></div><div class="header-controls"><button class="button mobile-logout secondary-button" @click="emit('logout')">退出登录</button><div class="health-control"><button class="button health-button" :disabled="healthState === 'checking'" @click="health"><UiIcon name="pulse" :size="17" />{{ healthState === 'checking' ? '正在检测…' : '检测后端连接' }}</button><span class="health-label" :class="healthState" role="status"><span class="state-dot" />{{ healthLabel }}</span></div></div></header>
      <div v-if="authError" class="health-alert" role="alert"><UiIcon name="info" :size="16" /><span>{{ authError }}</span><button class="inline-button" :disabled="verifying" @click="emit('verify')">{{ verifying ? '验证中…' : '重新验证会话' }}</button></div>
      <div v-if="historyError" class="health-alert" role="alert"><UiIcon name="info" :size="16" /><span>{{ historyError }}</span><button class="inline-button" :disabled="loadingConversations || busy" @click="loadConversations()">{{ loadingConversations ? '加载中…' : '刷新历史列表' }}</button></div>
      <div v-if="healthState === 'down' || healthState === 'warning'" class="health-alert" role="alert"><UiIcon name="info" :size="16" />{{ healthDetail }}</div>
      <section class="mode-overview"><div class="mode-overview-icon"><UiIcon :name="mode === 'agent' ? 'terminal' : 'workflow'" :size="20" /></div><div><h2>{{ MODES[mode].label }}</h2><p>{{ MODES[mode].description }}</p></div><span class="compatibility-badge"><span class="state-dot" />JSON / SSE 兼容 · 多轮持久化</span></section>
      <div class="workspace-grid">
        <ChatPanel
          :mode="mode"
          :records="currentRecords"
          :selected-id="selectedRecord?.id"
          :conversation-id="activeConversationId"
          :conversation-title="activeConversation?.title"
          :loading-messages="loadingMessages"
          v-model:draft="draft"
          :busy="busy"
          :state="state"
          :status="status"
          :validation-error="validationError"
          @send="send"
          @stop="stop"
          @new-chat="startNewConversation"
          @select="selectRecord"
        />
        <DebugPanel
          :record="selectedRecord"
          :path="MODES[mode].path"
          :draft="draft"
          :conversation-id="activeConversationId"
          v-model:log-limit="logLimit"
        />
      </div>
      <footer class="page-footer"><span><UiIcon name="info" :size="13" />健康检查成功 ≠ 模型或 Dify 调用成功</span><span>会话历史与工具轨迹由后端持久化 · 刷新可自动恢复</span></footer>
    </main>
  </div>
</template>
