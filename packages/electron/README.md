# Nido 桌面版

Electron 主进程负责窗口、托盘、本机服务和系统对话框。运行时使用打包的独立 Node 和现有桌面前端，不需要另开浏览器、手动启动服务或配置远程访问。移动端仍为独立 H5。

## 开发与构建

在仓库根目录使用官方独立 Node.js 24、npm 与 pnpm 10。Mac 还需 Xcode 命令行工具。工具依赖及 npm 锁文件独立放在 `packages/electron/tools`，不装入发给用户的应用。

```bash
pnpm install --frozen-lockfile
pnpm desktop:setup
pnpm desktop:test
pnpm desktop:smoke
pnpm desktop:build
```

`desktop:test` 检查窗口状态、隔离环境下真实服务的单写锁、退出与能力限制。`desktop:smoke` 需要有图形桌面；它会开临时窗口，用受控选择替代需要人工操作的系统对话框，模拟渲染进程中断后恢复，不读取真实凭据。`desktop:build` 必须在目标系统和对应架构上执行；产物是 `dist/electron/release/Nido-平台-架构/` 内的应用目录，不是安装程序。Windows 和 Linux 需保留整个目录。Mac 本机临时签名，不含商店发布、公证或自动更新。

`pnpm desktop` 会用真实本机目录启动。隔离运行可预先设置 `HIVE_HOME` 指向新的私人临时目录，禁用真实密钥存取。Mac 保留旧版 `Hive` 数据目录、写入锁和 `Hive.Provider` 钥匙串标识，使用独立的 Electron 用户配置子目录。旧 WebKit 中尚未发送的输入不会自动迁移。切换到 Swift 版前请退出应用而非只关窗。

## 窗口与运行状态

- 使用系统标题栏，位置、贴靠、双击和全屏尊重系统设置；也可从窗口菜单最大化、还原与切换全屏。在 Windows/Linux 按 Alt 显示菜单。重复启动只唤回已有窗口。
- 关闭主窗口时先说明后台行为；选择后台运行后，任务仍可使用模型额度，已启用的远程访问仍然有效。Mac 通过程序坞恢复，Windows 通过托盘恢复。Linux 不能确认托盘图标是否可见，保守最小化到任务栏。窗口关闭不会启用任何新的系统或网络权限。
- 选择「退出 Nido」或使用 Cmd/Ctrl+Q 停止服务。任务在执行、远程访问已开启、或状态不明时会先确认。应用不会在退出后常驻系统。
- Mac 使用独立钥匙串助手。Windows 和 Linux 使用 Electron safeStorage。Linux 缺少可信密钥环时不能保存模型密钥，不回退到明文。普通网页不提供 Electron 接口。
- 非 Mac 的 Electron 版不开放依赖 macOS 沙箱的「修改代码」。三端桌面打包不代表所有本机 Agent 或外部工具已具备跨平台执行能力。
