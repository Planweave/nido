# Hive AI 设置与 A2UI 实施进度

方案：[2026-12-24-hive-ai-settings-ux.md](2026-12-24-hive-ai-settings-ux.md)（v2）。上位文档：[2026-12-24-hive-models-a2ui.md](2026-12-24-hive-models-a2ui.md)。

## 0. 开工记录（2026-12-24）

- **模型记录** 开工时环境记录为 `mythos-magpie-1855947975[1m]`，当时未能确认指定模型。M3 阶段环境报告为 `mythos-magpie-9322756410[1m]`，与指定编号一致。无法据此确认之前全部工作都使用指定模型。
- **备份** `git stash create` 生成 `083b044956f7944a560898034c205d7f454ff0f1`，未入栈。`/tmp/hive-backup-20261224-052942/` 保存 38 个原未跟踪文件和两份备份记录 `STASH_CREATE_SHA`、`tracked.diff`。安装依赖前另存了包清单和锁文件。
- **依赖**（§4.4，精确版本）：`ai 7.1.20`、`@ai-sdk/openai-compatible 3.0.112`、`@ai-sdk/openai 4.0.144`、`@ai-sdk/anthropic 4.0.128`、`@ai-sdk/google 4.0.149`、`lit 3.3.3`、`@a2ui/web_core 0.19.1`、`@a2ui/lit 0.17.3`、`@a2ui/markdown-it 0.2.7`；devDependency `esbuild 0.28.2`。已确认 `streamText`、`generateText`、`Output.object`、`jsonSchema`、`APICallError`、`NoObjectGeneratedError`、`TypeValidationError` 在锁定版本中存在。
- **环境**：本机 PATH 没有 `pnpm`，用 `/tmp/hive-pnpm-shim/pnpm`（`exec corepack pnpm "$@"`）运行，锁文件版本不变（pnpm 10.34.3，lockfile 9.0）。浏览器检查用本机 Chrome（`channel:'chrome'`）和 `/private/tmp/hive-r4-audit.*/node_modules/playwright`（1.66.1）。

## M1 接模型 — 专项验收通过，桌面旧回归失败

### 改动

| 文件 | 改动 |
|---|---|
| `packages/daemon/src/discovery.ts`（新） | 本机探测：只读 `~/.config/magpie/settings.json` 的 `port`（默认 3425），`/api/hello` 返回 `name==='magpie'` 才算 Magpie；可选 Ollama（11434 `/api/tags`）、LM Studio（1234 `/v1/models`）。只访问固定 loopback 地址，`redirect:'error'`，4MB 上限。`products` 参数可只探测部分产品（测试用） |
| `packages/daemon/src/model-router.ts` | `ai_schema` v2 幂等迁移：`ai_providers.kind/presetId`、`ai_models.meta`，`chat`→`openai-chat`；`protocol` 扩展为 4 种；地址规则只对 `magpie/local` 放行 `http://127.0.0.1:<port>` / `localhost:<port>`；`credentials()` 只报状态；`list()` 返回带元数据对象（Magpie 的 `tool_call/reasoning_levels/context_window/pricing/owned_by`）；Magpie 固定用 `magpie-hive` 作 key，不进钥匙串；旧客户端不带 `kind` 时按 `custom` 接受 |
| `packages/daemon/src/http.ts` | `/api/discoverProviders`（不接受前端 URL，走 `service.discover()`）；`/api/getAISettings` 增加每个供应商的 `credential` 和 `presets` 版本号、`activeCalls`；`/api/listProviderModels` 返回对象数组，`probeProvider` 保留 |
| `packages/daemon/src/service.ts` | 新增选项 `discover`、`credentialStatus`、`send`（测试注入桩，不碰真实端口和网络） |
| `packages/daemon/src/main.ts`、`packages/mac/main.swift` | Mac 桥新增 `HIVE_CREDENTIAL_STATUS`：`SecItemCopyMatching` 且 `kSecReturnData=false`，只回 `saved/missing`，不取密钥值；隔离模式（`HIVE_HOME`）不走桥 |
| `packages/daemon/web/client.js`、`packages/daemon/sources.mjs` | 客户端增加 `discoverProviders` 等接口；`providers.json` 加入静态文件白名单和打包清单 |
| `packages/desktop/providers.json`（新）、`scripts/update-presets.mjs`（新） | models.dev 精简快照，10 个常见服务商（OpenAI、Anthropic、Google、深度求索、月之暗面、智谱、阿里云百炼、火山方舟、硅基流动、OpenRouter），带中文别名；只在开发者显式运行脚本时更新，运行时不联网 |
| `packages/desktop/ai-settings.js` | 重写设置页：首次进入"在本机检测到 → 选择服务商（搜索+预设网格+自定义）→ 订阅说明"；已配置时 Cherry Studio 式两栏（左：供应商、状态点、启用开关、+ 添加；右：头部/密钥状态/⋯菜单、模型表、刷新列表、手动添加 ID）；模型分配（默认始终可见，按用途折叠、"已单独指定 N 项"、恢复跟随默认，代码编辑只列可改代码的模型）；删除/停用被用途使用的项先选改用哪个再原子保存；运行中任务提示；§3.3 错误表全部映射成人话+修复按钮；STALE_SETTINGS 自动重读并在新版本上重做（最多 2 次）；§3.4 推荐并写明理由。每一步即时保存，不再有「待保存」「保存模型设置」 |
| `packages/desktop/desktop.css` | 设置页两栏样式，用现有 CSS 变量，浅/深色共用；窄窗口单列 |
| `packages/daemon/test/ai-settings-browser.mjs`（新） | M1 验收（见下） |
| `packages/daemon/test/router-v2.check.mjs`（新） | v2 迁移幂等、loopback 规则、Magpie 元数据解析、凭据状态只报状态 |
| `packages/daemon/test/models-browser.mjs` | 原脚本用旧控件（`[data-label]`、`[data-op=save]`、「已保存」），改成新流程：自定义服务 → 手动添加模型 ID → 勾「可改代码」。其余断言未动 |
| `package.json`、`pnpm-lock.yaml` | 增加并锁定上述依赖。`mac:build` 在开工前已存在。 |

