# 电商售后举证资料整理器 V0.2.2（纯本地离线版）

## 一、 项目概述与边界声明

- **项目名称**：电商售后举证资料整理器 V0.2.2（纯本地离线版）
- **核心定位**：**“一个简单、可靠、可离线使用的本地电商售后举证资料整理工具”**
- **核心边界与合规声明**：
  1. **100% 本地处理与零外部网络请求**：所有案件事实录入、凭证读取、图片 Magic Bytes 二进制文件头核验、SHA-256 指纹计算、防错检查、IndexedDB 草稿暂存与 ZIP 打包均在本地完成；页面采用纯本地系统字体栈，零外部 API 请求、零后端数据库、零数据上传。
  2. **原始凭证字节级（Byte-for-Byte）无损归档**：状态树与 IndexedDB 暂存均直接保留原始 `File / Blob` 二进制对象，`verifyImageMagicBytes` 仅只读检视前 16 字节，导出时直接读取原始二进制写入 `JSZip`，严禁经过 `<canvas>` 重绘、压缩、裁剪或添加水印，确保导出解压后的图片与上传前字节大小及 SHA-256 哈希 100% 一致。
  3. **严禁编造事实（`【未填写】`铁律）与严禁伪造哈希**：
     - 任何未输入的选填或必填字段，在实时预览与导出的 Markdown / TXT / JSON 索引文件中均严格标记为 `【未填写】`，绝不由程序自动补全或编造事实描述。
     - 当运行环境不支持 `crypto.subtle.digest('SHA-256')` 时，严禁生成伪造哈希或使用文件名/大小冒充判重，严格返回 `sha256Full: null`，并在 UI 与导出文档中标注 `【SHA-256 不可用】`（JSON 中 `hashStatus: "UNAVAILABLE"`），同时触发 `HASH_CHECK_UNAVAILABLE` 完整性提醒。
  4. **合规措辞原则**：本工具仅协助人工整理与核对本地举证资料，不对申诉结果作任何承诺，不使用任何夸大或误导性法律宣传用语。

---

## 二、 已实现功能清单（V0.2.2 真实状态）

### 1. Tauri v2 + Windows NSIS 桌面安装包工程与双环境自适应（V0.2.2 新增）
- **完整 Windows 桌面安装包工程（`/src-tauri/*`）**：内置基于 Tauri v2 与 NSIS（简体中文 `SimpChinese`、`currentUser` 免管理员权限安装模式）的完整 Rust 桌面端工程及标准 Windows `.ico` / 多尺寸 `.png` 桌面图标。
- **双环境智能自适应（`isTauriDesktopEnv`）**：
  - 在 Tauri Windows 桌面端运行时，自动禁用并注销浏览器 Service Worker（避免与本地桌面自定义协议冲突），顶栏自动隐藏浏览器“安装应用”按钮并显示 **`Windows 桌面客户端`** 徽章。
  - 在普通浏览器访问时，使用相对路径注册 `./sw.js`（配合 Vite `base: './'`），完整保留 PWA 离线缓存与桌面安装能力。
- **原生系统另存为对话框集成（`saveZipBlobToUserDisk`）**：导出 ZIP 举证包时优先调用 `window.showSaveFilePicker` 原生文件保存对话框（用户取消时静默终止不报错），不支持时平滑降级为标准文件下载。

### 2. 真实图片二进制头部（Magic Bytes）校验与安全加固（V0.2.2 新增）
- **移除 `.svg` 上传支持**：彻底从上传白名单中移除 `.svg` 与 `image/svg+xml`（防范矢量图内嵌脚本风险并对齐主流电商平台真实上传限制），仅允许 `.jpg` / `.jpeg` / `.png` / `.webp` / `.gif` / `.bmp`。
- **真实图片 Magic Bytes 校验（`verifyImageMagicBytes`）**：上传、拖拽或 `Ctrl+V` 粘贴图片时，只读校验文件前 16 字节二进制签名（PNG `89 50 4E 47 0D 0A 1A 0A`、JPEG `FF D8 FF`、GIF `GIF87a/GIF89a`、WebP `RIFF....WEBP`、BMP `BM`）及扩展名一致性，彻底拦截将 `.exe` / 文本文件伪装改名为 `.png` 的假图片。
- **内置模拟案例升级为真实二进制 PNG**：内置案例一与案例二全部生成符合 PNG 规范（含 `89 50 4E 47` 签名、`IHDR`、`IDAT`、`IEND` 及 CRC32）的真实 RGBA `.png` 文件。

