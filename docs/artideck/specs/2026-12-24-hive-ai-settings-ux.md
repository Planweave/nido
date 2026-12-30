# Hive 技术方案 v2｜接模型和跑任务，都照成熟开源项目的做法来

> 状态：已定稿，交给实现会话（GPT-6.3 Astra · ChatGPT）按 §9 执行。
> 上位文档：[2026-12-24-hive-models-a2ui.md](2026-12-24-hive-models-a2ui.md)。权限边界、凭据、授权确认、签收这些约束不变，以上位文档为准。本文替换的是"人怎么操作"和"代码从哪里来"：能复用开源实现的地方一律复用，只有外面没有的交互才自己做。

## 0. 结论

1. **接模型：先探测，再选预设，最后才手填。** 这台 Mac 已经在跑 Magpie（`127.0.0.1:3425`，v0.1.7423），能直接提供 12 个模型，而且自带能力信息。Hive 照 Magpie 官方的接入文档把它当作一个供应商：点一次「使用 Magpie」就能用。没有 Magpie 时，从预设列表里挑服务商、粘贴密钥、勾选模型。手填地址只是兜底。
2. **调模型不再手写协议。** `model-router.ts` 里手写的 SSE 解析和 JSON Schema 请求，换成 Vercel AI SDK 的适配器。Hive 只保留自己的部分：设置版本号、授权、调用记录和取消。
3. **A2UI 不再手写渲染器。** `a2ui.js` 里手写的解码和校验，换成 A2UI 官方的 `@a2ui/web_core` 加 `@a2ui/lit`。Hive 的组件做成官方的自定义目录。
4. **任务流程的交互照着成熟产品做**：澄清学 Claude Code 的选择题，方案学 Gemini Deep Research 的「编辑方案 / 开始研究」，进度学 Claude Code 和 Codex 的待办清单，授权学 Codex 和 Claude Code 的"允许一次 / 拒绝"。签收、证据、独立复验这些外面没有的，保留 Hive 自己的原生控件。

## 1. 调研：学了什么，直接用什么

| 项目 | 学到的做法 | Hive 怎么用 | 许可 |
|---|---|---|---|
| **Magpie**（yetone/magpie，本机已装） | 官方《Integrating your app》第一级"直接连网关"：读 `~/.config/magpie/settings.json` 的 `port`（只读，默认 3425）；`GET /api/hello` 返回 `{"name":"magpie"}` 就能确认是 Magpie；`GET /v1/models` 列出用户开启的模型，带 `display_name`、`owned_by`、`tool_call`、`reasoning_levels`、`context_window`、`pricing`；同时提供 `/v1/chat/completions`、`/v1/responses`、`/v1/messages`；本机接受任意 key，发 `magpie-hive` 就会在 Usage 里记为 hive；官方建议"把 Magpie 加成一个供应商，和用户自己的供应商并列，不要替换"。还提供导入链接 `https://usemagpie.ai/import#name=…&chat=…`，可以把一个服务商加进 Magpie | 本机探测；作为一键供应商；模型元数据直接取自 `/v1/models`；订阅类账号（ChatGPT、Claude、Kimi 套餐）交给 Magpie 登录，Hive 不自己做 OAuth | 看仓库 LICENSE；只走 HTTP 接口，不引入代码 |
| **CC Switch**（farion1231/cc-switch） | 90 多个服务商预设，按中文名或域名搜索，同一家的不同套餐和地区合并成一行；"选预设 → 填密钥 → 一键启用"；首次启动自动导入已有配置，命名为 default；供应商卡片上直接显示余额和额度；写配置前先备份；用 deep link 导入；价格可以从 models.dev 导入 | 预设列表加搜索；只填密钥；卡片上显示状态；导入链接（二期） | MIT |
| **Cherry Studio / LobeChat** | 左边是供应商列表，右边是详情；详情里是密钥、「检查」和「获取模型列表」，拉回来勾选，模型旁标出能力（工具、推理、视觉） | 设置页改成左右两栏；模型带能力标签 | 只学交互 |
| **Orca**（stablyai/orca，本机已装 1.4.321） | 自动检测装了哪些 CLI，装了就直接显示，不让用户填；全局有一个统一的"权限默认值"（Yolo / Manual），单个 agent 可以覆盖 | 能检测到的就不问用户；权限默认值写清楚 | 只学交互 |
| **opencode + models.dev**（anomalyco/models.dev） | 开源的模型数据库：服务商的 `api` 地址、`env` 变量名、`npm` 适配器包，模型的 `tool_call`、`structured_output`、`reasoning`、`limit`、`cost`；opencode 拿它配合 AI SDK 使用 | 构建时生成精简的预设快照，运行时不联网 | MIT |
| **Vercel AI SDK**（`ai`、`@ai-sdk/*`） | 统一的 `generateText` / `streamText`；`output: Output.object({ schema: jsonSchema(...) })` 做结构化输出；`abortSignal`；`usage`；有 `@ai-sdk/openai-compatible`、`@ai-sdk/anthropic`、`@ai-sdk/openai`（Responses）、`@ai-sdk/google` 这些适配器；可以注入自定义 `fetch` | 替换手写的协议层 | Apache-2.0 |
| **A2UI 官方**（a2ui-project/a2ui，v1.0 是当前版本） | `@a2ui/web_core` 的 `MessageProcessor` 和 v1 基础目录（Row、Column、List、Card、Tabs、Modal、Divider、Text、Image、Icon、Button、TextField、CheckBox、ChoicePicker、Slider、DateTimeInput）；`@a2ui/lit` 的 `<a2ui-surface>`；用 `Catalog` 加 `A2uiLitElement` 定义自定义组件；用 CSS 变量（`--a2ui-*`）配主题；`@a2ui/markdown-it` 内置 DOMPurify | 替换手写的 `decode` / `validateComponent` 和渲染 | Apache-2.0 |
| **成熟的 agent 交互** | Claude Code 的提问：1 到 4 题，每题 2 到 4 个选项，外加"其他"自由填写，推荐项放第一个；Gemini Deep Research：先出研究方案，再给「编辑方案」和「开始研究」；Claude Code 和 Codex 的待办清单原位更新，详细过程默认折叠；权限确认分"允许一次 / 拒绝"；Vercel AI Elements 的组件词汇（Reasoning、Task、Plan、Tool、Confirmation、Queue、Checkpoint） | 第一阶段 A2UI 的卡片清单（§5） | 只学交互 |

