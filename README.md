# 电商售后举证资料整理器 V0.3.3（纯本地离线版）

## 一、 项目概述与边界声明

- **项目名称**：电商售后举证资料整理器 V0.3.3（纯本地离线版）
- **核心定位**：**“一个简单、可靠、可离线使用的本地电商售后举证资料整理工具”**
- **核心边界与合规声明**：
  1. **100% 本地处理与零外部网络请求**：所有案件事实录入、图片与视频读取、64 字节切片 Magic Bytes 二进制文件头核验、分块流式 SHA-256 指纹计算、防错检查、IndexedDB 元数据与二进制分离暂存及四项式流式 ZIP 打包均在本地完成；零外部 API 请求、零后端数据库、零数据上传。
  2. **原始图片与视频字节级（Byte-for-Byte）无损归档**：状态树与 IndexedDB 暂存均直接保留原始 `File / Blob` 二进制对象，`verifyMediaMagicBytes` 仅切片只读检视前 64 字节（`rawFile.slice(0, 64)`），大视频文件采用 2MB 分块流式计算 SHA-256（支持 `AbortSignal` 取消），导出时对视频使用 `STORE` 零二次压缩 + 2MB 分片流式读取直通写入 `JSZip`，确保导出解压后的图片与视频与上传前字节大小及 SHA-256 哈希 100% 一致。
  3. **导出容量边界、两阶段 `AbortError` 精确区分与流式/降级双通道硬性安全防线（B-01 / P1-01 / P1-02）**：
     - 在支持原生文件写入流（`window.showSaveFilePicker` / Tauri 桌面端 / Chromium 现代浏览器）的环境下，启用 `streamEvidenceZipToWritable`（`generateInternalStream` + 2MB `File.slice` 分片读取 + 背压控制）流式直写磁盘，无需在内存中生成整包 `Blob`，支持最高 `500 MB` 工作区导出；
     - **B-01 两阶段 `try / catch` 精确区分 `AbortError` 来源**：第一阶段仅包裹 `await win.showSaveFilePicker(...)`，仅当选择器自身抛出 `AbortError` 时才判定为用户主动取消（`cancelled: true`）；第二阶段包裹 `fileHandle.createWritable()`、`write()` 与 `close()`，在此阶段发生的任何异常（包括 `AbortError`！）均判定为真实导出失败，立即调用 `fileWritable.abort()` 清理半成品磁盘文件并直接抛出包含 `流式导出写入磁盘失败` 的 `Error`，**严禁返回 `cancelled: true` 且严禁回退内存 `Blob` 通道**；
     - 在不支持 `showSaveFilePicker` 的受限浏览器内存 `Blob` 回退模式下，系统在 `buildEvidenceZipPackage` 与 `exportEvidenceZipToDisk` 双入口强制实施单次 `200 MiB`（`209,715,200 Bytes`）硬性上限，超出即刻阻断报错，严禁读取大文件字节进入内存。
  4. **64 字节 Magic Bytes 筛查技术边界声明**：
     - 文件头签名筛查（前 64 字节 Magic Bytes）仅用于识别常见文件扩展名伪装与格式错配，不属于完整媒体容器深度解码或杀毒安全检测。
  5. **严禁编造事实（`【未填写】`铁律）与严禁伪造哈希**：
     - 任何未输入的选填或必填字段，在实时预览与导出的 `01_案件基本事实说明.txt`、`02_证据目录.txt` 等归档文件中均严格标记为 `【未填写】`（未选证据标签标记为 `【未分类】`），绝不由程序自动补全或编造事实描述。
     - 当运行环境不支持 `crypto.subtle.digest('SHA-256')` 时，严禁生成伪造哈希或使用文件名/大小冒充判重，严格返回 `sha256Full: null`，并在 UI 与导出文档中标注 `【SHA-256 不可用】`（JSON 中 `hashStatus: "UNAVAILABLE"`），同时触发 `HASH_CHECK_UNAVAILABLE` 完整性提醒。
  6. **合规措辞原则**：本工具仅协助人工整理与核对本地举证资料，不对申诉结果作任何承诺，不使用任何夸大或误导性法律宣传用语。

---

## 二、 已实现功能清单（V0.3.3 真实状态）