### 检查结果

- `pnpm -s typecheck`：通过。
- `pnpm -s test`：22 个文件，579 通过 / 16 跳过。
- `pnpm connect:test` 当时通过 120/120。新增的 `router-v2.check.mjs` 随后单独运行，通过 3/3。
- `ai-settings-browser.mjs` 通过。假 Magpie 先确认身份再获取模型，一键登记两个支持工具的模型，推荐默认模型。覆盖 STALE 重试、搜索预设、原生凭据桩、选模型、保留原默认和停止假服务后的重试提示。生成调用数为 0。
- `node packages/daemon/test/models-browser.mjs`：PASS。
- 独立桌面脚本在 5185 上有五项超时，分别等待 `#input` 或 `.review`。备份基线的 `check`、`limited-check`、`review-check` 也超时，`recovery-check` 和 `round3-check` 在临时基线因缺兄弟目录样本和编译器提前失败。单独运行 `policy-check` 只加载模块，未执行样本断言。

### 偏离方案的地方

- §3.1 说"每次打开设置时自动探测，大约 300ms"：探测超时设为 hello 800ms、models 1600ms，三个探测并行，正常本机返回远低于 300ms；超时只是上限。
- 网页版（无 Mac 桥）不能保存密钥，预设流程在网页版直接显示「连接并获取模型」，用于离线演示；Mac 版才有「在钥匙串中填写」。
- Ollama / LM Studio 也作为 `kind:'local'` 一键接入（方案写的是"可选"），走同一个 `useLocal` 流程，key 固定 `local`。

## M2 AI SDK — 协议专项验收通过，桌面旧回归失败

### 改动

| 文件 | 改动 |
|---|---|
| `packages/daemon/vendor/ai.ts`（新） | daemon 进入 AI SDK 的唯一入口，只 re-export `streamText`、`Output`、`jsonSchema`、`APICallError` 和 4 个 `create*` |
| `packages/daemon/vendor/gateway-stub.ts`（新） | 打包时替换 `@ai-sdk/gateway`。`ai` 在模块顶层引入 Vercel AI Gateway，只有把模型写成字符串 ID 时才用到；Hive 总是传供应商模型对象。替换后 bundle 里没有 Vercel OIDC、`child_process`、`cross-spawn`、`execa` |
| `packages/daemon/src/providers.ts`（新） | `languageModel(provider, entry, apiKey, fetchImpl, headers)`：`openai-chat`→`createOpenAICompatible`（`includeUsage`、`supportsStructuredOutputs`），`openai-responses`→`createOpenAI().responses`，`anthropic`→`createAnthropic`，`google`→`createGoogleGenerativeAI` |
| `packages/daemon/src/model-router.ts` | `Router.model` 改为 `streamText` + `Output.object({schema: jsonSchema(schema)})`、`abortSignal`、`maxRetries:0`；首个 chunk 触发「已连接，正在接收回复」；用量映射成 `{input_tokens, output_tokens, cached_input_tokens}`，没有就记 `null`；模型 `meta.maxOutput` 已知时传 `maxOutputTokens`。保留 `grants`/`revision` 核对、`ai_calls`、`scoped`/`stopCall`、`cancel()`、180s/15s 超时。注入给 SDK 的 `guard()` fetch 统一做 `redirect:'error'`、4MB 流式上限、取消和"修订号变了就中断"；服务忽略 `stream:true` 直接回一个 JSON 时，在 guard 里按等价 SSE 重放。`failure()` 把 SDK 错误映射成 Hive 的错误码（见下）。`list()` 仍是普通的 `GET <base>/models` |
| `packages/daemon/build.mjs` | tsc 之后用 esbuild 把 `vendor/ai.ts` 打成单文件 ESM（`node22`，`legalComments:'eof'`，带 `createRequire` banner），插件把 `@ai-sdk/gateway` 解析到 stub |
| `packages/daemon/sources.mjs` | 暂存时复制 `packages/daemon/vendor` |
| `packages/desktop/ai-settings.js` | `explain()` 增加 `STREAM_INTERRUPTED`（"回复中途断开了"+重试）和 `CALL_INTERRUPTED` |
| `packages/daemon/test/router-sdk.check.mjs`（新） | M2 验收（见下） |
| `THIRD_PARTY_NOTICES.md`（新） | 打进 daemon bundle 的 10 个包（由 esbuild metafile 得出）及许可；A2UI 前端依赖先列出声明版本，M3 打包后补全 |

### 错误映射（`failure()`）

| 情况 | 错误码 |
|---|---|
| `APICallError` 401/403 | `CREDENTIAL_REQUIRED` |
| `APICallError` 429 | `RATE_LIMITED` |
| `APICallError` 其他状态 | `PROVIDER_ERROR` |
| 网络错误（`TypeError`、fetch 失败） | `PROVIDER_UNAVAILABLE` |
| 流在 JSON 中途断开（`InvalidResponseDataError: stream ended…`） | `STREAM_INTERRUPTED` |
| `NoObjectGeneratedError`、`TypeValidationError`、`JSONParseError`、`NoOutputGeneratedError` | `INVALID_RESPONSE` |
| 中止（`stopCall`、设置修订、外部 signal、超时） | `CALL_INTERRUPTED` |
| guard 抛出的 Hive 码（`RESPONSE_TOO_LARGE` 等） | 原样透传 |