**外面没有、Hive 自己做的**：证据摘要和独立复验、签收和退回、"旧卡不能签收新结果"、发送前按设置版本核对授权。这些保留原生控件。

## 2. 设计原则

1. **能检测到的就不问用户**：本机的 Magpie、Ollama、LM Studio 会自动显示出来。探测只访问 loopback 地址，不发外网请求。
2. **能选的就不让用户填**：服务商从预设里选，模型从列表里勾，能力从元数据里读。用户手动输入的只有密钥。
3. **不出现"待保存"**：每一步完成就保存。保存本身不联网。
4. **联网前就地说明**：会请求哪个域名、不发送项目内容、可能计费，写在按钮下面，不再弹二次确认框。真正执行任务前的授权确认保留，见 §5。
5. **每个错误都配一个修复按钮。**
6. **复用开源代码**：协议适配用 AI SDK，A2UI 用官方库，预设数据用 models.dev。Hive 只写外面没有的部分。

## 3. 接模型的新流程

### 3.1 首次进入（没有任何供应商时）

设置页最上方是「AI 模型」，按顺序出现三块：

1. **在本机检测到**（每次打开设置时自动探测，大约 300ms，只访问 loopback）
   - Magpie：先读 `~/.config/magpie/settings.json` 的 `port`（读不到就用 3425），再请求 `GET http://127.0.0.1:<port>/api/hello`，返回 `name==='magpie'` 才算检测到。卡片显示：`Magpie · 本机网关 · 12 个模型`，按钮是「使用 Magpie」。
   - 可选：Ollama（`127.0.0.1:11434`，`GET /api/tags`）和 LM Studio（`127.0.0.1:1234`，`GET /v1/models`）。
   - 点「使用 Magpie」后：建立 `kind:'magpie'` 的供应商，地址是 `http://127.0.0.1:<port>/v1`，协议 `openai-chat`，密钥固定为 `magpie-hive`（不算秘密，不进钥匙串）。接着拉取 `/v1/models`，把所有 `tool_call:true` 的模型都登记上，并按 §3.4 推荐一个默认模型，一次保存完成。顶部的状态条变成「已接通 · 默认 Claude Opus 5.5 (CoreCode)」，可以「更换」。
   - 一次点击就能用。