### 3. 16ms 微任务实时自动暂存与关闭窗口防丢数保护（V0.2.2 加固）
- **立即进入 `saving` 状态 + `16ms` 微任务落盘**：状态变更瞬间立即同步设置 `persistenceState = 'saving'` 并通过 `16ms` 极短微任务启动 IndexedDB 事务写入，由 `WorkspacePersistenceManager` 的单调递增 `revision` 锁合并高频输入，仅当最新 `revision` 的 `transaction.oncomplete` 完成时才切换为 `saved`。
- **关闭窗口原生拦截保护**：当 `persistenceState === 'saving'`（或底层事务正在写入）时触发 `beforeunload`，调用 `event.preventDefault(); event.returnValue = '';` 弹出系统原生关闭确认框，防止异步 IndexedDB 事务在进程终止前被强行杀死。

### 4. Polaris / AntD 风格桌面工作台与 56px 紧凑顶栏（V0.2.1 基线保留）
- 全页仅保留单行 `56px`（`#sticky-top-navbar`）固定顶栏，零滚动遮挡；空白启动零红框焦虑；右侧核验面板支持一键 `[定位]` 跳转聚焦；凭证卡片支持可折叠 SHA-256 与归档路径详情。

---

## 三、 Windows 桌面安装包（`.exe`）构建方案说明

> **环境边界如实声明**：Google AI Studio 云端预览环境运行在 Linux 容器中，无法在当前容器内直接调用 Windows NSIS 编译器生成 `.exe` 二进制文件。本项目已完整内置全套可立即编译的 Tauri v2 + NSIS 工程文件（`/src-tauri/*`）、GitHub Actions 云端一键打包工作流（`/.github/workflows/build-windows-exe.yml`）以及 Windows 本地一键打包脚本（`/build-windows-installer.bat`）。

### 方式一：通过 GitHub Actions 云端免费一键生成 `.exe`（推荐，本地无需安装 Rust）
1. 将本项目代码推送到你的 GitHub 仓库（公开或私有仓库均可）。
2. 进入 GitHub 仓库顶部的 **`Actions`** 标签页，在左侧选择 **`Build Windows Desktop Installer (.exe)`** 工作流。
3. 点击右侧 **`Run workflow`** 按钮触发构建（或直接推送 `v0.2.2` 标签触发）。
4. GitHub 云端 `windows-latest` 服务器将自动完成：安装依赖 -> 生成图标 -> 运行 15 组自动化单元测试与类型检查 -> 编译 Tauri v2 + NSIS 简体中文安装包 -> 计算安装包 SHA-256 校验值。
5. 构建完成后，在当次构建页面底部的 **`Artifacts`** 区域直接下载 **`Windows-Installer-V0.2.2-x64-NSIS`**（内含 `电商售后举证资料整理器_0.2.2_x64-setup.exe` 安装包与 `SHA256SUMS.txt`）。

