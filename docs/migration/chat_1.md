# 当前对话交接稿（chat_1）

来源仅为本聊天窗口历史；整理日期：2026-12-09。最近一次代码实现及运行验证完成于 **2026-10-30**，下述“已验证”均指当次结果。本次导出未重新审计源码或复跑检查。

## 1. 已达成的功能与实现要点

### 工程与启动

- 前端目录：`C:\GPTproject\codeAgentApp`；后端只读目录：`C:\GPTproject\codeAgentProject\spring-agent-learning`。
- 已生成完整可运行的中文“Agent 接口调试台”：Vue 3、Vite、TypeScript、Composition API、`<script setup>`、原生 fetch、普通 CSS；没有 Vue Router、Pinia、大型 UI 库。
- Node 要求 `>=22.12.0`，当次验证使用 `24.14.0`；依赖已安装并生成 `package-lock.json`。
- 命令：`npm install` / `npm ci`、`npm run dev`、`npm run typecheck`、`npm test`、`npm run test:watch`、`npm run build`、`npm run preview`、`npm run verify:backend`。
- 开发地址 `http://127.0.0.1:5173`，构建产物 `dist/`，本地构建预览默认端口 4173。
- `.env.example`：`VITE_BACKEND_TARGET=http://localhost:8080`；通过 `.env.local` 或启动环境变量修改，修改后重启 Vite。
- `vite.config.ts` 代理 `/api`、`/actuator`，保留完整路径；`timeout`、`proxyTimeout` 为 0，不聚合 SSE 响应。开发和本地 preview 均有代理，生产静态托管另需反向代理。
- 已配置 IDEA 点击启动：`.run/启动前端.run.xml`，运行配置名“启动前端”，执行 `npm run dev`；Node 路径固定为 `C:/Program Files/nodejs/node.exe`，迁移机器后需要核对。IDEA 需支持 npm / Node.js，新配置未出现时重新打开工程。

### 核心前端文件

| 文件 | 最终职责 |
| --- | --- |
| `src/App.vue` | 登录状态与页面守卫；未确认身份时不挂载调试台；维护 `/login` 与 `/`，处理直接访问、刷新、浏览器返回、焦点和可见性变化 |
| `src/components/LoginView.vue` | 用户名 / 密码登录表单、错误提示、会话重试；提交后清空组件密码字段 |
| `src/components/DebugConsole.vue` | 登录后的原调试台；模式切换、健康检查、真实调用者信息、桌面及移动端退出按钮 |
| `src/api/http.ts` | 统一同源 Cookie、CSRF 获取 / 缓存 / 失效、ProblemDetail、401 / 403 安全事件；用请求代次隔离旧会话响应 |
| `src/api/auth.ts` | 表单登录、严格校验 204、登录后重新获取 CSRF、查询 `/me`、POST 注销 |
| `src/composables/useAuth.ts` | checking / anonymous / authenticated / unavailable 状态、登录及注销、会话复查、身份切换与异步结果隔离 |
| `src/types/auth.ts` | 后端 CallerContext 对应的 `tenantId`、`callerType`、`callerId`，不捏造用户名或角色 |
| `src/api/chat.ts` | 聊天 POST、响应类型判断、JSON answer 校验、SSE 读取及结束状态；兼容导出 `ChatApiError` |
| `src/utils/sse.ts` | 独立增量 SSE 分帧工具 |
| `src/composables/useChat.ts` | 两种模式独立草稿 / 记录、请求状态、停止 / 清空、日志上限、旧请求回调及 finally 隔离 |
| `src/components/ChatPanel.vue` | 多行输入、Ctrl+Enter、示例、纯文本回答、复制、跟随滚动及回到最新消息 |
| `src/components/DebugPanel.vue` | 折叠调试面板、选中请求、路径 / 请求体 / HTTP / Content-Type / 模式 / 时间 / 耗时 / 事件 / 错误 code |
| `src/components/UiIcon.vue`、`src/styles.css` | 内置 SVG 图标和普通 CSS 响应式布局，无外部图标或字体服务依赖 |
| `scripts/verify-backend.mjs` | 可重复的真实接口检查；默认只做无需真实账号的检查，不输出敏感凭证 |
| `README.md`、`docs/backend-auth-audit.md` | 启动、代理、操作、测试、后端源码依据、鉴权细节和未确认事项 |