### 检查结果

- `pnpm -s typecheck`：通过。
- `pnpm -s test`：22 个文件，579 通过 / 16 跳过。
- `pnpm connect:test`：138/138 通过（含原有 `router.check.mjs` 3 项全部通过、`router-v2.check.mjs` 3 项、新 `router-sdk.check.mjs` 15 项）。
- `router-sdk.check.mjs`（全部用进程内假服务，没有任何外部请求，没有调用付费模型）：
  - 4 种协议各一项：请求落点分别是 `/v1/chat/completions`、`/v1/responses`、`/v1/messages`、`/v1/models/remote:streamGenerateContent?alt=sse`；`POST`、`redirect:'error'`；鉴权头分别是 `authorization`、`authorization`、`x-api-key`、`x-goog-api-key`；请求体带结构化输出（`response_format`/`text.format` 为 `json_schema`，Anthropic `output_config.format`，Google `responseMimeType`）；返回 `{ok:true}`，用量（含缓存命中）正确，触发「已连接」提示，`ai_calls` 记为 `done`，结果里不含密钥。
  - Magpie：固定 `Bearer magpie-hive`，带 `X-Magpie-Session: <planId>`，请求发到 `http://127.0.0.1:3425/v1/chat/completions`。
  - 401/429/500/网络错误/流中途断开/非 JSON/超过 4MB：分别映射成上表的错误码，各只发一次请求（不重试），`ai_calls` 记 `failed` 和错误码。
  - 中止：流式回复途中 `stopCall` → `CALL_INTERRUPTED`，`callsFor` 清空；调用途中改设置 → `CALL_INTERRUPTED`，迟到的回复不落地。
  - bundle 自包含（没有残留的裸包 import），不含 `child_process`、`@vercel/oidc`、`VERCEL_OIDC`、`cross-spawn`。
- `node packages/daemon/test/ai-settings-browser.mjs`、`models-browser.mjs`（`PLAYWRIGHT_MODULE` 指向本机 playwright 1.66.1）：均 PASS。
- 桌面脚本仍有五项在 `#input` 或 `.review` 超时。`policy-check` 单独加载退出 0，未执行策略断言。

### 偏离方案的地方

- §4.4 写的产物名是 `vendor/ai.mjs`；实际是 `vendor/ai.js`。tsc 用 `rewriteRelativeImportExtensions` 把 `./vendor/ai.ts` 改写成 `./vendor/ai.js`，包内 `"type":"module"` 已让 `.js` 按 ESM 加载，改名会多一层映射，没有好处。
- 额外用 stub 替换了 `@ai-sdk/gateway`（方案没写）。理由见上；bundle 从 3.09MB 降到 2.72MB，并去掉了进程启动和 Vercel 凭据相关代码。
- 新增错误码 `STREAM_INTERRUPTED`（方案只写了"断流的映射"），与 `INVALID_RESPONSE` 区分：前者是连接问题，提示重试；后者是协议/地址不对，提示改地址或协议。设置页同步加了文案。
- 方案提到 `TypeValidationError` → `INVALID_RESPONSE`。`jsonSchema()` 不带校验器，所以 SDK 只保证返回合法 JSON，不按 schema 校验字段；这与改造前（直接 `JSON.parse`）一致，字段校验仍由调用方（规划器、`surface-builder` 等）负责。映射已写好，若以后给 `jsonSchema` 加校验器即可生效。
- 只在 `meta.maxOutput` 已知时传 `maxOutputTokens`。AI SDK 对它不认识的 Anthropic 模型 ID 默认 `max_tokens` 4096，可能截断长计划；没有元数据时不猜上限，以免超过模型真实上限被拒。手填的 Anthropic 模型如遇截断，需要在模型元数据里补 `maxOutput`（M4 或后续可在设置页暴露）。
- `list()` 对 Anthropic/Google 仍用同一个 `GET <base>/models` 请求和各自的鉴权头；`parseModels` 已能读 Google 的 `models[]`。没有用 SDK（SDK 本身不提供模型列表）。

## M3 A2UI 渲染底座 — 实现已接入，验收阻塞，停止在本阶段

### 实现与偏离

- 宿主和桌面统一为 `hive:task-v1`。`Catalog.fromJson` 加载本地目录，`MessageProcessor` 以严格模式处理 v1 消息，八种 Hive 组件使用 `A2uiLitElement`，基础组件由 `<a2ui-surface>` 渲染。Markdown 复用 `renderMarkdown`，主题变量跟随 Hive 外观。
- 继续校验外层身份、版本、GAP、帧长度、节点数、树深度及静态属性和 `select` 白名单。增量先在独立处理器上恢复前一版并应用消息，防止异常数据部分生效。官方包允许重复删除，新增回归后限制删除必须位于帧末尾。签收、授权和停止仍由原生控件处理。代码差异保留原生折叠预览，避免 Lit 异步挂载造成重复展示。
- 两条构建路径共用 `sources.mjs`。浏览器采用离线 ESM 文件 `web/vendor/a2ui.js`，Node 检查采用不同的 Lit SSR 导出 `a2ui-node.js`，避免 Node 缺少 `HTMLElement`。仅浏览器包进入 HTTP 白名单。构建按 esbuild 元数据复制了 24 份授权文件。未执行受保护的独立发布流程。未打包的静态桌面样例在无依赖时保留原生界面。
- `fixture.mjs` 和 `models-browser.mjs` 注入空探测，`ai-settings-browser.mjs` 使用假网关。早期 `models-browser` 缺探测桩，打开设置时曾触发本机探测，未调用付费模型。旧 `browser.mjs` 只增加可配置的 Playwright 路径和证据目录，保留原有断言，避免覆盖既有证据。

