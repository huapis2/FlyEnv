# LSP Manager Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 独立的语言服务器列表和安装、更新、卸载、复制入口。

**Architecture:** 由 Fork 提供内置清单和受管文件事务，页面绑定独立控制器。仅通过 `app-fork:lsp` 发送操作及清单 ID，禁止接收路径、命令或下载链接。

**Tech Stack:** TypeScript, Vue 3, Element Plus, Node.js, axios, compressing, tsx.

**Spec:** `docs/superpowers/specs/2026-12-29-lsp-manager-design.md`

## Global Constraints

- 在当前无 Git 元数据的项目快照内执行和测试，不创建仓库、不提交；macOS、Windows、Linux，11 个安装单元。按设计使用 TypeScript 6 配套 TS 服务器。
- 无规则例外。视图仅持有搜索、筛选和弹窗。`reactiveBind` 单例持有列表与操作；无新 Pinia、无共享配置，未来偏好使用 `StorageGetAsync`/`StorageSetAsync`。无服务启停、托盘或伴随进程，Fork 只拥有安装子进程；模块专用数据不加入公共服务类型。
- 列表在进入和手动刷新时读取。安装、更新、确认卸载由控制器快照操作与 ID，跨页面保留，每 ID 互斥；Fork 另守实际锁。200 保留进度和监听；0 成功，其余错误/超时清理监听和等待状态，断线结果未知且不重放。独立项失败不阻塞其他项。工具、包校验、发布、删除为必要步骤；旧版本清理、通知及后续刷新为附加步骤。

### 1. 受管目录与操作事务
- [x] 建立 `scripts/lsp-manager-test.ts`，先运行 `tsx scripts/lsp-manager-test.ts` 确认没有模块时失败。用临时根目录、模拟安装产物和真实文件链接检验：
```ts
await manager.change('install', 'pyright')
await assert.rejects(manager.change('uninstall', '../other'))
assert.equal((await manager.list()).find(row => row.id === 'pyright')?.status, 'installed')
```
- [x] 在 `src/fork/module/LSP/{Catalog,Manager}.ts` 定义 `LspItem`、`Action` 和 `LspManager`。`list(): Promise<LspItem[]>` 逐项读清单、入口与依赖；`change(action: Action, id: string, progress?: (stage:string)=>void)` 使用同盘暂存、验证、备份和改名发布。卸载只接受受管固定子目录，失败恢复或如实报告。重跑测试，验证重启、损坏、不安全路径、并发和更新回退。

### 2. 安装源与 Fork 接入
- [x] 在 `scripts/lsp-sources-test.ts` 先红测平台选择、真实本地压缩包和参数隔离：
```ts
assert.equal(assetName('rust-analyzer', '1', 'darwin', 'arm64'), 'rust-analyzer-aarch64-apple-darwin.gz')
await assert.rejects(extractArchive(unsafeZip, destination))
```
- [x] 在 `src/fork/module/LSP/{Installer,Releases}.ts` 实现 `install(item, dir, progress): Promise<string>`。npm 本地前缀与隔离 GOBIN；GitHub 资产、Eclipse 里程碑先验证 SHA-256 再逐项解压。`src/fork/module/LSP/index.ts` 用 `ForkPromise` 限制 exec，`src/fork/BaseManager.ts` 懒加载。运行 `tsx scripts/lsp-sources-test.ts`，尝试隔离目录真实安装及卸载，记录非实机覆盖。

### 3. 控制器及界面
- [x] `scripts/lsp-controller-test.ts` 先驱动 `LspController` 的可控 IPC 回包并确认红测：
```ts
const pending = controller.change('install', row)
reply({code:200, msg:'verify'})
assert.equal(controller.operations[row.id].active, true)
reply({code:0, data:result})
await pending
```
- [x] 在 `src/render/components/LSP/{Operation,Controller}.ts` 实现 `refresh()` 与 `change(action, row)`，控制重入、过期扫描、进度、清理、失败重试、通知。将行为覆盖加入 `package.json` 的 `test:lsp`，并扩展 `scripts/renderer-operation-boundaries-test.ts`，先确认页面缺失时失败。
- [x] `src/render/components/LSP/{Index.vue,aside.vue,Module.ts}`、`src/render/core/type.ts` 和 `src/render/svg/lsp.svg` 提供 `language` 组 `/lsp` 非服务入口，列表、筛选、复制、确认以及进度反馈。`src/lang/{en,zh}/{index.ts,lsp.json}` 与 `src/lang/types.ts` 提供中英及回退。
- [x] 运行 `npm run test:lsp`、`npm run test:renderer-operation-boundaries`，检查 SFC 编译、语言资源、中英文界面和边界行为；复核失败边界并记录可验证的范围。