### 后端最终契约（2026-10-30 实际源码）

- 后端已为 Maven 多模块工程：根 `pom.xml` 包含 `common-core`、`common-web`、`llm-api`、`llm-client`、`agent-core`、`llm-provider-responses`、`llm-service`、`business-service`。前端连接 **business-service**，默认 8080。
- 实际读取的关键后端文件：
  - `business-service/pom.xml`。
  - `business-service/src/main/java/com/example/agent/business/security/config/BusinessSecurityConfiguration.java`：过滤链、放行规则、登录与注销处理器、401 / 403。
  - `business-service/src/main/java/com/example/agent/business/identity/web/AuthController.java`：CSRF 和当前用户接口。
  - 同一 `identity` 包下 `adapter/dev/DevAccountConfiguration.java`、`security/AuthenticatedUser.java`、`security/SecurityContextCurrentCallerProvider.java`。
  - `business-service/src/main/resources/application.yml`、`application-dev.yml`。
  - `business-service/src/main/java/com/example/agent/business/chat/web/ChatController.java`、`chat/dto/ChatRequest.java`、`chat/dto/ChatResponse.java`、`web/GlobalExceptionHandler.java`。
  - `common-core/src/main/java/com/example/agent/common/core/context/CallerContext.java`、`CallerType.java`。
  - `business-service/src/test/java/com/example/agent/business/AuthenticationIntegrationTest.java`。
- 鉴权为 Spring Security + DaoAuthenticationProvider + BCrypt + **Cookie / Session / CSRF**。HttpBasic 关闭；没有 JWT、Bearer、刷新令牌或独立刷新接口。
- Cookie 为 `JSESSIONID`，HttpOnly、SameSite=Lax；Secure 由 `SESSION_COOKIE_SECURE` 控制，源码本地 HTTP 默认 false。Session 按需创建，登录时更换 Session ID；默认 **30 分钟空闲超时**。
- 未发现显式 CORS 放行配置；使用同源代理。CSRF 保持开启，公开登录接口也需要 CSRF。ASYNC / ERROR 派发允许继续，最初的聊天 REQUEST 仍须鉴权。

| 接口 | 请求及返回 |
| --- | --- |
| `GET /api/auth/csrf` | 公开，返回 `{headerName, token}`、no-store；可能创建匿名 Session，不代表登录成功 |
| `POST /api/auth/login` | CSRF + `application/x-www-form-urlencoded`，字段 `username`、`password`；成功 204，错误凭证 401 `LOGIN_FAILED` |
| `GET /api/auth/me` | 已登录，返回 `{tenantId, callerType, callerId}`、no-store；无 username / roles / permissions |
| `POST /api/auth/logout` | Cookie + CSRF；LogoutFilter 清理认证、使 Session 无效、删除 Cookie，成功 204；匿名 Session 也可被清理 |
| `POST /api/chat/chat` | 已登录 + CSRF；JSON `{message}`；最新实现为 SSE，事件 status / delta / done / error |
| `POST /api/chat/dify` | 已登录 + CSRF；JSON `{message}`；返回顶层 `{answer}`，Dify 原始结构由 Java 解析 |
| `GET /actuator/health` | 公开，返回健康状态；可达不代表模型或 Dify 成功 |
| `GET /actuator/info` | 要求已登录 |
| 其他路径 / 方法 | 默认 denyAll；已登录访问未登记路径返回 403 `FORBIDDEN` |

