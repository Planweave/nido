# Nido

Nido 是本机运行的规划和执行助手。输入目标后可确认规划方向、核对步骤草稿，再单独批准执行。已有计划从统一日期轴进入，支持查看执行详情、拍板、预览和验收。旧版 Hive 的应用 ID、数据目录和凭据标识保持不变。

## 开发与验证

需要 Node.js 22.13+（推荐 24）和 pnpm 10。Mac 应用还需要 macOS 14+ 和 Xcode 命令行工具。

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm connect:test
pnpm mac:build
```

`typecheck` 只覆盖核心；`connect:test` 会编译服务并运行隔离测试。`mac:build` 重新生成 `dist/mac/Hive.app`，本地 ad-hoc 签名，非公证分发包。不要与旧应用同时使用同一数据目录。浏览器回归需本机 Chrome 和 Playwright（`PLAYWRIGHT_MODULE` 指向 Playwright 的 `index.mjs`，单独的桌面脚本可使用 `NODE_PATH`）。

首次发送前不要求配置模型。规划会在用户允许后使用本机计划摘要和可核验的历史研究记录；当前宿主未开启公网检索。分阶段方案只执行用户批准的阶段。删除是保留审计和成果的逻辑删除，不是物理擦除。

远程访问默认关闭。参见 [直连、已有 SSH 隧道和加密中转](packages/daemon/remote/README.md)。
