# 项目全貌与历史决策

审计日期：2026-12-10。目标环境：Google Antigravity。本文件描述当前实际代码，不要求迁移工具具备特定插件或自动加载机制。

## 1. 依据、范围和文档优先级

- 当前仓库：`C:\GPTproject\codeAgentApp`，包名 `agent-api-console`，版本 `1.0.0`；当前已完成阶段一多轮会话与工具调用轨迹前端改造（工作区待提交，基于前端历史基线 `e832929`）。调试台页脚的 v1.2 是界面文案，不是 package.json 包版本。
- 已完整读取 `docs/migration/` 下全部草稿：**仅 `chat_1.md` 一份**，没有 chat_2 / chat_3。该草稿为历史证据，保留原文，不就地改写。
- 对照当前 `src/`、`tests/`、`scripts/`、Vite/TS 配置、package.json/lock、README、`docs/backend-auth-audit.md` 及本地 `.qa/` 记录。
- 另只读核对同工作区外部后端 `C:\GPTproject\codeAgentProject\spring-agent-learning`，代码基线已同步至 `349fac8`（已完成阶段一全部底座：T1 统一租户查询过滤、T2 写入租户约束、T3 Redis 集中会话、V7 多轮会话/消息/工具调用轨迹持久化，后端 412 项测试通过）。后端不是本仓库的一部分；前端任务不得直接改写后端业务代码或操作其数据库。
- 优先级：**当前代码中的实现事实 + 最新明确决策 > 本次整合文档 > 2026-10-30 审计/README 的历史结论 > 聊天草稿**。若代码与新明确需求冲突，标为差距，不能声称已实现。
- 接手顺序：根 `AGENTS.md` → 本文件 → `PENDING_PLANS.md` → 需要追溯时再读历史草稿。后端若不在新环境，须明确未核对，不能把本次外部源码快照当作永远不变的合同。

## 2. 业务范围和技术基线

为 Java Agent 学习和联调提供中文单页：登录、调用自建 Agent 或 Dify Workflow、多轮会话历史管理与刷新恢复、观察真实 JSON/SSE 与工具调用轨迹、取消接收、查看请求和事件、健康检查。Cookie Session 是身份会话，多轮上下文与工具调用轨迹由后端数据库按租户+本人归属持久化。

全栈长期业务演进方向已确立为**多租户「智能电商履约与售后风控中台」（C 端自助售后 Agent + B 端客服/风控坐席 Copilot 工作台）**。当前前端已完成阶段一多轮会话与工具轨迹协同改造，后续将严格跟随服务端冻结的接口契约分阶段演进（权限感知、逆向售后写工具 HITL 二次确认卡片、B 端坐席工单审批与轨迹观测），在对应后端接口契约确认前不提前伪造字段或引入无关重框架。

已实现：两种模式分别保存草稿、当前会话绑定与展示记录；侧边栏历史会话列表（带 `AG`/`DF` 标签与本地时间）、新建对话、刷新/重新登录自动恢复最近会话；多轮 `conversationId` 续聊与 `X-Conversation-Id` 绑定；可折叠工具调用轨迹卡片（入参/返回 JSON 纯文本展示、状态与耗时）；多行问题/Ctrl+Enter/空白校验；示例填入；复制；安全纯文本和代码缩进；用户上滚时尽量不抢滚动；选中历史或实时请求查看调试；停止接收；登录、会话恢复、身份隔离和退出。未实现注册、改密、模型/工作流管理、上传、前端本地数据库、权限管理或权限发现界面。

### 版本：声明范围不等于当前安装版本

以 `package-lock.json` 的顶层 node_modules 条目为准，使用 `npm ci` 重现；不是查询网络最新发行版。

| 依赖 | package.json | 当前锁定 |
| --- | --- | --- |
| Vue | ^3.5.22 | 3.5.44 |
| Vite | ^7.1.12 | 7.3.7 |
| TypeScript | ~5.9.3 | 5.9.3 |
| Vitest | ^3.2.4 | 3.2.7 |
| vue-tsc | ^3.1.1 | 3.3.13 |
| @vitejs/plugin-vue | ^6.0.1 | 6.0.10 |
| @types/node | ^24.10.0 | 24.19.2 |