### 方式二：在本地 Windows 10/11 电脑双击脚本一键生成 `.exe`
1. 在 Windows 10/11 电脑上安装：
   - [Node.js 20 或 22 LTS](https://nodejs.org/)
   - [Rust 工具链 (rustup-init.exe)](https://rustup.rs/) 及 Visual Studio C++ Build Tools
2. 双击项目根目录下的 **`build-windows-installer.bat`**。
3. 脚本将自动ตรวจ测环境、运行 `npm install`、`node scripts/generate-pwa-icons.mjs`、`npm test`、`npm run lint` 并调用 `npx @tauri-apps/cli@^2.0.0 build --bundles nsis`。
4. 打包完成后会自动打开输出目录：`src-tauri\target\release\bundle\nsis\`，即可获取生成的 `.exe` 安装程序。

---

## 四、 技术架构与目录结构

```text
/
├── index.html                           # 页面入口（相对路径引用 manifest 与 icons，V0.2.2）
├── metadata.json                        # 应用元信息声明（V0.2.2）
├── package.json                         # 项目依赖与脚本（version: 0.2.2，含 tauri:dev / tauri:build）
├── CHANGELOG.md                         # V0.1.0 -> V0.1.1 -> V0.2.0 -> V0.2.1 -> V0.2.2 变更日志
├── build-windows-installer.bat          # Windows 本地双击一键构建 NSIS .exe 安装包脚本
├── .github/workflows/
│   └── build-windows-exe.yml            # GitHub Actions 云端一键编译 Windows .exe 与 SHA-256 工作流
├── scripts/
│   └── generate-pwa-icons.mjs           # 纯 Buffer 生成 PWA 图标与 Tauri Windows .ico / .png 图标脚本
├── src-tauri/
│   ├── Cargo.toml                       # Tauri v2 Rust 工程配置（version: 0.2.2）
│   ├── build.rs                         # Tauri 构建脚本
│   ├── tauri.conf.json                  # Tauri v2 窗口与 Windows NSIS 简体中文安装包配置
│   ├── capabilities/default.json        # Tauri v2 最小化本地权限声明（core:default）
│   ├── icons/                           # 32x32.png, 128x128.png, 128x128@2x.png, icon.ico
│   └── src/
│       ├── main.rs                      # Windows GUI 子系统入口（防命令行黑框）
│       └── lib.rs                       # Tauri Builder 启动逻辑
├── public/
│   ├── manifest.webmanifest             # 标准 PWA Web App Manifest（V0.2.2）
│   ├── sw.js                            # 原生 Service Worker（v0.2.2，前缀隔离与白名单过滤）
│   └── icons/                           # icon.svg, icon-192.png, icon-512.png
└── src/
    ├── main.tsx                         # React 入口（Tauri 环境自动禁用 SW，浏览器相对路径注册）
    ├── App.tsx                          # 工作台主容器（16ms 实时暂存 + 窗口关闭防丢数 + Magic Bytes 拦截）
    ├── types/evidence.ts                # 核心领域类型定义
    ├── utils/
    │   ├── validator.ts                 # 确定性校验、严格日历时间解析与 verifyImageMagicBytes
    │   ├── cryptoAndZip.ts              # SHA-256 计算、JSZip 无损打包与 saveZipBlobToUserDisk
    │   ├── workspaceStorage.ts          # IndexedDB 事务暂存、恢复哈希严检与单调 revision 引擎
    │   ├── clipboardHelper.ts           # Ctrl+V 剪贴板截图提取纯函数
    │   ├── pwaLogic.ts                  # Tauri 环境识别、SW 缓存前缀隔离、PNG/ICO 二进制头部校验
    │   ├── mockCases.ts                 # 真实二进制 RGBA PNG 模拟案例生成器
    │   └── validator.test.ts            # 基于 node:test 的 15 组完整自动化单元测试套件
    └── components/
        ├── TopBarAndBanner.tsx          # 56px 紧凑顶栏（含 Windows 桌面客户端徽章自适应）
        ├── CaseBasicFactsForm.tsx       # 案件基本事实录入表单
        ├── EvidenceManagerPanel.tsx     # 精简三段式凭证卡片与可折叠技术元数据栏
        └── ValidationAndExportPanel.tsx # 右侧引导卡/告警定位与无损 ZIP 导出中心
```

---

## 五、 15 组自动化单元测试覆盖清单（`/src/utils/validator.test.ts`）

```bash
node scripts/generate-pwa-icons.mjs
npm test
npm run lint
npm run build
```

1. **套件 1**：真实 `buildEvidenceZipPackage()` 端到端闭环测试。
2. **套件 2**：SHA-256 不可用（降级）场景专项测试。
3. **套件 3**：非空但无效的时间格式拦截测试。
4. **套件 4**：空白工作区纯净度测试。
5. **套件 5**：Windows 大小写不敏感文件名防冲突与重复编号测试。
6. **套件 6**：非法文件类型与超大文件上传校验测试。
7. **套件 7**：内置案例二（异常样本）与辅助函数回归测试。
8. **套件 8**：IndexedDB 自动暂存、恢复与图片二进制 100% 完整性测试（`schemaVersion: '0.2.2'`）。
9. **套件 9**：清空工作区同步擦除与高频连续编辑防竞态（Race Condition）测试。
10. **套件 10**：存储空间不足（`QuotaExceededError`）与数据库不可用（`DB_UNAVAILABLE`）异常处理测试。
11. **套件 11**：`Ctrl+V` 剪贴板图片提取、PNG 头部尺寸校验及 PWA 缓存版本管理测试（`V0.2.2`）。
12. **套件 12**：恢复草稿时 SHA-256 篡改/损坏检测测试（严禁静默覆盖旧哈希，触发 `CORRUPTED_RESTORED_FILE`）。
13. **套件 13**：Service Worker 缓存前缀隔离与开发路径过滤测试。
14. **套件 14（V0.2.2 新增）**：真实图片二进制头部（Magic Bytes）校验、伪装图片/扩展名不匹配拦截、`.svg` 拒绝上传及内置案例真实 `.png` 校验测试。
15. **套件 15（V0.2.2 新增）**：Tauri 桌面环境识别（`isTauriDesktopEnv`）、Tauri v2 + NSIS 工程配置文件完整性及 Windows `icon.ico` 二进制头部（`00 00 01 00`）校验测试。
