# 后端鉴权与前端适配核对

核对日期：2026-10-30。后端目录：`C:\GPTproject\codeAgentProject\spring-agent-learning`。

本次实际读取了最新工作区源码（包括尚未提交的修改），没有修改后端源码、配置、构建产物或账号。以下结论以源码为依据，运行验证单独记录。

## 实际读取的文件

所有后端相对路径均相对于上述目录。

| 类别 | 文件 |
| --- | --- |
| Maven 父工程 | `pom.xml` |
| 服务构建及模块清单 | `business-service/pom.xml`；并已列出 `common-core`、`common-web`、`llm-api`、`llm-client`、`agent-core`、`llm-provider-responses`、`llm-service` 的 `pom.xml` |
| 安全过滤链、登录和注销处理 | `business-service/src/main/java/com/example/agent/business/security/config/BusinessSecurityConfiguration.java` |
| CSRF / 当前用户接口 | `business-service/src/main/java/com/example/agent/business/identity/web/AuthController.java` |
| 开发账号数据源 | `business-service/src/main/java/com/example/agent/business/identity/adapter/dev/DevAccountConfiguration.java` |
| 登录主体及权限 | `business-service/src/main/java/com/example/agent/business/identity/security/AuthenticatedUser.java` |
| 身份来源 | `business-service/src/main/java/com/example/agent/business/identity/security/SecurityContextCurrentCallerProvider.java` |
| 当前用户返回结构 | `common-core/src/main/java/com/example/agent/common/core/context/CallerContext.java`、`CallerType.java` |
| Session / Cookie 配置 | `business-service/src/main/resources/application.yml` |
| 开发账号密码配置来源 | `business-service/src/main/resources/application-dev.yml` |
| 聊天业务入口及 DTO | `business-service/src/main/java/com/example/agent/business/chat/web/ChatController.java`、`chat/dto/ChatRequest.java`、`chat/dto/ChatResponse.java` |
| 业务错误格式 | `business-service/src/main/java/com/example/agent/business/web/GlobalExceptionHandler.java` |
| 后端鉴权约定的测试证据 | `business-service/src/test/java/com/example/agent/business/AuthenticationIntegrationTest.java` |

已搜索后端主代码中的安全过滤链、CORS、CSRF、自定义身份、JWT/Bearer、刷新接口、映射路径及角色检查；没有发现另外的前端鉴权机制或独立权限接口。

## 鉴权机制

- Spring Security 的 `DaoAuthenticationProvider` + BCrypt 校验账号密码。
- `SessionCreationPolicy.IF_REQUIRED`，登录时通过 `changeSessionId()` 防止会话固定。
- 凭证是浏览器自动携带的 `JSESSIONID` Cookie；不是 JWT / Bearer。没有 access token / refresh token。
- Cookie 配置为 HttpOnly、SameSite=Lax，仅使用 Cookie 跟踪会话；Secure 由 `SESSION_COOKIE_SECURE` 控制，源码默认适用于本地 HTTP 的 false。
- `server.servlet.session.timeout: 30m` 是**空闲超时**，不是从登录开始计算的绝对有效期。没有刷新令牌接口；前端不轮询延长会话，也不伪造到期时间。
- 保留 `.csrf(Customizer.withDefaults())`。登录、注销、聊天等修改请求均需 CSRF；`permitAll` 不会跳过 CSRF。
- `GET /api/auth/csrf` 返回 `{ headerName, token }`，可创建匿名会话。匿名会话和拿到 CSRF 均不代表已登录。
- 登录成功会使原 CSRF 失效；必须重新获取后再调用聊天和注销。
- 没有显式启用跨域 CORS 配置，也未发现 `@CrossOrigin` / 全局 CORS 映射。前端通过同源 Vite 代理访问，保留后端安全配置。

## 实际接口与放行规则

| 接口 | 凭证 / 请求 | 返回与用途 |
| --- | --- | --- |
| `GET /api/auth/csrf` | 公开，浏览器携带已有 Cookie | JSON `{headerName, token}`，`Cache-Control: no-store` |
| `POST /api/auth/login` | 公开但要求 CSRF；`application/x-www-form-urlencoded`，仅 `username`、`password` | 成功 204；错误账号或密码 401 `LOGIN_FAILED` |
| `GET /api/auth/me` | 已登录 Session | `{tenantId, callerType, callerId}`，`no-store` |
| `POST /api/auth/logout` | Cookie + CSRF；由 LogoutFilter 处理 | 成功 204；清理认证、使 Session 无效、删除 JSESSIONID |
| `POST /api/chat/chat` | 已登录 Cookie + CSRF；JSON `{message}` | 当前已返回 `text/event-stream;charset=UTF-8` |
| `POST /api/chat/dify` | 已登录 Cookie + CSRF；JSON `{message}` | JSON `{answer}` |
| `GET /actuator/health` | 公开 | 健康状态，仅表示后端可达性 / 健康情况 |
| `GET /actuator/info` | 已登录 Session | 受保护的 Actuator 信息 |
| 其他路径 / 方法 | `anyRequest().denyAll()` | 未登录通常 401，已登录拒绝时 403 |

异步派发 `ASYNC` 和错误派发 `ERROR` 被允许继续完成；聊天最初的 REQUEST 仍需经过鉴权。`/login` 仅为前端页面，前端不会请求后端提供登录 HTML。

注销处理器能清理匿名 CSRF 会话，不能以一次注销 204 推断此前一定登录。真正成功登录必须由 `/me` 验证。

## 401 / 403

安全过滤器直接返回 `application/problem+json`，不依赖 ControllerAdvice，无登录重定向，包含顶层 `code`：