Node 要求 >=22.12.0，本次执行使用 24.14.0；本机 npm 11.9.0，仓库未另行锁定 npm 版本。Composition API、`<script setup>`、原生 fetch、普通 CSS；无 Vue Router、Pinia、Axios、大型 UI 库、前端 SQL/ORM。

| 命令 | 行为 |
| --- | --- |
| `npm ci` | 按锁文件安装；需要可用的包源 |
| `npm run dev` | Vite，127.0.0.1:5173，strictPort；占用端口时报错，可显式传 `-- --port 5174` |
| `npm run typecheck` | vue-tsc 检查应用，再用 tsc 检查 Vite 配置及测试 |
| `npm test` / `npm run test:watch` | Vitest 一次运行 / 监听 |
| `npm run build` | 类型检查 + Vite 构建，产物 dist/ |
| `npm run preview` | 本地预览 dist/，默认 4173；不是生产服务器 |
| `npm run verify:backend` | 真实后端协议冒烟；会创建匿名 CSRF 会话，带账号时调用模型并注销测试会话 |

没有 lint、浏览器 E2E 或数据库迁移命令。不要把不存在的命令写入验收结果。

## 3. 模块与数据模型索引

| 位置 | 职责/约束 |
| --- | --- |
| `src/main.ts`、`index.html` | 创建 Vue 应用、引入普通 CSS；中文文档 |
| `src/App.vue` | 认证状态控制挂载；`/login` 与 `/` 的 History API 守卫；焦点/可见性复查 |
| `src/api/http.ts` | ApiError、ProblemDetail 回退、同源凭证、共享 CSRF 请求、缓存失效和安全事件 |
| `src/api/auth.ts` | URLSearchParams 表单登录、204 校验、登录后 CSRF 轮换、当前用户、POST 注销 |
| `src/composables/useAuth.ts` | checking/anonymous/authenticated/unavailable，验证代次、注销失败、后台复查和调用者 key |
| `src/types/auth.ts` | CurrentUser：tenantId、callerType（USER/APPLICATION）、callerId；没有 roles/permissions/username |
| `src/api/chat.ts` | 经统一 HTTP 层发聊天（透传 `conversationId` 并提取 `X-Conversation-Id`）；JSON/SSE/未知协议分支及 SSE 生命周期；会话历史 API（`listConversations`、`createConversation`、`getConversationMessages`）及严格运行时校验；兼容导出 ChatApiError；公开健康检查直接 fetch |
| `src/utils/sse.ts` | 与网络无关的增量分帧，消费换行及 data/event/id，忽略心跳，EOF 丢弃未闭合帧 |
| `src/composables/useChat.ts` | 按模式隔离 drafts/records/selectedIds/conversationIds；一次一个 POST；历史列表/详情加载独立 `AbortController` 与代次防竞态；UTC 时间解析、消息配对映射与发送后工具轨迹安全回填 |
| `src/types/chat.ts` | MODES 路由与后端渠道码映射（`local-agent`/`dify-workflow`）、ChatRequest、ConversationSummary/Detail/ToolTraceItem、ChatRecord、DebugInfo、SseEvent 和回调类型 |
| `src/components/LoginView.vue` | 登录表单/错误/重试；提交即清空组件密码字段 |
| `src/components/DebugConsole.vue` | 登录后的调试布局、自动加载并恢复最近会话、左侧历史会话列表与新建对话、当前调用者、模式、健康检查和退出 |
| `ChatPanel.vue` / `DebugPanel.vue` | 当前会话标题/新建对话、可折叠工具调用轨迹卡片、输入与正文/滚动/复制；实际请求体（含 `conversationId`）、Response `Conversation ID`、历史与实时区分、事件、错误 code、时间/耗时 |
| `UiIcon.vue`、`src/styles.css`、`public/favicon.svg` | 内置图标、响应式 CSS 和本地图标，无远程字体依赖 |
| `tests/{sse,chat,useChat,http,auth,useAuth}.test.ts`、`helpers.ts` | 当前六组测试及内存流/HTTP 替身 |
| `scripts/verify-backend.mjs` | Node fetch + 内存 Cookie jar；JSON/SSE 和认证协议冒烟；不等同前端分帧/E2E 测试 |
| `vite.config.ts`、`.env.example` | 开发/preview 代理；仅代理 `/api`、`/actuator`，不删除路径前缀 |
| `.run/启动前端.run.xml` | IDEA npm 运行配置；Node 固定路径需按迁移机器调整 |
| `README.md`、`docs/backend-auth-audit.md` | 操作和 10 月鉴权证据；涉及最新后端的过时描述见第 7 节 |
| `docs/migration/chat_1.md` | 原始交接证据；不作为最新权限/数据库约定 |