### 2026-12-24 验收

| 项目 | 结果 |
|---|---|
| `pnpm -s typecheck`、`git diff --check`（相对开工快照） | 通过 |
| `pnpm -s test` | 22 个文件，579 通过，16 跳过 |
| `pnpm connect:test` | 141/141，通过，其中 A2UI 运行时及 surface 系列 13/13 |
| `surface-schema.mjs` | 本机已有 Ajv 8.20.0 验证官方 v1 消息、动作、目录、扩展属性通过 |
| Chrome `ai-settings-browser.mjs`、`models-browser.mjs`、`project-browser.mjs` | 全部通过。覆盖模拟接入、取消授权、窄屏键盘多选、文本转义、项目草稿、运行、复核、签收、第二轮及只读历史。验证前景色并查看了[浅色截图](2026-12-24-hive-ai-settings-screens/draft-light.png)和[深色截图](2026-12-24-hive-ai-settings-screens/draft-dark.png)。 |
| `pnpm connect:browser` | 退出 1。P04 已读取计划，在 `packages/daemon/test/browser.mjs:45` 等待 `#back` 6000 ms 超时，后续流程未执行。 |
| `packages/desktop/*check.cjs` | `check.cjs:150` 等待 `#input` 超时。`limited-check.cjs:174`、`recovery-check.cjs:138`、`review-check.cjs:164`、`round3-check.cjs:139` 等待 `.review` 超时。`policy-check.cjs` 是导出函数，单独退出 0 不代表断言通过。 |
| WebKit 附加验证 | 本机缺少 Playwright `webkit-2413` 可执行文件，未能启动。 |

### 阻塞与后续验证

当前桌面从首页进入计划详情后才有 `.review`，创建与修订分别使用 `#createInput` 和 `#refineInput`。旧检查还要求首页 `.badge` 的两个图标、`+2`、悬停 `#tip` 的分组内容、`#board.inert` 及旧 `aside` 的交互。开工快照中的桌面已经没有这些完整视图。单改选择器无法保留原断言，恢复旧产品交互或改写旧验收范围会超出本次渲染迁移。保留旧检查失败结果，不删除或跳过断言。按 §6、§9 停在 M3，未开始 M4，未运行最终 Mac 构建。

M1 一键接入实际先保存供应商再登记模型，涉及两个设置版本，第二步失败可能留下空供应商。发现阶段会核对 Magpie 身份，但手动修改本机供应商地址后缺少等效复核。M2 的 `jsonSchema` 不自动校验业务字段，非成功响应未走流大小限制，完整 JSON 后断流的识别仍有限制。正式接入前需核对这些边界。直接请求真实 Magpie 模型列表曾被自动审批拒绝，原因是请求含未经确认授权的认证头。未重试该请求。真实 Magpie、Mac 钥匙串和 WKWebView 仍需人工验证，全部里程碑完成后再执行 `pnpm mac:build`。

### 本轮文件清单（相对开工快照和未跟踪备份）

**既有跟踪文件（12）**

- `package.json`
- `packages/daemon/build-isolated.mjs`
- `packages/daemon/build.mjs`
- `packages/daemon/sources.mjs`
- `packages/daemon/src/http.ts`
- `packages/daemon/src/main.ts`
- `packages/daemon/src/service.ts`
- `packages/daemon/test/browser.mjs`
- `packages/daemon/test/fixture.mjs`
- `packages/daemon/web/client.js`
- `packages/desktop/desktop.css`
- `pnpm-lock.yaml`

**开工时已存在的未跟踪文件（11）**

- `packages/daemon/src/model-router.ts`
- `packages/daemon/src/surface-builder.ts`
- `packages/daemon/src/task-surface.ts`
- `packages/daemon/test/models-browser.mjs`
- `packages/daemon/test/project-browser.mjs`
- `packages/desktop/a2ui.js`
- `packages/desktop/ai-settings.js`
- `packages/desktop/code-panel.js`
- `packages/desktop/hive-catalog.json`
- `packages/desktop/task-components.js`
- `packages/mac/main.swift`

**本轮新增（15）**

- `THIRD_PARTY_NOTICES.md`
- `docs/artideck/specs/2026-12-24-hive-ai-settings-progress.md`
- `docs/artideck/specs/2026-12-24-hive-ai-settings-screens/draft-dark.png`
- `docs/artideck/specs/2026-12-24-hive-ai-settings-screens/draft-light.png`
- `packages/daemon/src/discovery.ts`
- `packages/daemon/src/providers.ts`
- `packages/daemon/test/a2ui-runtime.check.mjs`
- `packages/daemon/test/ai-settings-browser.mjs`
- `packages/daemon/test/router-sdk.check.mjs`
- `packages/daemon/test/router-v2.check.mjs`
- `packages/daemon/vendor/ai.ts`
- `packages/daemon/vendor/gateway-stub.ts`
- `packages/desktop/providers.json`
- `packages/desktop/vendor/a2ui.js`
- `scripts/update-presets.mjs`


## M3 续作 — 2026-12-24 重新验收通过

