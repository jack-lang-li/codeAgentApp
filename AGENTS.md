# 前端开发约束

## 项目与命令
Agent 接口调试台，包名 agent-api-console。Vue 3.5.44、Vite 7.3.7、TypeScript 5.9.3、Vitest 3.2.7（锁文件版本）；Node >=22.12.0。使用 Composition API、script setup、原生 fetch、普通 CSS；无 Router、Pinia、UI 库和前端数据库。

在项目根目录执行：
```sh
npm ci
npm run dev
npm run typecheck
npm test
npm run build
```
开发端口 5173；npm run preview 为 4173，仅本地预览。npm run verify:backend 会访问真实后端；带测试账号时会调用模型并注销其测试会话。

## 强制规范
- 先读 docs/PROJECT_CONTEXT.md、docs/PENDING_PLANS.md；历史草稿不是当前接口依据。以代码、锁文件和最新明确决策为准。
- Vue 组件用 PascalCase.vue，组合函数用 useXxx.ts，API/工具用 camelCase.ts。src/api 管传输与协议，composables 管状态与取消，utils/sse.ts 只分帧，types 管契约，components 管展示；沿用 TypeScript strict，禁止用 any 或忽略检查掩盖错误。
- Cookie Session + CSRF：表单登录，204 后重取 CSRF 并查询 /api/auth/me。当前用户只有 tenantId/callerType/callerId；不得伪造登录、权限或凭证。
- 聊天向 `/api/chat/chat` 或 `/api/chat/dify` 发送 `{message, conversationId?}` 并读取响应头 `X-Conversation-Id`；历史会话通过 `GET/POST /api/chat/conversations` 与 `GET /api/chat/conversations/{conversationId}/messages` 交互。先处理非 2xx；错误按 detail、message、文本、HTTP 状态回退，401、CSRF_INVALID、FORBIDDEN、404 CONVERSATION_NOT_FOUND 与 503 分别处理。最新后端有聊天/工具权限，不能假定登录即可调用全部能力。
- SSE 使用 getReader、TextDecoder 流式解码与 flush；保留拆包、中文、换行、多行 data、心跳及 done/error 语义。未知事件只记日志，异常 EOF 必须报错。
- 保留 AbortController、请求代次、旧 finally 隔离、身份变化时卸载清理。停止仅承诺停止接收，不自动重放聊天 POST。
- 中文界面，回答安全纯文本，保留缩进。日志上限只约束调试预览，不能截断正文；禁止记录密码、密钥、Cookie、CSRF、Authorization。
- 本仓库无 SQL/ORM/迁移。后端为外部只读工程，不直连数据库、不修改账号/权限、不执行数据库迁移或清库。
- 变更按影响运行类型检查、相关测试和构建；报告实际结果。无 lint 命令和浏览器自动化套件，不得虚称通过；文档改动检查链接与事实即可。

## 红线与受保护配置
- 仅在本前端目录修改并保留已有用户内容；禁止写后端 static、改后端代码/配置、关闭鉴权/CSRF/CORS、猜测接口或真实密码。
- 仅允许使用后端已冻结的 `conversationId` 及 `/api/chat/conversations/**` 契约；禁止增加未经确认的 history/userId/权限参数，禁止客户端直连模型/Dify、持久化敏感凭证或捏造权限查询接口。
- 禁止整段读取 SSE、按网络块解析 JSON、定时器伪造流式、把接口错误当助手回答。
- src/api/{http,auth,chat}.ts、src/utils/sse.ts、src/composables/{useAuth,useChat}.ts、src/App.vue 是协议核心；仅按任务必要范围改动并回归。vite.config.ts、.env.example、package.json/lock 不做无关变更或升级。
- 代理必须保留 /api 和 /actuator 完整路径及 SSE 长连接；生产不能依赖 Vite 开发代理。未经明确需求不引入新框架、持久化或管理功能。
- 不覆盖历史迁移草稿；冲突写入 PROJECT_CONTEXT，未确认方案不得伪装成已批准任务。