内存对象：`ChatRecord={id,question,answer,state,status,error?,fromHistory?,messageId?,toolTraces?,debug}`；`debug` 保存路径、真实请求体（含可选 `conversationId`）、响应头 `conversationId`、开始/结束时间、HTTP、Content-Type、响应模式、计数、有限事件和错误。请求状态为 idle/requesting/complete/stopped/failed。前端自身无浏览器数据库；会话历史与工具轨迹由后端持久化并在挂载/切换时按需加载，注销或身份变化仍会卸载组件并丢弃内存态。

日志默认保留最近 100 条，可选 50/100/200；事件名预览 120 字符、data 预览 2000 字符、错误响应预览 8000 字符。**这些限制不限制完整正文，也不限制整个会话的消息数量。** 当前没有分页、虚拟列表或长期保存策略，属于轻量调试台的取舍。

## 4. 核心链路与协议

```mermaid
flowchart LR
  L[登录页] --> C[获取 CSRF]
  C --> F[表单 POST 登录]
  F --> R[204 后重取 CSRF]
  R --> M[GET 当前用户]
  M --> U[挂载调试台]
  U --> H[同源 Cookie/CSRF 请求]
  H --> V[Vite 代理]
  V --> B[Java 鉴权和权限检查]
  B --> A[Agent SSE]
  B --> D[Dify JSON]
  A --> P[增量解码/分帧]
  D --> J[读取 answer]
  P --> S[useChat 状态与正文]
  J --> S
```

### 身份与请求生命周期

1. 初次进入先查询 `/api/auth/me`；初次验证失败/协议错误进入登录或 unavailable，不能挂载调试台。后台复查遇到临时网络错误时保留此前已验证身份并显示错误，不冒充已经注销；所有业务请求仍由后端强制检查。
2. 登录前获取 `{headerName,token}`，以服务端提供的头名发送。登录表单仅 username/password，成功必须 204；旧 CSRF 作废，重取后再查询 `/me`，不能自行组装用户。
3. HTTP 层明确 same-origin、no-store、redirect:error；CSRF 仅内存缓存。共享令牌请求有独立 10 秒期限，单个调用取消不会取消其他调用所需的令牌。Auth 组合操作有 15 秒期限；健康检查为 8 秒。
4. 非 2xx 先生成带 status/code 的 ApiError。读取 detail，其次 message、普通文本、HTTP 状态说明；不成为助手正文。401 非登录接口通知失效；CSRF_INVALID 清令牌并复查；普通 FORBIDDEN 不清身份。
5. 聊天没有自动重试/重放。请求与认证各有代次；旧 finally、旧 token 请求和迟到 401 不可覆盖新会话。注销请求期间先卸载调试台；失败回报“退出未完成”，不虚称成功。
6. 调试台以 `[tenantId,callerType,callerId]` 为 key；换账号、退出、失效时卸载组件并停止流。重新获得焦点/可见时只复查已有已登录状态，不做定时保活。

### 业务请求与流

- 聊天请求发送 `{message}`（新对话首轮）或 `{message, conversationId}`（多轮续聊），不提交客户端组装的 `history`、用户/租户或权限；收到响应头 `X-Conversation-Id` 后立即绑定当前模式会话。两个模式共用当前登录会话，草稿、会话绑定和画布记录各自独立；生成中锁定重复发送、模式切换与历史会话切换。
- 登录后 `DebugConsole` 挂载时调用 `GET /api/chat/conversations?limit=50`，自动恢复最近活跃会话（按 `channelCode` 自动切到对应模式）并拉取 `GET /api/chat/conversations/{id}/messages`。后端 UTC `LocalDateTime`（无时区后缀）由 `parseServerTime` 统一按 UTC 解析后以本地时间展示。历史消息中 `FAILED` 助手记录写入错误区而不当作助手回答；实时轮次结束后静默刷新列表并按未占用的 `messageId` 安全回填 `toolTraces`，不覆盖实时 SSE 调试日志。
- Accept 同时接受 SSE、JSON、ProblemDetail。JSON 只读顶层字符串 answer；不读 Dify 原始 data.outputs.answer。
- SSE 用 `getReader()` + `TextDecoder(...,{stream:true})`，EOF flush；正确处理 UTF-8 跨块、拆包/合包、LF/CRLF/CR、多行 data、BOM 和注释。不是把每块当作完整 JSON。
- status 只更新状态；delta.text 原样追加；done 才标成功且不重加整段；error 保留部分正文并失败。未知事件只记日志；未闭合末帧或没有 done/error 的 EOF/读异常提示“连接中断，未收到完成事件”。终止事件后不再处理后续正文，也不等待服务端断开。
- AbortController 仅停止前端接收，不能保证后端任务即时取消。正文用 Vue 文本插值和 pre-wrap，不执行 HTML/Markdown。
- 健康检查公开、直接使用原生 fetch，不经统一 http.request；503 且带健康 status 时仍显示后端可达但 DOWN。不能把健康 UP 当作模型或工作流可用。