更正上一节的判断。策略徽标和分组提示一直由 `packages/desktop/timeline/timeline.js` 渲染。旧脚本假定直接进入详情，且硬编码了旧面板和顶栏。按当前的首页、计划详情、右侧抽屉和独立预览导航，仍能验证原来的交互。新增 `packages/desktop/check-navigation.cjs`，更新六个 `packages/desktop/*check.cjs` 和 `packages/daemon/test/browser.mjs`。草稿桩显式提供可确认的校验结果，HTTP 桩区分素材和成品，恢复桩从 Progress 真实派发、核回与检查事件提取顺序和原因。增加缺失与倒序事件链的反例。读回锁用当前 pendingRead 及写按钮状态核验，单目标退回由系统唯一选定并断言实际提交目标。没有改动业务权限。

本次 `pnpm -s typecheck` 通过，`pnpm -s test` 579 通过、16 跳过，`pnpm connect:test` 141/141。`pnpm connect:browser` 通过 P04 和 HTTP 草稿、材料、决定、预览、冲突和签收链路。六个桌面脚本全部退出 0，其中 `check.cjs` 实际调用 `policy-check.cjs` 验证原始三组与回放四组策略。官方 Schema、项目、模型和模拟 AI 设置三套 Chrome 流程均通过。明暗主题截图沿用 M3 记录。旧样本检查仍依赖本机已有冻结样本。可以开始 M4。

## M4 第一阶段卡片 — 2026-12-24 自动化验收通过

验收使用 `feat/agent-harness` 的本地工作区，HEAD 为 `69f1fc3`。本阶段环境标识为 `mythos-magpie-9322756410[1m]`。M3 续作已解决此前的桌面回归阻塞。以下为最终结果，前文保留各阶段当时的检查记录。

### 卡片与权限

- 规划器可返回 1 至 4 个业务问题，每题含 2 至 3 个选项、单选或多选、推荐序号。宿主校验后投影为澄清卡。支持其他答案、跳过、只读摘要。旧版单题没有推荐序号时，界面默认标记第一项。
- 方案显示目标、材料、编号、依赖和模型。增删或调整步骤以及澄清答案都先写入原生修改意见。用户点击「修改方案」并确认本次发送后，由规划器重新核对依赖和权限。这样保留原草稿，避免在客户端直接改动已核对的计划。清空修改意见后，待处理标记和回答摘要同步撤销。
- 原生内联授权卡按阶段列出供应商、模型、域名和发送范围，说明费用未知。默认聚焦取消，Esc 可退出，授权期间其余应用控件不可操作。没有持久授权。聊天与代码调用也走此卡。执行、停止、预览、签收和退回由宿主管理。
- 执行期间在当前步骤展示最近说明和计时。已结束调用折叠到工作记录，分列输入、缓存命中和输出 Token。复核先显示成果数与待处理数，意见可带入原生退回输入框，仍需用户提交。回执按版本和摘要绑定预览，列出待处理项。

### 本次复现与修正

双模型浏览器检查首次在清空意见后仍看到旧摘要，项目检查首次找不到步骤内的进度。补齐原生输入同步和按节点绑定后两项都通过。M1、M2 的补充检查复现了两次设置写入、外部 HTTPS 被误标成本机、服务身份变化后未拦截、完整 JSON 后无正常结束标记仍成功。现将本机供应商、模型、默认路由一次提交，登记前重新探测，模型列表与生成前重新核实 Magpie 身份。本机类型仅接受带端口的 HTTP 回环地址。发现响应按字节限流，SDK 非成功响应也经过 4 MiB 限制。初次全量宿主检查 148/149，原有兼容服务返回 `[DONE]` 却未提供 `finish_reason`。保留原用例，按流末尾的明确结束事件区分正常完成和意外断流，复跑 149/149。单元测试命令的首次日志汇总用到了 zsh 只读变量，改用其他变量重跑并确认退出状态。

### 最终检查

| 检查 | 结果 |
|---|---|
| `pnpm -s typecheck`、`git diff --check`（相对开工快照） | 通过 |
| `pnpm -s test` | 22 个文件，579 通过，16 跳过 |
| `pnpm connect:test` | 149/149，含 6 项任务卡片检查，覆盖 4 种模型协议 |
| `pnpm connect:browser` | P04 策略分组和 HTTP 草稿、材料、决定、预览、证据冲突、签收 `[2,1]`、刷新均通过 |
| `packages/desktop/*check.cjs` | `check`、`limited-check`、`policy-check`、`recovery-check`、`review-check`、`round3-check` 均退出 0。主检查调用策略模块执行实际断言。恢复用例依赖本机既有冻结样本 |
| `surface-schema.mjs` | Ajv 8.20.0 通过官方 v1 消息、动作、目录和全部八种自定义组件属性检查 |
| `ai-settings-browser.mjs`、`models-browser.mjs` | 假 Magpie 一键接入只增加一个设置版本，假预设接入、STALE 重试、取消授权、键盘与安全文本通过 |
| `task-cards-browser.mjs` | 真实 Chrome、宿主、SQLite 和 SDK 配合进程内模拟服务。相同输入在 `model-a` 和 `model-b` 下的组件 ID、元素顺序和类型一致。覆盖双题、推荐、其他、跳过、Tab、方向键、Enter、Esc、390 px、调整宽度后输入焦点、增删、重复点击、清空、修订和执行前取消 |
| `project-browser.mjs` | 真实 Chrome 配合模拟规划和执行。文件夹、草稿编辑、明暗主题、步骤内计时、意见带入、原生预览和签收、第二轮与历史只读通过 |
| `pnpm mac:build` | 全部自动化检查通过后运行一次。原脚本会删除 `dist/mac`，该目录已有应用，故复制同一工作区的构建输入到独立目录并复用已安装依赖。在 `dist/mac-m4/Hive.app` 留下新副本。最初比对发现 3 个 esbuild 包的依赖路径前缀不同，验证规范化后完全相同，再采用工作区已验收的三个包以移除机器路径，重新本地签名。`codesign --verify --deep --strict`、`plutil -lint` 和资源逐文件比对通过，包内另有 ESM 标记。未覆盖旧包或安装应用 |