- 开发账号仅在 `dev` Profile 提供 alice / bob，密码来源为后端 `APP_DEV_ALICE_PASSWORD`、`APP_DEV_BOB_PASSWORD`。本窗口没有取得或保存真实密码，真实登录由用户在浏览器自行输入。
- `AuthenticatedUser.getAuthorities()` 返回空集合；当前只有是否登录的要求，没有细粒度角色 / 业务权限接口。前端显示真实调用者标识，两个聊天模式均对已登录用户开放。
- 后端开发启动方式已更新为：先在后端根目录执行 `mvn -pl business-service -am install -DskipTests`，再执行 `mvn -pl business-service spring-boot:run "-Dspring-boot.run.profiles=dev"`；账号密码及上游配置由后端运行者设置。本窗口没有自行构建或启动后端。
- 后端 README 存在未同步的旧描述，适配依据是实际 Java 源码和运行返回。

### 登录、错误与流式处理

- 登录：先 GET CSRF → 携令牌表单 POST 登录 → 严格接受 204 → 丢弃旧 CSRF 并重新获取 → `/me` 确认身份 → 展示调试台。所有受保护请求显式使用 `credentials: same-origin`。
- 页面初次打开 / 刷新及重新获得焦点会复查身份；身份不明时不显示调试台，不通过轮询维持会话。
- 安全错误是 `application/problem+json`，含顶层 `code`：401 `LOGIN_FAILED` 显示密码错误；401 `UNAUTHENTICATED` 清理身份并回登录页；403 `CSRF_INVALID` 丢弃令牌并复查 `/me`；403 `FORBIDDEN` 保留已登录状态并展示拒绝原因。
- 不自动重放聊天 POST。注销必须由后端 204 确认，失败明确提示重试；注销首先命中 CSRF 失效时会复查会话。
- 注销、登录失效、调用者改变时卸载调试组件，取消旧流并清除内存记录。调用者 key 包含租户、类型和 callerId，防止跨账号沿用记录。
- 普通 HTTP 错误按 `detail → message → 普通文本 → HTTP 状态说明` 展示，不能当助手正文。调试区保存必要错误片段及安全 code。
- 聊天 Accept 同时接受 SSE、JSON、ProblemDetail；先处理非 2xx，再依据 Content-Type 分支。未知类型明确报协议错误并取消响应。
- SSE 用 `getReader()` + TextDecoder 流式解码及 EOF flush；支持拆包 / 合包、中文跨字节块、LF / CRLF（含跨块 CRLF）、多行 data、注释心跳、BOM。
- status 只更新状态；delta.text 原样追加；done 完成且不重复追加正文；error 即使 HTTP 200 也标记失败并保留部分正文；未知事件仅记日志。EOF / 读取异常而无 done 或 error，提示“连接中断，未收到完成事件”；缺少空行的末尾 done 不算完成。
- AbortController 停止接收，显示“已停止接收”并保留正文；旧请求回调 / finally 不覆盖新请求。停止浏览器接收不保证后端 / 模型立即停止。
- 两种模式分别保存草稿 / 消息 / 调试选择；一次一个聊天请求，请求中锁定模式切换及重复发送。清空仅针对当前模式，必要时先停止接收。
- 回答用安全纯文本保留换行与缩进，可复制。自动滚动尽量尊重用户上滚；日志默认最近 100 条，可选 50 / 100 / 200，单条 data 预览上限 2000 字符，错误预览上限 8000 字符，均不裁剪正文。
- 三个页面示例：Java 接口 / 抽象类长回答；订单 10001 先订单后物流；北京时间。另在聊天中提供过长篇知识、Java 状态机完整代码、工具链和中英文 / 符号 / 代码格式测试提示词；仅为手动测试材料。

### 最后验证结果与边界