2. **选择服务商**：搜索框加预设网格（数据来自 models.dev 快照，按中文名、英文名、域名搜索），另外有一项「自定义 OpenAI 兼容服务」。
   - 选好预设后只显示一个字段：「API 密钥」。Mac 版点「在钥匙串中填写」，弹出原生安全输入框。预设自带地址和协议。
   - 密钥存好后，按钮自动变成「连接并获取模型」，按钮下方小字说明"将请求 `<域名>/models`，不发送项目内容，部分服务可能计费"。点了就算同意。
   - 拉回来的列表和预设里的模型元数据合并，显示成可搜索、可多选的清单，每行带能力标签：`工具`、`结构化输出`、`推理`、上下文长度。预设里标了 `tool_call` 的模型默认勾上「可改代码」，用户可以手动关掉。
   - 点「完成」，一次保存。
3. **用订阅账号？** 一行说明："ChatGPT、Claude、Kimi 这类订阅由 Magpie 负责登录。"附「打开 Magpie」按钮；没装 Magpie 时显示 Magpie 的官网链接。Hive 不自己做 OAuth。

### 3.2 已配置状态（Cherry Studio 式两栏）

- **左栏**：供应商列表，显示图标或首字母、名称、状态点（绿：可用；黄：缺密钥或连不上；灰：停用）、启用开关。底部是「+ 添加」，打开的仍是 §3.1 的第 2 块。
- **右栏**是选中供应商的详情：
  - 头部：名称、地址（Magpie 显示"本机网关"）、密钥状态（`已保存 · 更换` / `缺失 · 填写`；Magpie 不显示这一项）、⋯ 菜单（修改地址、删除）。
  - 模型表：启用复选框、显示名和 ID、能力标签、「设为默认」、「可改代码」开关、移除。表上方有「刷新列表」和「手动添加模型 ID」。
- **模型分配**放在两栏下方：
  - 「默认模型」下拉框始终可见，按供应商分组，每项都带能力标签。
  - 「按用途单独指定」默认折叠，标题写"已单独指定 N 项"。每行显示"跟随默认（当前：X）"或单独指定的模型，可以一键恢复跟随默认。
  - 「代码编辑」只列出开了「可改代码」的模型。一个都没有时，显示"还没有可改代码的模型"，并附「去开启」链接。
- 删除或停用正在被某个用途使用的模型、供应商时，先列出受影响的用途，让用户选改用哪个，再一次性原子保存。
- 正在运行的任务会被保存打断（`Router.update` 会调用 `cancel()`）。所以保存前先就地提示"有 N 个任务正在使用模型，保存后会暂停，需要重新确认"。

### 3.3 错误：人话加修复动作

| 后端码 | 提示 | 修复按钮 |
|---|---|---|
| `CREDENTIAL_REQUIRED` | 密钥缺失或被拒绝（401） | 重新填写密钥 |
| `PROVIDER_UNAVAILABLE` | 连不上 `<域名>`（Magpie 的情况是"Magpie 没在运行"） | 重试 / 修改地址 / 打开 Magpie |
| `RATE_LIMITED` | 服务限流（429） | 稍后重试 |
| `INVALID_RESPONSE` | 返回的不像所选协议，检查地址是否以 /v1 结尾，或者换个协议 | 修改地址 / 换协议 / 手动输入模型 ID |
| `INVALID_ENDPOINT` | 只支持 https；本机网关只支持 127.0.0.1 或 localhost | 在输入框上标红 |
| `STALE_SETTINGS` | 不提示：自动重新读取设置，再在新版本上重做这一步，只在真有冲突时才说明 | — |
| `ROUTE_UNAVAILABLE` / `MODEL_DISABLED` / `CAPABILITY_REQUIRED` | 某个用途选的模型不可用，并说明原因 | 改选模型 / 去开启 |

### 3.4 默认模型怎么推荐

只推荐，不替用户偷偷决定，用户可以改。规则从上往下：
1. 用户在 Magpie 里配的路由组（`owned_by` 是路由组、id 是 `auto/...`）；
2. 同时满足 `tool_call` 和 `reasoning`、上下文最长的模型；
3. 列表里的第一个模型。

推荐的结果明确写出来："已按'支持工具、上下文最长'推荐 X"。

## 4. 后端改造

### 4.1 数据（`store.ts` 和 `model-router.ts` 的迁移，`ai_schema` 升到 v2，幂等）