### 截图和手动验证

| 模拟流程 | Chrome 截图 |
|---|---|
| 390 px 澄清 | [浅色](2026-12-24-hive-ai-settings-screens/m4-questions-light.png) · [深色](2026-12-24-hive-ai-settings-screens/m4-questions-dark.png) |
| 390 px 内联授权 | [浅色](2026-12-24-hive-ai-settings-screens/m4-permission-light.png) · [深色](2026-12-24-hive-ai-settings-screens/m4-permission-dark.png) |
| 方案草稿 | [浅色](2026-12-24-hive-ai-settings-screens/m4-draft-light.png) · [深色](2026-12-24-hive-ai-settings-screens/m4-draft-dark.png) |
| 运行与验收 | [执行进度](2026-12-24-hive-ai-settings-screens/m4-writing.png) · [复核](2026-12-24-hive-ai-settings-screens/m4-review.png) · [已签收](2026-12-24-hive-ai-settings-screens/m4-signed.png) |

- 真实 Magpie 模型列表请求曾被自动审批拒绝，原因是请求携带未确认授权的认证头。未重试该请求。需人工在设置中确认实际发现、模型列表与推荐结果，无需发送生成任务。没有调用付费模型，也未写入 Magpie 或 CC Switch 配置。
- 打包和本地签名已验证。未启动新应用或操作真实钥匙串。Playwright WebKit 缺少本机运行文件，需在 Mac 上人工确认 WKWebView 输入、焦点、授权取消和钥匙串状态。
- 仍由业务调用方负责 JSON 字段校验。未知 Anthropic 模型缺少输出上限时 SDK 会采用 4096。STALE 自动重放已覆盖并发修改不同用途，同一字段的并发修改尚无逐字段冲突合并。未提交或推送。

### 最终文件清单（73 个）

相对开工快照和原未跟踪文件备份逐项比较。下列清单取代前文阶段性统计，不计忽略的构建产物和已移除的预览配置。

**修改既有跟踪文件（21）**

- [package.json](../../../package.json)
- [packages/adapters/planner/planner.ts](../../../packages/adapters/planner/planner.ts)
- [packages/adapters/planner/types.ts](../../../packages/adapters/planner/types.ts)
- [packages/daemon/build-isolated.mjs](../../../packages/daemon/build-isolated.mjs)
- [packages/daemon/build.mjs](../../../packages/daemon/build.mjs)
- [packages/daemon/sources.mjs](../../../packages/daemon/sources.mjs)
- [packages/daemon/src/http.ts](../../../packages/daemon/src/http.ts)
- [packages/daemon/src/main.ts](../../../packages/daemon/src/main.ts)
- [packages/daemon/src/service.ts](../../../packages/daemon/src/service.ts)
- [packages/daemon/test/browser.mjs](../../../packages/daemon/test/browser.mjs)
- [packages/daemon/test/fixture.mjs](../../../packages/daemon/test/fixture.mjs)
- [packages/daemon/web/client.js](../../../packages/daemon/web/client.js)
- [packages/desktop/check.cjs](../../../packages/desktop/check.cjs)
- [packages/desktop/desktop.css](../../../packages/desktop/desktop.css)
- [packages/desktop/desktop.js](../../../packages/desktop/desktop.js)
- [packages/desktop/limited-check.cjs](../../../packages/desktop/limited-check.cjs)
- [packages/desktop/policy-check.cjs](../../../packages/desktop/policy-check.cjs)
- [packages/desktop/recovery-check.cjs](../../../packages/desktop/recovery-check.cjs)
- [packages/desktop/review-check.cjs](../../../packages/desktop/review-check.cjs)
- [packages/desktop/round3-check.cjs](../../../packages/desktop/round3-check.cjs)
- [pnpm-lock.yaml](../../../pnpm-lock.yaml)

**修改原未跟踪文件（12）**

- [packages/daemon/src/activity.ts](../../../packages/daemon/src/activity.ts)
- [packages/daemon/src/model-router.ts](../../../packages/daemon/src/model-router.ts)
- [packages/daemon/src/surface-builder.ts](../../../packages/daemon/src/surface-builder.ts)
- [packages/daemon/src/task-surface.ts](../../../packages/daemon/src/task-surface.ts)
- [packages/daemon/test/models-browser.mjs](../../../packages/daemon/test/models-browser.mjs)
- [packages/daemon/test/project-browser.mjs](../../../packages/daemon/test/project-browser.mjs)
- [packages/desktop/a2ui.js](../../../packages/desktop/a2ui.js)
- [packages/desktop/ai-settings.js](../../../packages/desktop/ai-settings.js)
- [packages/desktop/code-panel.js](../../../packages/desktop/code-panel.js)
- [packages/desktop/hive-catalog.json](../../../packages/desktop/hive-catalog.json)
- [packages/desktop/task-components.js](../../../packages/desktop/task-components.js)
- [packages/mac/main.swift](../../../packages/mac/main.swift)