### 1. 两阶段 `AbortError` 精确区分、流式导出异常硬阻断与 200MiB 内存回退硬上限（V0.3.3 修复 B-01 + V0.3.2 修复 P1-01 & P1-02）
- **两阶段 `try / catch` 拆分（B-01）**：`exportEvidenceZipToDisk` 与 `saveZipBlobToUserDisk` 严格将 `showSaveFilePicker()` 与 `createWritable() / write() / close()` 拆分为两个独立的 `try / catch` 阶段，彻底杜绝流式写入或关闭阶段抛出的 `AbortError` 被误判为用户取消。
- **流式异常零回退（P1-01）**：流式写入或关闭阶段发生任何异常时自动调用 `writable.abort()` 并直接抛出明确异常，绝不静默回退 `buildEvidenceZipPackage`。
- **回退模式 200MiB 双重硬拦截（P1-02）**：在 `buildEvidenceZipPackage` 入口第一行与 `exportEvidenceZipToDisk` 回退分支入口强制校验 `computeTotalRawEvidenceBytes(items) <= 200MiB`（`209,715,200 Bytes`），`200MiB + 1B` 起立即抛出 `BLOB_FALLBACK_EXCEEDED_MESSAGE`。

### 2. 手动改号与在途上传冲突消解、跨代次隔离协调器及 ObjectURL 生命周期加固（V0.3.3 修复 B-02 & ObjectURL 生命周期 + V0.3.2 修复 P1-03）
- **手动修改证据编号同步作废在途上传（B-02）**：`handleUpdateItem`、`handleDeleteItem`、`handleRenumberAll`、`handleSortByTimestamp` 统一基于 `latestItemsRef.current` 同步计算 `nextSnapshot`，移除了 `setItems(prev => ...)` 回调内的协调器副作用；当用户手动修改 `evidenceCode` 时，同步调用 `invalidateUploadsAndSync(nextSnapshot)` 递增代次、中止在途 `AbortController` 并按最新列表重建已提交容量与编号池，彻底根治在途任务预分配编号与手动改号冲突。
- **内置案例切换 ObjectURL 双重生命周期防泄漏**：`handleLoadCaseOne` 与 `handleLoadCaseTwo` 在函数入口及异步生成返回后双重检查并安全释放旧 `previewUrl`，同时严格保护新案例自身的 `previewUrl`。

### 3. 阻断性错误硬拦截机制（`evaluateExportGate`）与 IndexedDB 二进制分离存储（`DB_VERSION = 2`）
- 存在任何阻断性错误（如 `MISSING_EVIDENCE_TAG`、`CORRUPTED_RESTORED_FILE`、`DUPLICATE_FILE_HASH`、`DUPLICATE_EVIDENCE_CODE`）时严格阻断导出，弹窗绝不渲染绕过按钮。
- IndexedDB 元数据与二进制分离存储，修改文本/标签/排序时 0 次重复写入大视频二进制。

---

## 三、 26 组自动化单元测试与 Playwright 端到端验证清单

```bash
npm ci
node scripts/generate-pwa-icons.mjs
npm test
npm run lint
npm run build
npm run test:e2e
```

1. **套件 1–21**：完整保留全部历史端到端、SHA-256 降级、时间解析、Windows 防冲突、IndexedDB 暂存防竞态、篡改检测、SW 前缀隔离、图片/视频 Magic Bytes、流式 SHA-256、四项式 ZIP 结构、V0.2.2 迁移、少件争议提示、三批次并发上传与阻断性错误硬拦截测试。
2. **套件 22（V0.3.2 升级）**：IndexedDB 元数据与二进制分离存储测试 + `100MiB / 200MiB / 500MiB` `streamEvidenceZipToWritable` 流式直写实测 + `buildEvidenceZipPackage` 内存回退通道 `100MiB / 200MiB` 放行与 `200MiB+1B / 500MiB` 硬拦截验证。
3. **套件 23（V0.3.2 新增）**：P1-01 & P1-02 流式导出失败禁回退、`writable.abort()` 半成品清理与回退模式 `200MiB` 硬上限拦截专项测试。
4. **套件 24（V0.3.2 新增）**：P1-03 上传中途清空/切换工作区/重新编号竞态与 `uploadGeneration` 代次取消机制专项测试。
5. **套件 25（V0.3.3 新增，对应 B-01）**：精确区分 `AbortError` 来源专项测试（覆盖 `showSaveFilePicker`、`createWritable`、`writable.write`、`writable.close` 及 `saveZipBlobToUserDisk` 全部 5 个强制子场景）。
6. **套件 26（V0.3.3 新增，对应 B-02）**：手动修改证据编号（`evidenceCode`）与在途上传冲突回归测试。
7. **Playwright 真实无头浏览器 E2E 回归验证（`scripts/playwright-v032-verify.mjs`，含场景 1–6）**：在真实无头 Chromium 中自动化验证上传中途清空防复活、普通浏览器 `>200MiB` 阻断提示、`showSaveFilePicker` 流式导出成功、流式导出失败零回退、刷新页面 IndexedDB 草稿恢复、以及真实 UI 手动修改证据编号（`001 -> 002`）与在途上传竞态消解。