- `ai_providers` 新增 `kind TEXT`（`custom|preset|magpie|local`）和 `presetId TEXT`；`protocol` 扩展为 `openai-chat|openai-responses|anthropic|google`，旧值 `chat` 迁移成 `openai-chat`。
- `ai_models` 新增 `meta TEXT`（JSON，存 `displayName`、`contextWindow`、`maxOutput`、`reasoningLevels`、`pricing`、`source:'catalog'|'preset'|'manual'`）。
- `validate()` 的地址规则：仍然是 https，不能带账号、密码、查询参数或 #。**唯一的例外**是 `kind` 为 `magpie` 或 `local` 时，允许 `http://127.0.0.1:<port>` 和 `http://localhost:<port>`。仍然 `redirect:'error'`。
- 快照里每个供应商新增 `credential: 'saved'|'missing'|'not-needed'|'unavailable'`，只报状态。实现方式：Mac 桥新增 `credentialStatus` 请求，用 `SecItemCopyMatching` 只查有没有，不取数据（`kSecReturnData=false`）。daemon 也通过这个桥查询，不读取密钥值。

### 4.2 协议层换成 AI SDK

- 新增 `packages/daemon/src/providers.ts`：`languageModel(provider, entry, secret, fetchImpl)`，按 `protocol` 返回：
  - `openai-chat` → `createOpenAICompatible({ name, baseURL, apiKey, fetch })(remoteId)`
  - `openai-responses` → `createOpenAI({ baseURL, apiKey, fetch }).responses(remoteId)`
  - `anthropic` → `createAnthropic({ baseURL, apiKey, fetch })(remoteId)`
  - `google` → `createGoogleGenerativeAI({ baseURL, apiKey, fetch })(remoteId)`
- `Router.model` 改为调用 `streamText` 或 `generateText`，参数是 `output: Output.object({ schema: jsonSchema(schema) })`、`abortSignal`，用 `onChunk` 驱动 `onNote('已连接，正在接收回复')`。`usage` 映射到现有的 `{input_tokens, output_tokens, cached_input_tokens}`，没有返回用量就记为未知。
- 保留 Hive 自己的东西：`grants` 和 `revision` 核对、`ai_calls` 记录、`scoped` 和 `stopCall`、`cancel()`、180 秒和 15 秒超时、4MB 响应上限、`redirect:'error'`。后面这几项放在注入给 SDK 的 `fetchImpl` 里统一做。
- 错误映射：AI SDK 的 `APICallError.statusCode` 为 401 映射成 `CREDENTIAL_REQUIRED`，429 映射成 `RATE_LIMITED`；网络错误映射成 `PROVIDER_UNAVAILABLE`；`NoObjectGeneratedError` 和 `TypeValidationError` 映射成 `INVALID_RESPONSE`；中止映射成 `CALL_INTERRUPTED`。
- `list()`：OpenAI 兼容协议仍然是 `GET <base>/models`。Magpie 返回的扩展字段解析进 `meta`，`tool_call:true` 映射到能力 `tools`。Anthropic 和 Google 走各自的模型列表接口，失败时允许手填。
- 发给 Magpie 的请求带上 `Authorization: Bearer magpie-hive`；可以再加 `X-Magpie-Session: <planId>`，方便在 Magpie 里按会话查看。

### 4.3 新接口（沿用同源、Bearer、JSON POST）

- `/api/discoverProviders`：宿主只探测固定的 loopback 列表，返回 `[{kind, label, endpoint, modelCount}]`，不接受前端传入的任意 URL。
- `/api/listProviderModels`：返回带元数据的对象数组，不再是字符串数组；`probeProvider` 保留以兼容旧调用。
- `/api/getAISettings` 增加 `credential` 状态和 `presets` 版本号。
- 预设：`packages/desktop/providers.json` 是 models.dev 的精简快照，由 `scripts/update-presets.mjs` 生成并提交进仓库，只保留用得到的字段（服务商：`id/name/api/npm/doc` 加中文别名；模型：`id/name/tool_call/structured_output/reasoning/limit/cost`）。**运行时不联网**，更新快照是开发者显式执行的步骤。

### 4.4 依赖和打包（现在只有 tsc，没有 bundler）