- 最终 `npm run typecheck`、`npm test`（**76 项 / 6 个测试文件**）、`npm run build` 全部通过；`git diff --check`、真实检查脚本语法检查通过。
- 测试文件：`tests/sse.test.ts`、`chat.test.ts`、`useChat.test.ts`、`http.test.ts`、`auth.test.ts`、`useAuth.test.ts`，辅助为 `helpers.ts`。覆盖流式协议及结束、HTTP 错误、Cookie / CSRF 轮换、登录验证、401 / 403、注销失败、会话失效、用户切换和异步竞争。
- 用户启动后端后，真实接口检查通过：健康 200、匿名 `/me` 401、缺 CSRF 登录 403、错误凭证 401、两个聊天接口匿名请求 401。
- 用户手动真实登录后，浏览器验证：显示 `demo-user-1 / demo-tenant-1 / USER`；已有账号错误密码仍被拒绝；Agent SSE 200，120 个事件，收到 done，约 2.04 秒；Dify JSON 200，约 19.02 秒；已登录访问 `/api/not-registered` 返回 403。
- 在同源第二标签页注销成功后，原标签页再次请求会识别真实 Session 失效、回登录页并清除旧记录；这验证了失效处理，但**没有等待 30 分钟自然空闲超时**。
- **已观察到的未解决业务问题**：Dify 对北京时间的回答为 `2026-10-31 04:23:48（UTC+8）`，实际请求约为 `2026-10-30 20:23` 北京时间，约快 8 小时。待核对工作流时间来源 / 时区转换，前端原样展示；没有确定修复方案或实施改动。
- 未穷举订单工具及全部业务问题，未验证生产 HTTPS / Cookie Secure / 反向代理和长 SSE 与会话清理的全部组合；没有细粒度角色权限接口可测。
- 证据：`.qa/backend-verification.json`（真实脚本）、`.qa/browser-verification.json`（真实浏览器）、`.qa/auth-sse.png`、`.qa/auth-dify.png`、`.qa/auth-session-expired.png`；`.qa/` 不参与构建。脚本没有真实密码，已登录分支如实标记 skipped；相应成功证据来自用户手动登录后的真实浏览器操作。
- `npm run verify:backend` 默认地址 `http://127.0.0.1:8080`；可用 `AUTH_TEST_BASE_URL` 改目标。仅明确提供 `AUTH_TEST_USERNAME` / `AUTH_TEST_PASSWORD` 时执行已登录检查，会发送两条简短测试问题，结果不输出密码 / Cookie / CSRF。
- 本窗口结束时已退出测试会话，并关闭本次临时前端进程与浏览器页。后续需自行启动服务，不能假定旧会话仍有效。

## 2. 明确确立的约束与红线

- **仅修改当前前端工程**；后端允许只读检查，禁止修改源码、配置、账号、构建文件或通过放开权限 / CSRF / CORS 解决问题。不要将前端放进后端 static 目录；先检查已有文件并保留用户内容。
- 以实际后端源码为依据。先确认目录可读并列出构建、安全及登录文件；无法读取时明确说明，不猜测接口或实施假定适配；业务不确定项集中记录。
- 必须真实登录并验证当前用户后才能进入调试台；禁止伪造登录成功、跳过鉴权或拿到匿名 CSRF Session 就认为已登录。后端测试代码中的密码不能当作实际运行密码。
- 每次聊天只发送当前 `message`；不增加 history、conversationId、modelCode、workflowCode、userId、租户 / 用户伪造请求头。调用者和 Dify 用户由后端认证上下文确定。
- 前端记录只为调试，不代表模型多轮记忆；Session 身份会话也不等于聊天上下文。记录仅存当前页面内存，不跨账号泄漏。
- 模型与 Dify 密钥只在后端；前端无相关输入框，不直连模型供应商或 api.dify.ai。密码 / CSRF / 用户身份不写入 localStorage 或 sessionStorage，凭证不写入调试日志和验证结果。
- 登录 / 注销、JSON / SSE、401 / 403 均严格遵循当前契约；不自行解读 Dify 原始 data.outputs.answer，不强制把所有聊天响应当 SSE，不把错误当普通回答。
- SSE 不能把网络块直接当 JSON，也不能使用 `response.text()` / `response.json()` 等待完整 SSE；不能用定时器切分整段答案伪造流式。必须处理 UTF-8、分帧、终止事件和取消竞争。
- 不能承诺点击“停止接收”就立即停止模型或后端任务；不能让日志限额影响正文完整接收；不能用回答字数或耗时判断 SSE 是否生效。
- 保持中文、简单清晰、安全纯文本展示和原调试能力；不新增没有后端接口的注册 / 改密 / 找回密码、模型管理、工作流管理、文件上传或角色权限功能。
- Vite 代理保留 `/api` 完整路径，支持 SSE 长连接；使用相对 URL，通过前端代理处理本地同源访问。
- 检查必须实际执行后才能说通过；模拟响应测试不能充当真实接口成功证据。未经验证的部署环境、权限能力和业务答案正确性明确说明。
- Windows 受限环境曾阻止 esbuild 子进程，报 `spawn EPERM`；允许必要本地子进程后测试 / 构建通过，这是执行环境限制。npm 的 `Unknown user config "home"` 警告来自已有全局配置，本工程没有为此修改全局配置。

