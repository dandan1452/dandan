# 版本变更日志与回退说明（CHANGELOG）

本项目严格遵循语义化版本管理与阶段基线冻结制度。核心定位始终为：**“一个简单、可靠、可离线使用的本地电商售后举证资料整理工具”**。

---

## [V0.3.3] - 最终验收收口补丁（B-01 / B-02 / ObjectURL 生命周期加固）与 26 组单测 + 6 场景 Playwright E2E 正式版

### 定向修复与加固（Fixed & Hardened）
1. **修复一（B-01）：精确区分 `AbortError` 来源（`/src/utils/cryptoAndZip.ts`）**：
   - 将 `exportEvidenceZipToDisk()` 与 `saveZipBlobToUserDisk()` 拆分为两阶段独立 `try / catch`：
   - 第一阶段仅包裹 `await win.showSaveFilePicker(...)`，只有文件选择器自身抛出的 `AbortError` 才返回 `{ cancelled: true }` 代表用户主动取消；
   - 第二阶段包裹 `fileHandle.createWritable()`、`write()` 与 `close()`，在此阶段抛出的任何异常（**包括 `AbortError`！**）均判定为真实磁盘写入失败，自动调用 `await fileWritable.abort(err)` 清理半成品文件并抛出 `Error("流式导出写入磁盘失败：...")`，绝不误判为 `cancelled: true`，且绝不回退生成内存 `Blob`。
2. **修复二（B-02）：手动修改证据编号（`evidenceCode`）与在途上传冲突修复（`/src/App.tsx`, `/src/utils/validator.ts`）**：
   - 重构 `handleUpdateItem(id, patch)`：移除 `setItems(prev => ...)` 函数式更新器内部的协调器副作用，统一基于 `latestItemsRef.current` 同步计算 `nextSnapshot` 并更新 `latestItemsRef.current = nextSnapshot`；当检测到 `evidenceCode` 发生变更时，同步调用 `invalidateUploadsAndSync(nextSnapshot)` 递增工作区代次、作废在途上传任务并中止其 `AbortController`、以最新列表重建已提交容量与编号池；
   - 同步规范化 `handleDeleteItem`、`handleRenumberAll`、`handleSortByTimestamp`，全部统一先基于 `latestItemsRef.current` 计算 `nextSnapshot`、更新 `latestItemsRef.current`、调用 `invalidateUploadsAndSync(nextSnapshot)` 后再执行 `setItems(nextSnapshot)`。
3. **修复三：内置案例切换 `ObjectURL` 生命周期防泄漏加固（`/src/App.tsx`）**：
   - 在 `handleLoadCaseOne` 与 `handleLoadCaseTwo` 入口处同步提取 `prevItemsToRevoke = latestItemsRef.current`、置空 `latestItemsRef.current = []`、调用 `invalidateUploadsAndSync([])` 并释放 `prevItemsToRevoke`；
   - 在异步 `clearDraft()` 与 `generateMockCaseOne/Two()` 返回后、准备设置新状态前，二次检查 `latestItemsRef.current` 并释放任何不属于新案例条目的残留旧 `previewUrl`，同时确保新案例自身的 `previewUrl` 完好保留。
4. **测试套件与 E2E 扩充（24 组 -> 26 组单测，5 场景 -> 6 场景 E2E）**：
   - 在 `/src/utils/validator.test.ts` 新增**测试套件 25**（覆盖 B-01 全部 5 个强制子场景）与**测试套件 26**（覆盖 B-02 手动修改编号与在途上传冲突完整时序）；
   - 在 `/scripts/playwright-v032-verify.mjs` 新增**场景 6**（真实无头 Chromium UI 手动将 `001` 改为 `002` 使在途 `002` 任务作废、后续新上传自动分配 `003` 零冲突验证）。

---

## [V0.3.2] - 最后一轮可靠性收口修复（P1-01 / P1-02 / P1-03）与 Playwright E2E 验证版

### 修复与加固（Fixed & Hardened）
1. **修复一（P1-01）：彻底消除流式导出失败后的危险内存回退与半成品文件残留（`/src/utils/cryptoAndZip.ts`, `/src/App.tsx`）**。
2. **修复二（P1-02）：为回退内存 `Blob` 导出通道增加 `200MiB` 硬性容量上限拦截（`/src/utils/validator.ts`, `/src/utils/cryptoAndZip.ts`）**。
3. **修复三（P1-03）：彻底修复“上传异步处理中点击清空/切换工作区/重新编号”的竞态漏洞（`/src/utils/validator.ts`, `/src/utils/cryptoAndZip.ts`, `/src/App.tsx`）**。
4. **测试套件升级（22 组 -> 24 组）与可复现 Playwright E2E 脚本（`/src/utils/validator.test.ts`, `/scripts/playwright-v032-verify.mjs`）**。

---

## [V0.3.1] - 外部独立二审（CONDITIONAL PASS）定向修复：真流式 ZIP 导出、并发上传防竞态、阻断错误硬拦截与 IndexedDB 二进制分离版

---

## [V0.3.0] - 多媒体（图片/视频）统一管理、智能举证提示与新版四项式 ZIP 归档目录重构版

---

## [V0.2.2] - Tauri v2 Windows 桌面安装包工程、真实图片 Magic Bytes 校验与可靠性终极加固版

---

## [V0.2.1] - UI 全面重构、滚动遮挡根治与底层可靠性修复版

---

## [V0.2.0] - 第一阶段桌面化、IndexedDB 事务暂存与深蓝专业工作台正式版

---

## [V0.1.1] - 外部独立审计缺陷修复与测试加固基线版

---

## [V0.1.0] - 第一阶段初始原型（MVP）