| HTTP | code | detail | 前端行为 |
| --- | --- | --- | --- |
| 401 | `LOGIN_FAILED` | 用户名或密码错误 | 保留登录页、显示错误，不伪造用户 |
| 401 | `UNAUTHENTICATED` | 请先登录 | 清理当前用户与 CSRF，卸载调试台、取消接收，返回登录页 |
| 403 | `CSRF_INVALID` | 安全令牌缺失或已失效 | 丢弃缓存的 CSRF；已登录界面复查 `/me`，区分失效会话与单纯令牌轮换；原聊天 POST 不自动重放 |
| 403 | `FORBIDDEN` | 当前请求不允许访问 | 显示权限错误，保留已登录状态，不跳过后端限制 |

业务 HTTP 400 / 502 仍按 ProblemDetail 的 detail 优先展示。SSE 在 HTTP 200 后的 `error` 继续按业务失败处理，与 HTTP 鉴权错误区分。

## 当前用户与权限

`/me` 返回 CallerContext，**不含 username、角色或权限集合**。前端显示真实 `callerId`、`tenantId`、`callerType`。

`AuthenticatedUser.getAuthorities()` 当前返回空集合，安全配置没有角色或业务权限规则，也没有独立角色 / 权限查询接口。两个聊天模式均只要求已登录，前端没有捏造管理员角色或按空权限列表错误隐藏全部功能。普通 403 通过拒绝访问未登记路径验证；细粒度角色权限目前无法验证，因为后端尚未实现。

`dev` Profile 中有 alice / bob，密码分别来自 `APP_DEV_ALICE_PASSWORD`、`APP_DEV_BOB_PASSWORD`。源码测试中出现的密码仅属于测试环境，不能当作用户运行环境的密码。前端不预填或硬编码密码。

## 前端原状与实施

检查结果：原工程没有登录页、用户状态、路由守卫、权限控制或统一请求拦截器；只有 `src/api/chat.ts` 直接 fetch 和内存聊天记录。没有旧 JWT 或登录逻辑需要兼容。

本次实施：

1. `src/api/http.ts` 统一 Cookie、CSRF、ProblemDetail 和安全事件；令牌仅在内存，敏感信息不写入调试面板。
2. `src/api/auth.ts` 严格实现表单登录 / 204 / CSRF 轮换 / `/me` / POST 注销。
3. `src/composables/useAuth.ts` 管理经后端验证的身份。初次打开、刷新、页面重新获得焦点时复查；对过期与拒绝分别处理，不定时保活。
4. `src/App.vue` 以身份状态作为页面和 URL 守卫。直接输入调试台地址、浏览器返回或刷新不能跳过 `/me`。仍是轻量单页，不引入不必要的 Router / Pinia。
5. `LoginView.vue` 新增登录表单；`DebugConsole.vue` 隔离登录后的调试功能，展示当前调用者和退出按钮（含移动端）。
6. 退出、失效和切换调用者时卸载调试组件，取消旧请求，清空内存记录，避免下一账号看到上一账号的记录。
7. `chat.ts` 保留完整 SSE 增量解析和取消语义，通过统一封装发送请求；调试错误显示后端 code。
8. Vite 继续只代理 `/api` 和 `/actuator`，不修改任何后端 CORS / CSRF 或权限配置。

## 验证与尚待确认的业务行为

自动测试覆盖 HTTP Cookie / CSRF、登录协议、当前用户、失败和过期、普通 403、注销失败、用户切换和异步竞争，原 SSE 测试继续保留。具体运行结果见 README。

真实服务的匿名检查结果记录在 `.qa/backend-verification.json`。`npm run verify:backend` 可重复验证；仅在专门提供 `AUTH_TEST_USERNAME`、`AUTH_TEST_PASSWORD` 时执行已登录检查，不读取浏览器会话、不猜测密码、不将凭证写入结果。

本次实际执行 `npm run typecheck`、`npm test`（76 项）和 `npm run build`，均通过。用户自行在浏览器输入真实账号后，进一步验证了成功登录、真实当前用户、已登录 Agent SSE（120 个事件、done、约 2.04 秒）、Dify JSON（约 19.02 秒）、已登录拒绝未放行路径的 403、成功注销及另一个旧页面请求时识别 Session 失效。另已在真实登录页验证已有账号的错误密码。完整浏览器记录保存于 `.qa/browser-verification.json`，截图不含密码 / Cookie / CSRF。

脚本未获得真实密码，因此脚本内的已登录分支仍如实标记 skipped；已登录功能的成功证据来自上述真实浏览器操作，不能混同两种验证方式。

以下行为不能只根据源码或模拟响应作成功断言，需要运行环境或产品约定确认：

- 实际测试账号的密码与启用 Profile，由后端运行者维护。没有注册、改密、找回密码接口，本次不新增这些功能。
- 模型 SSE 和 Dify JSON 在本次已登录调用中均成功完成；其他问题、订单工具调用及所有业务内容的正确性并未穷举。Dify 回答“现在北京时间：2026年10月31日 04:23:48（UTC+8）”，而实际请求时间约为 2026-10-30 20:23 北京时间（UTC 时钟随后核实为 12:24），存在约 +8 小时偏差。需要核对工作流的时间来源和时区转换，前端保持原样显示，未修改后端或 Dify。
- 30 分钟是源码默认空闲超时；本次通过同源另一标签页注销验证真实 Session 失效，没有实际等待 30 分钟。运行时是否覆盖该值、已打开的长 SSE 连接与容器会话清理之间的实际行为，需要部署配置和运行验证。前端不对其作立即终止承诺。
- 生产部署 HTTPS、Cookie Secure、反向代理路径与 SSE 缓冲，需要在实际部署环境确认；前端不会通过修改后端安全规则适配。
- 后端 README 中“当前没有登录系统”等旧描述尚未同步；本次以前述 Java 源码及实际返回为准，未修改后端 README。