- devDependencies 新增 `esbuild`。dependencies 新增 `ai`、`@ai-sdk/openai-compatible`、`@ai-sdk/openai`、`@ai-sdk/anthropic`、`@ai-sdk/google`、`lit`、`@a2ui/web_core`、`@a2ui/lit`、`@a2ui/markdown-it`。**全部锁定精确版本**；安装后先确认文中用到的 API 名在锁定的版本里存在，不存在就照该版本的文档改写，并在计划里记录。
- `build.mjs`：tsc 之后用 esbuild 把 `packages/daemon/vendor/ai.ts`（只 re-export 用到的符号）打包成 `dist/connect/app/daemon/vendor/ai.mjs`；把 `packages/desktop/vendor/a2ui.js` 打包成 `dist/connect/app/web/vendor/a2ui.js`（ESM，不引用外部资源）。`sources.mjs` 的静态文件白名单和 Mac 打包要同步加上这两个文件。
- 新增 `THIRD_PARTY_NOTICES.md`，列出这些依赖的许可。

## 5. 任务流程和 A2UI 第一阶段

### 5.1 全流程（宿主记录投影成界面，模型不需要懂 A2UI）

`写目标 → ① 澄清 → ② 方案草稿 → ③ 授权确认（原生） → ④ 执行进度 → ⑤ 复核 → ⑥ 回执与签收（签收是原生）`

`surface-builder.ts` 把业务记录投影成 A2UI v1.0 消息，`/api/surface` 返回增量或全量，`/api/surfaceAction` 回传操作意图，这些机制保持不变。第一阶段**只渲染宿主投影出来的界面**，不接收模型自己生成的布局。

### 5.2 第一阶段要做的界面

| # | 卡片 | 照着学的 | 内容和交互 | 组件 |
|---|---|---|---|---|
| 0 | **渲染底座** | A2UI 官方 | 用 `MessageProcessor([basicCatalog, hiveCatalog])` 配合 `<a2ui-surface>`，替换 `a2ui.js` 里手写的 `decode` 和渲染；宿主外层仍然保留 revision、base、GAP 核对；`desktop.css` 的变量映射到 `--a2ui-*`，浅色和深色都要对；Markdown 用 `setMarkdownRenderer` 接现有的 `markdown.js`（或者 `@a2ui/markdown-it`）；遇到未知组件或校验失败，退回现有的只读详情 | 基础目录，加上自定义的 `hive:task-v1` |
| 1 | **澄清** | Claude Code 的提问 | 1 到 4 题，用 Tabs 或纵向排列；每题单选或多选，带推荐项，最后一项是「其他（自己写）」；底部「提交回答」和「跳过，按你的判断」；回答后卡片变成只读摘要 | `ChoicePicker`、`TextField`、`Button`；自定义 `HiveOptions` 改成 Lit 实现 |
| 2 | **方案草稿** | Gemini Deep Research | 一句目标概括；编号步骤，每步可以就地修改，可以删除或加一步；依赖关系；每步用哪个模型（来自路由）；用到的材料；底部是「开始执行」（主按钮）和「修改方案」 | `List`、`HiveStep`（可编辑）、`HiveTable` |
| 3 | **授权确认**（原生，不是 A2UI） | Codex 和 Claude Code 的权限确认 | 把现在 `permission()` 的浏览器对话框换成内联确认卡：按阶段列出服务、模型、域名，材料范围，"按服务商计费，费用未知"；按钮是「本次允许」和「取消」。上位文档要求每次都确认，所以**不做**"以后不再询问" | 原生 |
| 4 | **执行进度** | Claude Code 和 Codex 的待办清单，AI Elements 的 Task 和 Reasoning | 步骤清单原位更新（待开始、进行中、完成、失败）；进行中的那一步展开，显示实时说明和已用时间；已完成的记录收进「工作记录 · N 次」；输入、缓存、输出 Token 分开显示；「停止」是原生按钮 | `HiveTask`、`HiveLog` |
| 5 | **复核** | GitHub PR review | 先给结论（"3 个结果，1 项需要你看"）；每个问题能定位或查看；可以填意见 | `HiveIssue` |
| 6 | **回执** | Devin 和 Cursor 的完成摘要 | 成果列表（可预览）、未解决项；「签收」和「退回修改」是原生按钮 | `HiveResult` |

键盘可以完整操作（Tab 和方向键选选项、Enter 提交）；窄窗口变成单列；保留输入焦点；同一个操作重复点击只处理一次（沿用 requestId）。

### 5.3 第二阶段（这一轮不做）

代码证据流程（Diff 查看、检查结果、独立复验）、对话里接收模型生成的受限布局、MCP Apps、从 CC Switch 或 Claude Code 导入配置、导入链接。

## 6. 实施顺序