## 5. 外部后端：本次核对的最新状态

### 接口合同

Cookie + Session + CSRF 仍有效：HttpOnly JSESSIONID、SameSite=Lax、空闲超时默认 30m、登录更换 Session ID；Secure 由 SESSION_COOKIE_SECURE 控制。没有 JWT、Bearer、refresh token 或独立刷新接口；没有发现显式 CORS 放行配置。代理无需改变后端安全规则。

| 接口 | 最新条件/返回 |
| --- | --- |
| GET `/api/auth/csrf` | 公开；返回 headerName/token，可建立匿名 Session；no-store |
| POST `/api/auth/login` | 公开但必须 CSRF；表单 username/password；成功 204 |
| GET `/api/auth/me` | 已登录；仍只返回 CallerContext 的三个字段，无权限目录或角色列表 |
| POST `/api/auth/logout` | Cookie + CSRF；204，失效 Session/删 Cookie；匿名 CSRF 会话也可清理 |
| POST `/api/chat/chat` | **chat:agent:invoke**，请求 `{message, conversationId?}`，响应头 `X-Conversation-Id`，成功 SSE status/delta/done/error |
| POST `/api/chat/dify` | **chat:workflow:invoke**，请求 `{message, conversationId?}`，响应头 `X-Conversation-Id`，成功 JSON `{answer}` |
| GET `/api/chat/conversations?limit=20` | 需任一聊天入口权限；按 `lastMessageAt DESC` 返回本人历史会话列表（`limit` 限制 1..50），`no-store` |
| POST `/api/chat/conversations` | 需对应通道聊天权限及 CSRF；请求 `{channelCode, title?}`，返回新建会话摘要，`no-store` |
| GET `/api/chat/conversations/{conversationId}/messages` | 需任一聊天入口权限；返回本人会话详情、按 `seqNo` 升序消息及 `toolTraces`；不存在或越权返回 404 `CONVERSATION_NOT_FOUND` |
| GET `/actuator/health` / `/actuator/info` | 前者公开，后者要求登录 |
| 其他路径/方法 | 默认 denyAll；异步/错误派发放行不绕过原始 REQUEST 检查 |

错误码：401 UNAUTHENTICATED；错误密码/未知账号/停用账号统一 401 LOGIN_FAILED；403 CSRF_INVALID 或 FORBIDDEN；404 `CONVERSATION_NOT_FOUND`；**认证/会话基础设施异常返回 503 `AUTH_SERVICE_UNAVAILABLE` 或 `SESSION_SERVICE_UNAVAILABLE`（Redis 集中会话不可用）**。前端通用 detail 展示能呈现 503，现有前端单测已覆盖 404 `CONVERSATION_NOT_FOUND`，尚未单独覆盖 503 新增码。HTTP 200 的 SSE error 仍是业务失败，不等于 HTTP 鉴权 403。

**后端已有 RBAC，前端尚无权限发现/UI 控制。** 当前源码 `AuthenticatedUser.getAuthorities()` 返回权限集合，`CallerAuthorization` 保存身份和权限快照。Agent 根据权限按请求装配订单/物流工具，应用服务还会二次检查 `order:query` / `logistics:query` 及租户、本人归属；不属于本人或不存在返回相同 found:false。不能根据用户名在前端推断权限，不能凭新增前端字段赋权。权限/账号启停按登录时读取，不能承诺数据库改动会实时撤销已打开 Session/SSE 的快照。