## 3. 关键架构/设计决策（Why）

- **轻量单页，不加 Router / Pinia / UI 库**：目标是学习、接口调试和观察真实输出；Composition API 管理状态，条件挂载和 URL 守卫已满足登录后访问需求。
- **按职责拆分**：HTTP 层统一凭证与安全错误；auth API / composable 负责真实会话；chat API 负责响应协议；SSE 工具只分帧；useChat 管理请求生命周期；组件只负责交互和展示，便于测试和理解。
- **沿用后端 Cookie Session，而非自行引入 JWT**：安全链明确采用 Session、HttpOnly Cookie 和 CSRF；采用后端机制才能保持登录 / 注销和有效期一致。
- **204 后仍刷新 CSRF 并查 `/me`**：登录会更换 Session ID 并使旧 CSRF 失效；204 本身没有用户资料，匿名 Session 或前端缓存不能证明身份。
- **权限只做到后端已有粒度**：当前仅判断已登录，权限集合为空且没有权限接口；不得将空集合解释为无法使用全部功能，也不得捏造管理员权限。
- **401 / CSRF_INVALID / FORBIDDEN 分别处理**：过期 Session 的 POST 可能先被 CSRF 拦截，复查 `/me` 才能判断是否应回登录页；普通拒绝不应误判为注销。
- **聊天不自动重放，旧请求按代次隔离**：避免重复触发模型 / 工具及费用，也避免旧请求或旧会话的迟到响应破坏新请求状态。
- **调试组件随身份卸载 / 重建**：复用已有请求清理机制，在退出、过期或换账号时取消旧流和清除记录；以租户 + 调用者类型 + ID 隔离用户状态。
- **按实际 Content-Type 兼容 JSON / SSE**：原接口曾是 JSON，最终 Agent 已升级 SSE，Dify 仍是 JSON；前端自动识别可兼容不同业务响应，但不绕过缺失的鉴权接口。
- **fetch POST + 自有 SSE 分帧**：接口需要 JSON 请求体、CSRF 和 AbortController；增量解码 / 分帧不能依赖网络块边界，也不能用伪流式代替真实服务推送。
- **纯文本与有限日志**：保留代码换行 / 缩进且避免执行 HTML；调试预览有限、正文不截断，防止长流造成大量日志 DOM。
- **同源代理而非更改后端 CORS**：保持后端安全边界、Cookie 和 CSRF 机制，生产部署时由实际反向代理承接相同职责。
- **源码与验证分层记录**：后端 README 滞后，不能据旧说明适配；自动测试、真实脚本和真实浏览器证据分开，未验证事项不写成成功。

## 4. 已出方案但尚未实施的需求（重点）

无。