**新增文件（40）**

- [THIRD_PARTY_NOTICES.md](../../../THIRD_PARTY_NOTICES.md)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-progress.md](2026-12-24-hive-ai-settings-progress.md)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/draft-dark.png](2026-12-24-hive-ai-settings-screens/draft-dark.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/draft-light.png](2026-12-24-hive-ai-settings-screens/draft-light.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/m4-draft-dark.png](2026-12-24-hive-ai-settings-screens/m4-draft-dark.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/m4-draft-light.png](2026-12-24-hive-ai-settings-screens/m4-draft-light.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/m4-permission-dark.png](2026-12-24-hive-ai-settings-screens/m4-permission-dark.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/m4-permission-light.png](2026-12-24-hive-ai-settings-screens/m4-permission-light.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/m4-questions-dark.png](2026-12-24-hive-ai-settings-screens/m4-questions-dark.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/m4-questions-light.png](2026-12-24-hive-ai-settings-screens/m4-questions-light.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/m4-review.png](2026-12-24-hive-ai-settings-screens/m4-review.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/m4-signed.png](2026-12-24-hive-ai-settings-screens/m4-signed.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/m4-writing.png](2026-12-24-hive-ai-settings-screens/m4-writing.png)
- [packages/daemon/src/discovery.ts](../../../packages/daemon/src/discovery.ts)
- [packages/daemon/src/providers.ts](../../../packages/daemon/src/providers.ts)
- [packages/daemon/test/a2ui-runtime.check.mjs](../../../packages/daemon/test/a2ui-runtime.check.mjs)
- [packages/daemon/test/ai-settings-browser.mjs](../../../packages/daemon/test/ai-settings-browser.mjs)
- [packages/daemon/test/router-sdk.check.mjs](../../../packages/daemon/test/router-sdk.check.mjs)
- [packages/daemon/test/router-v2.check.mjs](../../../packages/daemon/test/router-v2.check.mjs)
- [packages/daemon/test/task-cards-browser.mjs](../../../packages/daemon/test/task-cards-browser.mjs)
- [packages/daemon/test/task-cards.check.mjs](../../../packages/daemon/test/task-cards.check.mjs)
- [packages/daemon/vendor/ai.ts](../../../packages/daemon/vendor/ai.ts)
- [packages/daemon/vendor/gateway-stub.ts](../../../packages/daemon/vendor/gateway-stub.ts)
- [packages/desktop/check-navigation.cjs](../../../packages/desktop/check-navigation.cjs)
- [packages/desktop/providers.json](../../../packages/desktop/providers.json)
- [packages/desktop/vendor/a2ui.js](../../../packages/desktop/vendor/a2ui.js)
- [scripts/update-presets.mjs](../../../scripts/update-presets.mjs)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/narrow-draft-dark.png](2026-12-24-hive-ai-settings-screens/narrow-draft-dark.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/narrow-draft-light.png](2026-12-24-hive-ai-settings-screens/narrow-draft-light.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/narrow-permission-dark.png](2026-12-24-hive-ai-settings-screens/narrow-permission-dark.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/narrow-permission-light.png](2026-12-24-hive-ai-settings-screens/narrow-permission-light.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/narrow-questions-dark.png](2026-12-24-hive-ai-settings-screens/narrow-questions-dark.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/narrow-questions-light.png](2026-12-24-hive-ai-settings-screens/narrow-questions-light.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/narrow-receipt-dark.png](2026-12-24-hive-ai-settings-screens/narrow-receipt-dark.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/narrow-receipt-light.png](2026-12-24-hive-ai-settings-screens/narrow-receipt-light.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/narrow-review-dark.png](2026-12-24-hive-ai-settings-screens/narrow-review-dark.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/narrow-review-light.png](2026-12-24-hive-ai-settings-screens/narrow-review-light.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/narrow-running-dark.png](2026-12-24-hive-ai-settings-screens/narrow-running-dark.png)
- [docs/artideck/specs/2026-12-24-hive-ai-settings-screens/narrow-running-light.png](2026-12-24-hive-ai-settings-screens/narrow-running-light.png)
- [packages/daemon/test/card-browser-helpers.mjs](../../../packages/daemon/test/card-browser-helpers.mjs)

## 2026-12-24 补验 — M3、M4 自动化通过

### 旧脚本原始失败单列，开工前已失败，不计入 M3/M4

开工快照 `083b044956f7944a560898034c205d7f454ff0f1` 保留了原始脚本。五项桌面超时和 HTTP P04 的旧导航与当时的界面不匹配。临时基线直接复现了其中三项选择器超时，另两项先受冻结样本和编译器路径影响。上轮已经迁移脚本到现行控件，本轮没有再修改、删除或跳过这些脚本。下面区分旧 DOM 与仍存在的功能。没有恢复旧视图。