### 数据源与表（后端只读索引）

- 正常账号来源：`DatabaseUserDetailsService`，Profile `!dev-memory`，以部署 `APP_TENANT_ID` 查账号及权限，使用只读 REPEATABLE_READ 事务；密码为已存 BCrypt 哈希。
- 内存开发账号仅在 **dev 与 dev-memory 同时启用**时生效。该模式 alice 具有两个聊天及两个工具权限，bob 只有工作流调用权限；这不是数据库模式账号或权限的保证。
- 后端使用 MySQL、Redis（Spring Session 集中会话）、MyBatis-Plus、Flyway；Spring Boot 3.5.16 / Java 17。已通过 `TenantContextFilter`、`TenantTaskDecorator`、`TenantWriteGuardInnerInterceptor` 与 `TenantLineInnerInterceptor` 落地统一租户作用域与 SQL 读写自动过滤/约束（按 `tenant_id` 默认隔离租户表，仅豁免全局表 `iam_permission`）。运行环境需由后端维护者提供租户、MySQL、Redis、模型及 Dify 配置；仅切到 dev 不再等于免数据库。
- 表：iam_user、iam_local_account、iam_role、iam_permission、iam_user_role、iam_role_permission、biz_order、biz_order_shipment、biz_chat_conversation、biz_chat_message、biz_chat_tool_trace。前端没有表结构或 SQL，也没有账号/角色/订单管理接口。
- 后端 `db/migration/mysql/` 中 V1–V3 建用户/本地账号/RBAC；V4/V5 保存聊天/工具权限目录；V6 建订单/运单；V7 建多轮会话/消息/工具调用轨迹表。当前迁移未提供固定订单 10001 的业务数据保证，前端示例仅是待替换/验证的数据样例。
- Flyway validate-on-migrate=true、baseline-on-migrate=false、clean-disabled=true；Spring SQL init=never。**本前端任务不得运行或改写这些迁移，不得为联调创建/赋权账号。**

### 最新源码定位

以下文件不在本仓库。Java 路径相对于外部后端 `business-service/src/main/java/com/example/agent/business/`，资源路径相对于 `business-service/src/main/resources/`：

| 路径 | 核对内容 |
| --- | --- |
| `security/config/BusinessSecurityConfiguration.java`、`security/session/` | Session/CSRF/登录/注销、Redis 集中会话与 503 异常处理、租户过滤器挂载、hasAuthority、503/401/403 |
| `tenant/`（`context/`、`web/`、`async/`、`config/`） | HTTP 与 SSE 统一租户作用域、MyBatis-Plus `TenantLineInnerInterceptor` 读过滤与 `TenantWriteGuardInnerInterceptor` 写约束 |
| `security/permission/BusinessPermissions.java`、`security/authorization/CallerAuthorization.java` | 四个权限码、不可变授权快照 |
| `identity/web/AuthController.java`、`identity/security/AuthenticatedUser.java`、`identity/security/SecurityContextCurrentCallerProvider.java` | 当前用户返回结构和真实权限来源 |
| `identity/adapter/persistence/DatabaseUserDetailsService.java`、`identity/adapter/persistence/mapper/LocalAccountMapper.java` | 租户/账号/权限读取 |
| `identity/adapter/dev/DevAccountConfiguration.java` | 显式内存模式与示例账号权限差异 |
| `chat/web/ChatController.java`、`chat/web/ChatConversationController.java`、`chat/application/ChatConversationService.java`、`chat/execution/impl/LocalAgentExecutor.java` | 请求 DTO（含 `conversationId`）、`X-Conversation-Id`、多轮历史加载与持久化、工具轨迹落库、SSE/JSON、按授权装配工具 |
| `order/application/OrderQueryService.java`、`logistics/application/LogisticsQueryService.java` | 工具权限及本人归属复核 |
| 资源 `mapper/identity/LocalAccountMapper.xml`、`db/migration/mysql/`、`application*.yml` | 持久化关系、迁移与环境依赖 |

## 6. ADR：保留的决策与妥协