验证记录：11 项均在 macOS ARM64 隔离目录完成安装、扫描和卸载。LSP 回归、Vue 组件 DOM 交互与双语资源检查通过；项目边界测试在改动前后均于 ntp-server 的 el-switch 断言失败。未实测 Windows、Linux 或完整 Electron 桌面。

### 接棒验证（macOS ARM64）

- [x] 采用 `DataRootLease` 后重跑 `npm run test:lsp`，目录事务、安装源、控制器三组通过。`node --import tsx scripts/lsp-install-smoke.ts` 在独立临时目录完成 Pyright 1.1.414、gopls v0.25.0、Lua Language Server 3.19.4 的联网安装、版本重扫、卸载和残留检查。
- [x] 在 Electron 39.8.10 隐藏窗口中加载实际 LSP SFC、控制器和渲染端 IPC，由测试主进程转发给独立 Node 子进程运行 `LspManager`。使用本地 Pyright 样本控制安装时机，在主进程截获复制请求。中文浅色与英文深色均展示 11 项，列表可滚动、无横向溢出。搜索、安装中卸载并重新挂载页面、进度保留、路径及带空格和单引号的命令转义、卸载确认框名称/版本/目录、取消与确认均通过。仅一次安装和一次卸载，结束时 IPC 监听为零、无渲染错误。
- [x] macOS ARM64 完整开发版：在临时副本以 Node 24.14.0、Yarn 1.22.22、原始 `yarn.lock`（`--frozen-lockfile --ignore-scripts`）、项目补丁及本机缓存的 Electron 39.8.10 启动 `yarn dev`。独立 `FLYENV_DATA_ROOT`、Electron profile、HOME 和 npm 缓存，关闭无关 hosts 同步和首次代理提示。测试入口只在临时副本中使用，LSP 组件、主进程 IPC、Fork 分发和 npm 安装器均为实际实现；本地回环 npm 源提供可控的 Pyright 测试包，非联网版本验证。
- [x] 真实侧栏 Language & Runtime → `#/lsp` 展示 11 项；安装中往返启动组页面，npm 进度保持且只有一次安装。带空格和单引号的路径及带 `--stdio` 的命令均经系统剪贴板粘贴到文本框并逐字比对，原剪贴板各格式已还原并校验。模拟源返回 404 后更新报错，原入口仍可执行，重试成功；卸载确认显示名称、版本和目录，取消不发请求，确认后只保留锁。
- [ ] Windows、Linux 实机：按交接单验证路径、命令、目录联接和占用行为，不能以 macOS 的权限测试或模拟异常代替。

### 卸载中断与重试（接棒补验）

- 复现：受管目录下 `.bin` 暂时不可写时，整目录递归删除先移除了归属标记；卸载报错后变成 `unknown`，解除占用或恢复权限也不能重试。
- 契约沿用第 1、3 节：无规则例外、无新增配置、Pinia、服务或进程。用户确认后控制器按 ID 互斥并跨页面等待，`remove` 仅为进度，终态清理后刷新；Fork 在同一 `DataRootLease` 内核验归属和执行删除。删除所有受管内容是同一项卸载的必要步骤，失败应停止这项删除并向上传递，不自动重放，不影响其他 ID；内容删除成功后将只含原标记的目录移入同盘暂存，移走失败仍是卸载失败；移走成功后清理暂存标记或释放锁失败只报告警告。
- [x] `scripts/lsp-manager-test.ts` 两次先红后绿：非 root POSIX 只读 `.bin` 实际触发 `EACCES`；跨平台隔离测试模拟最终目录操作 `EBUSY`。原先分别丢失版本和出现 `unknown`，修复后标记原样保留，可手动重试；已删入口会显示 `broken`，不重建归属或触碰外部链接。
- [x] 在完整桌面再次使用只读 `.bin`，确认卸载失败后仍有版本、原标记及重试入口，恢复权限后手动确认卸载，除锁外无残留。`npm run test:lsp`、LSP 范围 ESLint 及本次改动的两个 TS 文件 Prettier 检查通过。还原临时副本启动辅助改动并核对源码一致后，`vue-tsc --noEmit` 的 63 条诊断和 `node --import tsx scripts/renderer-operation-boundaries-test.ts` 的 ntp-server 断言均与修复前逐字一致。

### 跨平台验收：启动命令和真实文件占用