| 原始脚本与断言 | 当前入口和检查结果 |
|---|---|
| `check.cjs` 的 `#input`、`#back`、变更意见、写入锁 | 单输入框已拆为 `#createInput` 和 `#refineInput`。通过 `.brand-btn` 回首页，列表节点和 `#drawer` 核对成果与变更。原 `#board.inert` 不存在，改查 `pendingRead` 及重新规划禁用状态。修订失败保留、重试、拒绝和接受均通过。 |
| `limited-check.cjs` 的 `.review`、`aside input` 和停止凭据 | 首页不再直接打开复核。计划详情的恢复卡打开 `#drawer`，核对合法运行、无效证明、清空旧勾选及唯一一次提交。 |
| `recovery-check.cjs` 的 `.review`、旧 `aside`、`#input`、`#back` | 详情中的恢复抽屉、重新规划、`#createInput` 和首页品牌按钮接替。核对中断顺序、只读、旧数据、取消、重复提交与保留历史。 |
| `review-check.cjs` 的 `.review` 焦点、`aside`、`#board.inert` 和预览签收 | 先打开详情，待办进入 `#drawer`，预览进入 `#previewDlg`，退回意见在 `#rejectNoteInput`。核对读回锁、焦点、键盘、预览摘要、版本、签收与退回。 |
| `round3-check.cjs` 的 `.review`、`#board.inert` 和材料提交 | 进入详情的签收卡与材料卡，检查 `pendingRead` 和真实写命令顺序。签收一次后单独提交材料。 |
| `policy-check.cjs` 的 `.badge`、`+2`、`#tip` 和 `#back` | 独立运行只加载导出函数。由 `check.cjs` 实际执行。`timeline/timeline.js` 仍渲染策略图标及 `+2`。旧全局 `#tip` 已由 `.strategy .tip` 取代。原始三组与回放四组、两图标和五个目标通过。 |
| `connect:browser` 的 P04 和 HTTP 流程 | 用 `nav.openPlan` 进入详情，`.brand-btn` 返回，限定 `main .badge` 的首个徽标并读 `.strategy .tip`，核对两图标、`+2`、四组和五个目标的实际顺序。材料、决定、部分预览、错误内容、旧版冲突、按版本签收和刷新全部通过。 |

### 六张卡片的 Chrome 验收

下列截图来自 390 CSS 像素宽窗口。每张卡均检查了明暗两种主题、横向边界和键盘操作。`card-browser-helpers.mjs` 共用 Tab 遍历、截图和一次性 HTTP 过期响应。宿主、SQLite、SDK 和页面使用真实代码，外部生成使用模拟服务。`task-cards-browser.mjs` 和 `project-browser.mjs` 覆盖创建、澄清、草稿、修订、执行、停止、复核、签收、第二轮和只读历史。

| 卡片 | 浅色 | 深色 | 空态与错误态 |
|---|---|---|---|
| 澄清 | [浅色](2026-12-24-hive-ai-settings-screens/narrow-questions-light.png) | [深色](2026-12-24-hive-ai-settings-screens/narrow-questions-dark.png) | 空答案或勾选「其他」后未填文字，焦点回到缺项。过期提交保留输入，重试后才填入意见。 |
| 草稿 | [浅色](2026-12-24-hive-ai-settings-screens/narrow-draft-light.png) | [深色](2026-12-24-hive-ai-settings-screens/narrow-draft-dark.png) | 空修改聚焦文本框。过期修改不写入意见，重试、清空、增删和重新核对均通过。 |
| 原生授权 | [浅色](2026-12-24-hive-ai-settings-screens/narrow-permission-light.png) | [深色](2026-12-24-hive-ai-settings-screens/narrow-permission-dark.png) | 空材料范围显示未选择附件。缺路由时提示检查设置并阻止发送。Tab 在取消和本次允许之间切换，Esc 取消。 |
| 执行与停止 | [浅色](2026-12-24-hive-ai-settings-screens/narrow-running-light.png) | [深色](2026-12-24-hive-ai-settings-screens/narrow-running-dark.png) | 结果未产生时显示 0 件。过期步骤不打开抽屉。停止前可取消，确认后真实中止模拟传输，账本记为 CALL_INTERRUPTED。 |
| 复核 | [浅色](2026-12-24-hive-ai-settings-screens/narrow-review-light.png) | [深色](2026-12-24-hive-ai-settings-screens/narrow-review-dark.png) | 空意见聚焦输入框。过期意见不打开抽屉且保留文字，重试带入原生抽屉，不自动退回。 |
| 回执 | [浅色](2026-12-24-hive-ai-settings-screens/narrow-receipt-light.png) | [深色](2026-12-24-hive-ai-settings-screens/narrow-receipt-dark.png) | 无待办显示「无」。过期预览被拒，重试预览已签版本后仍只有一次签收。 |

### 补验发现与结论

- 原子接入已在上一轮实现。本次新增目录返回 503、仅有不支持工具的模型、恢复后重试三段连续检查。第二种情形原先仍会保存空供应商，现提前阻止提交并提供重试。前两次完整设置快照不变，成功时供应商、模型和默认路由共用一个新版本。
- 初次定位授权错误时命中了窄屏隐藏的状态栏，改查实际可见的主区域。发现缺路由和取消授权也会留下「继续上次拆解」。现对明确未发出的新请求清除标记并保留用户输入。另用模拟丢包验证宿主已完成而页面未收到回复时，中途取消重试仍保留原请求号，下一次读回没有重复生成。
- 最终复跑 `pnpm -s typecheck` 通过，`pnpm -s test` 22 个文件、579 通过、16 跳过，`pnpm connect:test` 149/149，`pnpm connect:browser`、官方 Schema、AI 设置、模型、任务卡片和项目四套 Chrome 检查通过。单列的六个桌面脚本均退出 0。相对开工快照的 `git diff --check` 通过。
- 本轮没有调用真实 Magpie 或付费模型，未操作真实钥匙串，未改网关配置，未提交或推送。上轮独立打包早于本次两处前端修正，`dist/mac-m4/Hive.app` 不含本次修正。本轮按要求没有再运行 `pnpm mac:build`，最新源码的 Mac 打包、原生输入和真实接通留给用户手动验证。原构建脚本会清空 `dist/mac`，请先保留既有产物。