| ADR | 决策/理由 | 当前状态/代价 |
| --- | --- | --- |
| ADR-01 | 轻量 Vue 单页，Composition API + 条件挂载/History 守卫；学习调试功能不需要完整路由/状态框架 | 沿用；没有复杂路由或自动浏览器守卫测试 |
| ADR-02 | Cookie Session + CSRF 与后端一致，不自建 JWT；204 后仍取新 CSRF 并查 /me | 沿用；依赖浏览器 Cookie、后端可用性及真实用户资料 |
| ADR-03 | 页面展示与 http/auth/chat/SSE/状态分层；分帧与网络块解耦 | 沿用；手写解析器需保留协议测试 |
| ADR-04 | 按 Content-Type 保留 JSON/SSE 双分支，Agent 迁移到流式时不破坏 Dify | 沿用；兼容旧 JSON 不代表允许绕过缺失的登录接口 |
| ADR-05 | 不自动重放聊天、按代次取消/隔离迟到回调 | 沿用；CSRF 失效后由用户明确重发，避免重复模型/工具调用 |
| ADR-06 | 不臆造角色/权限，后端始终执行授权；早期不做权限能力发现 | **需按最新 RBAC 重新决策**；当前 /me 仍无权限列表，前端显示两个模式但不能承诺都可调用 |
| ADR-07 | 纯文本、有限事件预览、工具轨迹 JSON 纯文本折叠展示，保持代码缩进和安全 | 沿用；无 Markdown、高亮或浏览器本地数据库；历史消息由后端持久化加载 |
| ADR-08 | Vite 同源代理，避免放宽后端 CORS 和安全链 | 沿用；生产必须另配同源反代、SPA 回退及 SSE 非缓冲 |
| ADR-09 | 真实调用者变化时卸载调试组件并中止进行中请求；身份会话与多轮对话历史由后端分别持久化 | 沿用升级；退出/切账号仍立即清空前端内存态，重新登录后从后端重新拉取本人会话历史 |
| ADR-10 | 历史证据、当前代码、当前验证分开；缺少既定方案时不编造待办 | 本次整合沿用；T 队列为空不等于没有缺陷/待决策项 |

## 7. 去重与冲突裁决

只有一份草稿，因此**不存在草稿之间互相矛盾**。存在草稿/旧审计/README 与最新外部后端的时间性冲突，以下按当前源码裁决；原文仍作为历史保留。

| 历史说法/易混淆点 | 当前事实和处置 | 是否需人工拍板 |
| --- | --- | --- |
| chat_1、旧审计：“仅判断登录，getAuthorities 为空，无细粒度权限” | 已过时。后端 hasAuthority + 工具权限 + 数据归属已实现；前端没有能力发现接口。不能继续宣传登录可调用全部模式 | 事实无需选择；是否做权限感知 UI/扩展后端契约，见 PENDING D1 |
| “dev 即提供内存 alice/bob，APP_DEV_* 密码即可联调” | 已过时。默认数据库；内存需 dev & dev-memory。现有 dev 启动示例需结合 DB/租户，不承诺免 DB | 环境模式和测试账号/数据需后端维护者确认 |
| “订单10001是后端固定模拟订单” | 已过时。现为数据库本人范围查询，迁移不保证该数据；保留示例字符串不能充当真实数据存在证据 | 要使用哪套测试数据，见 D2 |
| 登录只有密码错误 401 的情况 | 新增 503 AUTH_SERVICE_UNAVAILABLE；当前通用错误层可展示，不得提示为密码错误或自造成功 | 是否补迁移前专项回归，见 D2 |
| “统一 API 封装”被理解为所有 fetch 都经过 http.ts | 实际只有受保护 API/认证走统一层；公开健康检查单独 fetch，脚本有独立 Cookie jar | 无需；以代码范围为准 |
| “身份验证失败都立即清除已登录用户” | 初次失败不进调试台；后台网络错误保留此前已验证身份并报错。只有确定失效才清理 | 无需；不能误把保留状态理解为绕过后端 |
| 脚本已登录分支 skipped，但浏览器登录/业务 passed | 不矛盾：脚本未获密码；用户手动在浏览器输入。两份记录是不同验证方式 | 无需；不可用一份替代另一份 |
| 76 测试通过与真实接口成功 | 本次 12-09 重跑的是前端测试/构建；10-30 的真实联调不代表最新 RBAC/数据库也已复验 | 无需；保留日期和覆盖边界 |
| 包版本 1.0.0 与界面 v1.1 | 源码现存文案不一致，按 package.json 定义包版本；不据此升级版本 | 暂不立项，不影响协议 |