- 延续原契约，无规则例外，不改应用配置、状态、IPC 或服务生命周期。`scripts/lsp-platform-test.ts` 仅在本次创建的带空格、单引号的临时目录运行离线样本。测试脚本负责句柄、测试子进程和临时目录；结束或出错均先释放占用再清理。记录宿主平台、架构、Node 和 Electron 包版本，不把脚本验证算作桌面或其他系统实测。
- 安装、真实入口、页面命令格式化及执行是验证占用前的必要条件。按平台使用 POSIX 文件句柄或 Windows 禁止删除共享的只读句柄；分别记录更新和卸载结果。拒绝操作时必须验证原标记、重扫状态和旧入口，释放后由测试显式再发一次操作。发布成功但备份清理告警不重放更新。还须验证指向另一份有效安装的目录链接不能使其被接管。不同平台独立验收。
- [x] macOS ARM64，Node 24.14.0、Electron 依赖 39.8.10：`npm run test:lsp` 五组通过。旧文件打开时可更新、卸载，旧句柄可读，清理警告为零。SFC 复制逻辑使用内存剪贴板，命令由 `/bin/sh` 实际执行；有效外部安装未变。Windows 和 Linux 尚无实测记录。

### Windows 实机验收前置：隔离开发启动器

- 范围与所有权：只调整 `scripts/dev-runner.ts` 及其开发进程辅助脚本。启动器从首次启动到结束只持有自己直接启动的 Electron 子进程，不枚举同名进程，不向裸 PID 补发信号，不接管其他应用或服务。无规则例外；不新增持久化、共享配置、Pinia、模块字段或渲染 IPC，不改变 `ModuleInstalledItem` 或 Fork 的服务生命周期。
- 必要条件与终态：Vite 就绪且主进程与 Fork 均构建成功后才可替换旧实例。文件变动可合并，不并发替换；旧实例确实退出后再启动，意外退出不自动重放。构建失败保留现有实例，停止失败阻止新启动，启动失败只报告本次失败，后续显式变更可再试。日志为附加动作。测试仅使用隔离的进程或替身，不真正在本机枚举或终止应用。
- [x] 隔离测试先复现旧版 Windows 路径经 Shell、首次构建即执行全局清理和重启顺序问题，再验证修复与失败恢复。保留 `FLYENV_PLUGIN_SMOKE`、独立用户目录和非 Windows 启动行为。
- [x] 直接启动承接原 `electron/cli.js` 的 SIGINT/SIGTERM 转发：开发脚本退出时只等待所属子进程退出，与进行中的替换共用停止动作，不再拉起新实例。停止失败独立报错并以失败码退出，不能扩大目标。已验证正常中断和等待旧进程时中断。
- [x] `npm run test:dev-runner` 9 项通过，含两个真实 Node 进程的隔离测试。`npm run build-dev-runner`、产物语法、改动 TS 文件类型诊断、ESLint、Prettier 通过。macOS ARM64 临时无窗口 Electron 39.8.10 样本使用实际启动器、回环 Vite 和 esbuild：含空格、单引号与 `&` 的路径在参数与实际 profile 中均匹配；编译失败保留旧实例，修复后仅重启一次，SIGTERM 使子进程退出，启动器返回 143。此项未加载 FlyEnv 业务入口；Windows、Linux 实机验收仍独立待办。

### npm 安装缓存隔离与错误展示（Intelephense）

- 本次授权：为当前用户受管安装 Intelephense、修复源码并重新打包本地 ARM64 版本。不改系统 npm 缓存、权限、编辑器或 Helper。无模块规范例外，不增加持久化、Pinia、共享配置、服务或 IPC。
- 沿用 `LspController` 从 install/update 请求到终态的单例及同 ID 互斥、200 进度、未知结果不重放和监听清理。Fork 的 `LspManager` 持锁，`Installer` 仅在本次同盘暂存目录内、待发布内容外使用 npm 缓存。仅校验通过的入口和清单可发布；npm 失败保留旧版，缓存随暂存目录清理，清理告警不否定发布。错误仍保留安全错误码，名称只交给通知层展示一次。
- 验证：本地 npm 样本模拟不可用的继承缓存，覆盖安装、更新、失败后旧版本、缓存清理与报错去重；运行 LSP 及渲染边界回归。临时副本构建 DMG，检查镜像和打包内容，不启动应用或覆盖旧包。
- [x] macOS ARM64：缓存回归先复现不可用缓存（隔离文件样本 `ENOTDIR`，实际用户缓存为 `EACCES` 被 npm 报为 `EEXIST`），控制器先复现重复名称。修复后真实 npm 回环安装、更新、404 保留旧版和缓存清理通过，六组 LSP、渲染边界、类型检查和改动文件 lint 通过。联网临时安装 Intelephense 1.18.5、重扫和卸载通过；本机受管安装单独保留。只读挂载新 DMG 检查 ARM64 资源、协议 50 和两项打包修复通过，未启动或替换主应用。
