<script setup lang="ts">
import { ref } from 'vue'
import UiIcon from './UiIcon.vue'

defineProps<{ busy: boolean; error: string; notice: string; unavailable: boolean }>()
const emit = defineEmits<{ login: [username: string, password: string]; retry: [] }>()
const username = ref('')
const password = ref('')
const validationError = ref('')

function submit() {
  if (!username.value.trim() || !password.value) { validationError.value = '请输入用户名和密码。'; return }
  validationError.value = ''
  const submittedPassword = password.value
  password.value = ''
  emit('login', username.value.trim(), submittedPassword)
}
</script>

<template>
  <main class="login-page">
    <div class="login-brand"><span class="brand-mark"><UiIcon name="code" :size="24" /></span><span>Agent<span class="brand-light"> Lab</span></span></div>
    <div class="login-layout">
      <section class="login-intro"><p class="login-eyebrow">JAVA AGENT · LOCAL CONSOLE</p><h1>登录后，<br />继续探索 Agent。</h1><p class="login-description">调试接口、观察流式响应，<br />从一次请求理解完整的调用链路。</p><div class="login-features"><span><UiIcon name="terminal" :size="18" />自建 Agent · SSE 输出</span><span><UiIcon name="workflow" :size="18" />Dify Workflow · JSON 响应</span><span><UiIcon name="lock" :size="18" />后端验证 · Cookie 会话</span></div></section>
      <section class="login-card panel" aria-labelledby="login-title"><div class="login-lock"><UiIcon name="lock" :size="24" /></div><h2 id="login-title">登录调试台</h2><p class="login-card-caption">使用后端配置的账号和密码</p><p v-if="notice" class="login-notice" role="status">{{ notice }}</p><div v-if="error || validationError" class="login-error" role="alert"><UiIcon name="info" :size="16" /><span>{{ validationError || error }}</span></div><form @submit.prevent="submit"><label for="username">用户名</label><input id="username" v-model="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" :disabled="busy" placeholder="请输入用户名" required @input="validationError = ''" /><label for="password">密码</label><input id="password" v-model="password" name="password" type="password" autocomplete="current-password" :disabled="busy" placeholder="请输入密码" required @input="validationError = ''" /><button class="button primary-button login-submit" type="submit" :disabled="busy"><span v-if="busy" class="mini-spinner" /><UiIcon v-else name="arrow" :size="17" />{{ busy ? '正在登录并验证会话…' : '登录并进入调试台' }}</button></form><button v-if="unavailable" class="button secondary-button login-retry" :disabled="busy" @click="emit('retry')">重新检测已有登录会话</button><p class="login-security-note"><UiIcon name="info" :size="14" />密码和 CSRF 令牌不会保存到浏览器本地存储。登录状态由后端会话决定。</p></section>
    </div>
    <footer class="login-footer">业务服务通过同源代理访问 · 模型与 Dify 密钥保留在后端</footer>
  </main>
</template>
