# 版本变更日志与回退说明（CHANGELOG）

本项目严格遵循语义化版本管理与阶段基线冻结制度。核心定位始终为：**“一个简单、可靠、可离线使用的本地电商售后举证资料整理工具”**。

---

## [V0.2.2] - Tauri v2 Windows 桌面安装包工程、真实图片 Magic Bytes 校验与可靠性终极加固版

### 新增与加固（Added & Hardened）
1. **修复 A（草稿暂存可靠性重构：消除卸载异步丢失窗口期）**：
   - 重构 `App.tsx` 自动暂存调度：当 `facts` 或 `items` 变更时，立即同步设置 `persistenceState = 'saving'` 并通过 `16ms` 极短微任务调用 `persistenceManager.saveDraft(facts, items)`，利用 `WorkspacePersistenceManager` 内置的单调递增 `revision` 锁消解高频并发，仅在最新 `revision` 的 `transaction.oncomplete` 完成时才切换为 `persistenceState = 'saved'`。
   - 在 `beforeunload` 事件中，若检测到 `persistenceState === 'saving'` 或存在尚未完成落盘的 IndexedDB 写入事务，立即调用 `event.preventDefault(); event.returnValue = '';` 触发原生关闭确认提示，防止进程终止导致正在进行的异步事务被强杀。
2. **修复 B（Tauri 桌面端自动禁用 Service Worker + 浏览器 PWA 相对路径兼容）**：
   - 在 `/src/utils/pwaLogic.ts` 新增 `isTauriDesktopEnv(win)` 纯函数；在 `/src/main.tsx` 中，当处于 Tauri 桌面容器时自动跳过 Service Worker 注册并主动注销任何残留的 SW；在普通浏览器环境中使用相对路径 `new URL('./sw.js', window.location.href).pathname` 注册，并在 `vite.config.ts` 中配置 `base: './'`。
   - 在 `/src/components/TopBarAndBanner.tsx` 中，Tauri 桌面环境下自动隐藏浏览器“安装应用”按钮并直接展示 **`Windows 桌面客户端`** 徽章。
3. **修复 C（真实图片二进制头部 Magic Bytes 校验 + 移除 `.svg` 上传支持 + 内置模拟案例升级为真实二进制 PNG）**：
   - 从 `/src/utils/validator.ts` 与 `/src/components/EvidenceManagerPanel.tsx` 的上传白名单中彻底移除 `.svg` 与 `image/svg+xml`。
   - 新增 `verifyImageMagicBytes(buffer, fileName)` 纯函数，只读检视前 16 字节文件头（PNG `89 50 4E 47 0D 0A 1A 0A`、JPEG `FF D8 FF`、GIF `GIF87a/89a`、WebP `RIFF....WEBP`、BMP `BM`）并核对扩展名一致性，彻底拦截伪装改名的假图片且不改动原始文件任何字节。
   - 升级 `/src/utils/mockCases.ts`：使用纯 TypeScript + Zlib/CRC32 生成真实合法的 RGBA `.png` 字节流替换原有的 `.svg` 模拟凭证。
4. **完整 Tauri v2 + Windows NSIS 桌面安装包工程与自动化构建链路**：
   - 在 `/src/utils/cryptoAndZip.ts` 新增 `saveZipBlobToUserDisk()`，优先调用 `window.showSaveFilePicker` 原生系统“另存为”对话框（捕获 `AbortError` 静默取消），不支持时平滑回退至标准下载。
   - 扩展 `/scripts/generate-pwa-icons.mjs` 生成 `/src-tauri/icons/32x32.png`、`128x128.png`、`128x128@2x.png` 与标准 Windows `/src-tauri/icons/icon.ico`（`00 00 01 00` 头部内嵌 256×256 PNG）。
   - 新增完整 Tauri v2 工程文件（`/src-tauri/Cargo.toml`、`build.rs`、`src/main.rs`、`src/lib.rs`、`capabilities/default.json`、`tauri.conf.json`）、GitHub Actions 云端一键生成 Windows `.exe` 工作流（`/.github/workflows/build-windows-exe.yml`）与本地一键打包脚本（`/build-windows-installer.bat`）。
5. **单元测试扩展（13 组 -> 15 组）**：
   - 新增套件 14（真实图片 Magic Bytes 校验、伪装图片拒绝、`.svg` 拦截与内置案例真实 `.png` 校验）与套件 15（`isTauriDesktopEnv`、Tauri 工程配置文件与 `icon.ico` 二进制头部校验）。

---

## [V0.2.1] - UI 全面重构、滚动遮挡根治与底层可靠性修复版

### 修复与重构（Fixed & Refactored）
1. **根治页面滚动遮挡缺陷（Sticky 高度从 >210px 降至严格 56px）**。
2. **Shopify Polaris / Ant Design 风格工作台全面重构**（消除开屏红框焦虑、一键问题定位、凭证卡片技术元数据按需折叠）。
3. **修复 6 项底层技术可靠性问题**（草稿恢复 SHA-256 严检与 `CORRUPTED_RESTORED_FILE`、SW 缓存前缀隔离 `evidence-organizer-`、SW 静态资源白名单过滤、诚实离线缓存就绪检测、启动恢复锁）。
4. **单元测试扩展（11 组 -> 13 组）**。

---

## [V0.2.0] - 第一阶段桌面化、IndexedDB 事务暂存与深蓝专业工作台正式版

### 新增功能（Added）
1. **原生 PWA 桌面化与构建期精确预缓存（零第三方 PWA 插件依赖）**。
2. **IndexedDB 本地自动暂存与防竞态恢复引擎（`/src/utils/workspaceStorage.ts`）**。
3. **全局 `Ctrl+V` / `Cmd+V` 剪贴板截图粘贴支持（`/src/utils/clipboardHelper.ts`）**。
4. **单元测试扩展（7 组 -> 11 组）**。

---

## [V0.1.1] - 外部独立审计缺陷修复与测试加固基线版

### 修复与加固（Fixed & Hardened）
1. **重构 SHA-256 降级逻辑**、**严格日历时间解析**、**纯净空白工作区启动**、**Windows 大小写不敏感归档防冲突**及 **1–7 号端到端单元测试套件**。

---

## [V0.1.0] - 第一阶段初始原型（MVP）

### 初始能力（Initial MVP）
- 实现案件基本事实录入、本地凭证上传与 SHA-256 指纹计算、确定性防错检查面板、事实时间线预览、内置双虚构测试样本加载器及本地无损 `JSZip` 打包导出。

---

## 版本回退说明（Rollback Guide）

- 若需从 `V0.2.2` 回退至 `V0.2.1` 或 `V0.1.1`：
  1. 在浏览器开发者工具（F12 -> `Application`）中注销 `sw.js` 并清理 `EcommerceEvidenceOrganizerDB` 与 `evidence-organizer-v0.2.2` 缓存。
  2. 核心 ZIP 导出格式（`00_*.md`、`00_*.txt`、`01_*.json`、`证据原件/`）在 `V0.2.2`、`V0.2.1`、`V0.2.0` 与 `V0.1.1` 之间保持 100% 兼容。