| 里程碑 | 内容 | 验收 |
|---|---|---|
| **M1 接模型** | §3、§4.1、§4.3（预设快照先放 10 个常见服务商）、Magpie 探测、两栏设置页、错误映射、自动重试 STALE | 用假 Magpie（本地 HTTP 测试桩，响应 `/api/hello` 和 `/v1/models`）跑通"一次点击接通"；用假预设服务跑通"选预设 → 密钥 → 勾选 → 完成"；不再出现「待保存」和「保存模型设置」 |
| **M2 AI SDK** | §4.2、§4.4 的 daemon 部分 | 现有的路由测试全部通过；用假服务验证 4 种协议的请求落点、结构化输出、中止、401/429/断流的映射；不调用真实的付费模型 |
| **M3 A2UI 底座** | §5.2 的 #0，§4.4 的前端部分 | 现有的 `a2ui-v1` 用例和 `packages/desktop/*check.cjs` 全部通过；未知组件、GAP、超限都能退回；深色和浅色两套主题截图 |
| **M4 第一阶段卡片** | §5.2 的 #1 到 #6 | 每张卡片都有 check；用同一组输入切换两个模型，界面结构保持一致；键盘和窄窗口都能用 |

每个里程碑都要跑：`pnpm -s typecheck`、`pnpm -s test`、`pnpm connect:test`、`node packages/desktop/check.cjs`（以及其他 `*check.cjs`）。M3 和 M4 还要用 `pnpm connect:browser` 看一遍真实页面。`pnpm mac:build` 只在全部完成后跑一次。

## 7. 风险

- **依赖和离线**：引入 npm 运行时依赖之后，必须打包进产物，并锁定版本。如果某个包在锁定版本里不提供文中用到的 API，就以该版本的文档为准，不手写替代品。
- **Magpie 用 http**：只对 loopback 放行，而且必须先确认 `/api/hello`。别的 http 地址一律拒绝。
- **结构化输出能力不一样**：不同服务商对 `json_schema` 的支持不同，交给 AI SDK 处理。仍然失败的，显示 `INVALID_RESPONSE` 并建议换模型，不静默降级。
- **A2UI 还在演进**：锁定 `@a2ui/*` 的版本；宿主外层的版本和 GAP 校验保留，当作第二道防线。
- **用户未提交的改动**：`feat/agent-harness` 上有大量用户还没提交的改动，只能在上面增量编辑。

## 8. 不做

内置任何密钥；Hive 自己做 OAuth 或订阅登录；修改 Magpie 或 CC Switch 的配置文件（只读）；自动提交、推送、发布；调用付费模型做验收。

## 9. 给实现会话的指令

1. 先如实报告自己当前运行的模型 ID（预期是 GPT-6.3 Astra · ChatGPT，app 内部编号 `mythos-magpie-9322756410`）；判断不了就说判断不了。
2. **动手前先做备份**：在仓库根目录运行 `git stash create`，记下它输出的提交哈希（这条命令不会改动工作区）；把 `git status --porcelain` 里所有 `??` 文件复制到 `/tmp/hive-backup-<时间>/`。哈希和目录都写进进度记录。
3. 精读本文和上位文档，再对照代码：`packages/desktop/ai-settings.js`、`a2ui.js`、`task-components.js`、`desktop.js`（约 2513、3448、4391 行）、`desktop.css`、`hive-catalog.json`，`packages/daemon/src/model-router.ts`、`http.ts`、`surface-builder.ts`、`task-surface.ts`、`main.ts`、`store.ts`，`packages/daemon/web/client.js`，`packages/daemon/build.mjs`、`sources.mjs`，`packages/mac/main.swift`。
4. 按 M1 → M2 → M3 → M4 的顺序实现。每完成一个里程碑：跑完 §6 列出的检查，在 `docs/artideck/specs/2026-12-24-hive-ai-settings-progress.md` 里追加一段（改了什么、检查结果、偏离本文的地方和原因），再继续下一个。哪个里程碑卡住了，写清楚原因后停下，不要硬做。
5. 允许：安装 §4.4 列出的、锁定了精确版本的依赖；新增文件；在现有文件上做增量编辑。
6. 禁止：checkout、stash（不带 create）、reset、restore，或者用任何方式覆盖用户未提交的改动；提交、推送；调用付费模型；读取、打印或记录任何密钥；写 Magpie 或 CC Switch 的配置。
7. 完成标准：M1 到 M4 都通过各自的验收，或者明确写出卡在哪一步、为什么卡住。最后回复里给出改动的文件清单、检查结果，以及需要用户手动验证的事项（真实 Magpie 接通、Mac 打包）。