## 8. 当前验证、技术债与迁移注意

### 本次实际完成的验证（2026-12-10）

- 完成了多轮会话历史列表、新建对话、刷新/重新登录恢复、多轮 `conversationId` 续聊及工具调用轨迹折叠展示改造。
- `npm run typecheck` 通过。
- `npm test`：6 个文件、85 项全部通过（SSE 20、chat 20、useChat 12、HTTP 13、auth 7、useAuth 13）。
- `npm run build` 通过，Vite 7.3.7（耗时 860ms）。
- 用户本机浏览器真实联调通过（对接 `business-service` + MySQL V1–V7 + Redis 集中会话）：重新登录/刷新后历史会话列表与消息正常恢复、多轮继续对话正常、不同账号会话隔离正常。同时在 `20:48` 联调 Dify Workflow 时仍观察到其回答时间为 `次日 04:48`（约 +8h 偏差），前端按既定约束原样展示未做文本篡改，保留为 D3 后续排查。

### 历史联调和遗留问题

`.qa/browser-verification.json` 及图片记录 2026-10-30 的真实手工登录、SSE 120 事件/done、Dify JSON、普通403、注销及旧页面会话失效；这些不是性能指标或当前后端回归证据。

历史 Dify 回答比北京时间快约 8 小时：请求约 2026-10-30 20:23，回答 2026-10-31 04:23:48（UTC+8）。前端当前只原样展示 answer，未实现时间纠正。**根因未确定、本次未复现**，不能断言现在仍有此问题或直接给文本减 8 小时。

已知缺口：

1. 最新后端 RBAC/数据库/503 与前端回归覆盖有差距。`verify-backend.mjs` 的已登录分支假设同一账号能成功调用两个聊天接口，不适合直接判定“只有工作流权限”的账号；合法 403 会被该脚本记失败，必须区分测试前提与实现故障。
2. 未实际等待默认 30 分钟自然空闲超时；只历史验证过注销导致的真实失效。权限快照实时撤销、长 SSE 与 Session 清理组合未验证，不做立即停止保证。
3. 未验证数据库账号/角色/权限/本人订单全矩阵；前端订单 10001 示例和 README 的模拟订单说明已滞后。
4. 无自动浏览器 E2E、CI、lint；现有测试主要覆盖纯逻辑和内存响应。没有“已配置好 Antigravity 自动运行”的保证。
5. `.qa/` 被 .gitignore 排除；本机证据虽存在，单靠 Git 迁移不会携带。迁移前人工选择脱敏证据或只保留文字摘要，不复制 Cookie/凭证或整个缓存。

### 环境与部署

- 新环境按 lock 安装；不要复制 node_modules、dist、.npm-cache、浏览器会话来冒充可复现环境。新增文档和现有未跟踪草稿需自行纳入迁移，当前任务不代做 Git 暂存/提交。
- `.env.local` 不入库。VITE_BACKEND_TARGET 默认 localhost:8080，仅用于代理，改后重启；前端不需要也不应接收模型/数据库密钥。
- IDEA 固定 Node 路径只适用于原机器；新编辑器用通用 npm 脚本，不能假定识别该 IDEA 文件。明确让接手 AI 阅读根 AGENTS，不假定平台自动加载规则。
- 受限 Windows 执行环境曾报 esbuild `spawn EPERM`；允许必要子进程后通过。npm 的 Unknown user config home 警告来自本机配置，不是仓库功能失败，不为此修改业务逻辑。
- 使用现代浏览器；实现依赖 Fetch/ReadableStream/TextDecoder/AbortSignal.any/timeout/Clipboard API，未提供兼容旧浏览器的 polyfill。
- 正式部署需由部署方提供 `/api`、`/actuator` 同源代理、SPA `/login` 回退、SSE 不缓冲以及正确 HTTPS/Cookie Secure。尚无确认的部署目标或配置方案，本次不发布网站。

## 9. 维护规则

运行约束只放 AGENTS；当前事实、ADR、冲突和债务放本文件；已确认待实施任务及待人工决策项放 PENDING_PLANS。不要在三份文件中复制整段草稿。后续修改接口、权限、数据源或测试基线时同步这三处的相关部分，并保留历史稿日期。
