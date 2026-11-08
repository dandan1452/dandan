/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CaseBasicFacts, EvidenceItem } from './types/evidence';
import {
  renumberEvidenceItems,
  sortEvidenceByTimestampAsc,
  validateUploadedFile,
  validateWorkspace,
  verifyImageMagicBytes,
} from './utils/validator';
import {
  buildArchiveFilenameMap,
  buildEvidenceZipPackage,
  computeFileSha256,
  saveZipBlobToUserDisk,
} from './utils/cryptoAndZip';
import {
  createEmptyCaseFacts,
  generateMockCaseOne,
  generateMockCaseTwo,
} from './utils/mockCases';
import { WorkspacePersistenceManager } from './utils/workspaceStorage';
import {
  extractClipboardImageFiles,
  isEditableTextElement,
} from './utils/clipboardHelper';
import {
  DraftPersistenceState,
  TopBarAndBanner,
} from './components/TopBarAndBanner';
import { CaseBasicFactsForm } from './components/CaseBasicFactsForm';
import { EvidenceManagerPanel } from './components/EvidenceManagerPanel';
import { ValidationAndExportPanel } from './components/ValidationAndExportPanel';

function isWorkspaceCompletelyEmpty(
  facts: CaseBasicFacts,
  items: EvidenceItem[]
): boolean {
  if (items.length > 0) return false;
  return (
    facts.caseId.trim() === '' &&
    facts.orderId.trim() === '' &&
    facts.platformAndDisputeType.trim() === '' &&
    facts.disputeAmount.trim() === '' &&
    facts.coreFactsDescription.trim() === '' &&
    facts.claimDemand.trim() === ''
  );
}

function formatTimeHms(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export default function App() {
  // 默认启动为纯净空白工作区（createEmptyCaseFacts 所有字段为 ""，items 为 []）
  const [facts, setFacts] = useState<CaseBasicFacts>(() =>
    createEmptyCaseFacts()
  );
  const [items, setItems] = useState<EvidenceItem[]>([]);
  const [validationTriggered, setValidationTriggered] = useState(false);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [isExporting, setIsExporting] = useState(false);
  const [lastExportMessage, setLastExportMessage] = useState<string | null>(
    null
  );
  const [exportErrorMessage, setExportErrorMessage] = useState<string | null>(
    null
  );
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);

  // V0.2.2 IndexedDB 自动暂存、0ms/16ms 即刻事务入队、写入中途关闭保护与启动恢复锁（Hydration Lock）
  const persistenceManagerRef = useRef<WorkspacePersistenceManager | null>(
    null
  );
  if (!persistenceManagerRef.current) {
    persistenceManagerRef.current = new WorkspacePersistenceManager();
  }
  const isHydratingRef = useRef(true);
  const userEditedBeforeHydrationRef = useRef(false);
  const skipNextAutoSaveRef = useRef(false);
  const isSavingInFlightRef = useRef(false);
  const latestFactsRef = useRef<CaseBasicFacts>(facts);
  const latestItemsRef = useRef<EvidenceItem[]>(items);

  latestFactsRef.current = facts;
  latestItemsRef.current = items;

  const [persistenceState, setPersistenceState] =
    useState<DraftPersistenceState>('idle');
  const persistenceStateRef = useRef<DraftPersistenceState>('idle');
  persistenceStateRef.current = persistenceState;

  const [lastSavedTimeText, setLastSavedTimeText] = useState<string | null>(
    null
  );
  const [persistenceErrorText, setPersistenceErrorText] = useState<
    string | null
  >(null);
  const [restoredDraftNotice, setRestoredDraftNotice] = useState<string | null>(
    null
  );
  const [integrityWarningNotice, setIntegrityWarningNotice] = useState<
    string | null
  >(null);
  const [clipboardToastText, setClipboardToastText] = useState<string | null>(
    null
  );

  // 释放旧的 ObjectURL 避免内存泄漏
  const revokePreviewUrls = useCallback((list: EvidenceItem[]) => {
    list.forEach((item) => {
      if (item.previewUrl && item.previewUrl.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(item.previewUrl);
        } catch {
          // ignore
        }
      }
    });
  }, []);

  // 启动时从 IndexedDB 恢复未导出的草稿（带 Hydration Lock 与用户抢先编辑保护）
  useEffect(() => {
    let cancelled = false;
    const manager = persistenceManagerRef.current!;

    (async () => {
      const res = await manager.loadDraft();
      if (cancelled) return;

      // 若用户在 loadDraft() 异步完成前已主动输入或点击加载案例，则优先保留用户最新编辑，放弃旧草稿覆盖
      if (userEditedBeforeHydrationRef.current) {
        isHydratingRef.current = false;
        isSavingInFlightRef.current = true;
        setPersistenceState('saving');
        const saveRes = await manager.saveDraft(
          latestFactsRef.current,
          latestItemsRef.current
        );
        if (saveRes.ok && !saveRes.superseded) {
          isSavingInFlightRef.current = false;
          setPersistenceState('saved');
          setLastSavedTimeText(formatTimeHms(saveRes.savedAt));
        }
        return;
      }

      if (!res.ok) {
        setPersistenceState(
          res.errorCode === 'QUOTA_EXCEEDED' ? 'error' : 'unavailable'
        );
        setPersistenceErrorText(res.userMessage);
        isHydratingRef.current = false;
        return;
      }

      if (
        res.draft &&
        !isWorkspaceCompletelyEmpty(res.draft.facts, res.draft.items)
      ) {
        skipNextAutoSaveRef.current = true;
        setFacts(res.draft.facts);
        setItems(res.draft.items);
        const timeStr = formatTimeHms(res.draft.savedAt);
        setLastSavedTimeText(timeStr);
        setPersistenceState('saved');
        setRestoredDraftNotice(
          `已从浏览器本地存储恢复上次未导出的草稿（保存于 ${timeStr}，含 ${res.draft.items.length} 份凭证）`
        );
        if (res.hasIntegrityWarning) {
          setIntegrityWarningNotice(
            '检测到恢复的草稿中存在二进制字节大小或 SHA-256 哈希与保存前不一致的受损凭证，已标记为阻断性错误，请删除并重新上传该凭证原件。'
          );
        }
      } else {
        setPersistenceState('idle');
      }

      isHydratingRef.current = false;
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // 修复 A：当检测到用户修改了案件事实或增删改了凭证列表时：
  // 立即同步将状态设为 persistenceState = 'saving'，并以 16ms 极简微任务触发 persistenceManager.saveDraft，
  // 依靠 WorkspacePersistenceManager 内置的 revision 单调递增锁自动合并高频并发写入，
  // 只有当最新的 revision 完成 transaction.oncomplete (!res.superseded) 后才切换为 persistenceState = 'saved'
  useEffect(() => {
    if (isHydratingRef.current) return;
    if (skipNextAutoSaveRef.current) {
      skipNextAutoSaveRef.current = false;
      return;
    }

    if (isWorkspaceCompletelyEmpty(facts, items)) {
      isSavingInFlightRef.current = false;
      return;
    }

    const manager = persistenceManagerRef.current!;
    isSavingInFlightRef.current = true;
    setPersistenceState('saving');

    const timer = setTimeout(() => {
      void (async () => {
        const res = await manager.saveDraft(facts, items);
        if (!res.ok) {
          isSavingInFlightRef.current = false;
          setPersistenceState(
            res.errorCode === 'QUOTA_EXCEEDED' ? 'error' : 'unavailable'
          );
          setPersistenceErrorText(res.userMessage);
          return;
        }
        // 仅当最新 revision 完成 transaction.oncomplete 且未被更新的 revision 取代时，才切换为 saved
        if (!res.superseded) {
          isSavingInFlightRef.current = false;
          setPersistenceState('saved');
          setLastSavedTimeText(formatTimeHms(res.savedAt));
          setPersistenceErrorText(null);
        }
      })();
    }, 16);

    return () => {
      clearTimeout(timer);
    };
  }, [facts, items]);

  // 修复 A：在 beforeunload 监听器中，若当前处于 persistenceState === 'saving'（即底层 IndexedDB 事务尚未 oncomplete 完成），
  // 调用 event.preventDefault(); event.returnValue = ''; 触发浏览器/WebView2 原生关闭确认提示，防止在大图写入中途强行杀死进程
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (isHydratingRef.current) return;
      if (
        persistenceStateRef.current === 'saving' ||
        isSavingInFlightRef.current
      ) {
        const curFacts = latestFactsRef.current;
        const curItems = latestItemsRef.current;
        if (!isWorkspaceCompletelyEmpty(curFacts, curItems)) {
          void persistenceManagerRef.current?.saveDraft(curFacts, curItems);
        }
        event.preventDefault();
        event.returnValue = '';
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, []);

  // 实时确定性合规与防错校验
  const validation = useMemo(
    () => validateWorkspace(facts, items),
    [facts, items]
  );

  // 实时计算 ZIP 包内唯一归档文件名映射（含大小写不敏感重复编号 _dup2 防覆盖）
  const archiveNameMap = useMemo(() => buildArchiveFilenameMap(items), [items]);

  // 当前工作区凭证累计字节数
  const totalBytes = useMemo(
    () => items.reduce((sum, item) => sum + item.byteSize, 0),
    [items]
  );

  const isWorkspaceEmpty = useMemo(
    () => isWorkspaceCompletelyEmpty(facts, items),
    [facts, items]
  );

  // 一键定位到指定问题字段或凭证卡片
  const handleLocateIssue = useCallback((targetSelector: string) => {
    setValidationTriggered(true);
    if (typeof document === 'undefined') return;
    const el = document.querySelector(targetSelector) as HTMLElement | null;
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement
    ) {
      setTimeout(() => {
        el.focus({ preventScroll: true });
      }, 220);
    }
  }, []);

  // 加载案例一：完整正常纠纷（虚构测试）
  const handleLoadCaseOne = async () => {
    userEditedBeforeHydrationRef.current = true;
    isHydratingRef.current = false;
    revokePreviewUrls(items);
    await persistenceManagerRef.current?.clearDraft();
    const { facts: c1Facts, items: c1Items } = await generateMockCaseOne();
    setFacts(c1Facts);
    setItems(c1Items);
    setValidationTriggered(false);
    setUploadErrors([]);
    setRestoredDraftNotice(null);
    setIntegrityWarningNotice(null);
    setLastExportMessage(null);
    setExportErrorMessage(null);
    setConfirmModalOpen(false);
  };

  // 加载案例二：含重复凭证与缺失项（虚构测试）
  const handleLoadCaseTwo = async () => {
    userEditedBeforeHydrationRef.current = true;
    isHydratingRef.current = false;
    revokePreviewUrls(items);
    await persistenceManagerRef.current?.clearDraft();
    const { facts: c2Facts, items: c2Items } = await generateMockCaseTwo();
    setFacts(c2Facts);
    setItems(c2Items);
    setValidationTriggered(false);
    setUploadErrors([]);
    setRestoredDraftNotice(null);
    setIntegrityWarningNotice(null);
    setLastExportMessage(null);
    setExportErrorMessage(null);
    setConfirmModalOpen(false);
  };

  // 清空当前工作区（同步擦除 IndexedDB 并推进 revision 防止在途保存回写）
  const handleClearWorkspace = async () => {
    userEditedBeforeHydrationRef.current = true;
    isHydratingRef.current = false;
    isSavingInFlightRef.current = false;
    revokePreviewUrls(items);
    skipNextAutoSaveRef.current = true;
    setFacts(createEmptyCaseFacts());
    setItems([]);
    setValidationTriggered(false);
    setUploadErrors([]);
    setRestoredDraftNotice(null);
    setIntegrityWarningNotice(null);
    setLastSavedTimeText(null);
    setPersistenceState('idle');
    setLastExportMessage(null);
    setExportErrorMessage(null);
    setConfirmModalOpen(false);

    const res = await persistenceManagerRef.current?.clearDraft();
    if (res && !res.ok) {
      setPersistenceErrorText(res.userMessage);
    }
  };

  // 修复 C：本地凭证上传（先执行 validateUploadedFile，通过后读取 arrayBuffer 执行 verifyImageMagicBytes 真实文件头校验）
  const handleUploadFiles = useCallback(
    async (
      fileList: FileList | File[],
      options?: { fromClipboard?: boolean }
    ) => {
      const filesArray = Array.from(fileList);
      if (filesArray.length === 0) return;

      userEditedBeforeHydrationRef.current = true;

      let runningTotalBytes = items.reduce(
        (sum, item) => sum + item.byteSize,
        0
      );
      const startIndex = items.length;
      const newItems: EvidenceItem[] = [];
      const rejectedMessages: string[] = [];

      for (let i = 0; i < filesArray.length; i++) {
        const rawFile = filesArray[i];
        const check = validateUploadedFile(rawFile, runningTotalBytes);
        if (!check.valid) {
          if (check.reason) {
            rejectedMessages.push(check.reason);
          }
          continue;
        }

        try {
          // 修复 C：读取原始二进制头部并执行真实图片 Magic Bytes 签名核验
          const buf = await rawFile.arrayBuffer();
          const magicCheck = verifyImageMagicBytes(buf, rawFile.name);
          if (!magicCheck.valid) {
            rejectedMessages.push(
              magicCheck.reason ||
                `文件“${rawFile.name}”内容不是有效的图片二进制格式，已拒绝上传。`
            );
            continue;
          }

          const seqNum = String(startIndex + newItems.length + 1).padStart(
            2,
            '0'
          );
          const { sha256Full, sha256Short, isHashFallback } =
            await computeFileSha256(rawFile);

          let previewUrl = '';
          try {
            previewUrl = URL.createObjectURL(rawFile);
          } catch {
            previewUrl = '';
          }

          const baseTitle = rawFile.name.replace(/\.[^/.]+$/, '');

          newItems.push({
            id: `local-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`,
            evidenceCode: `E${seqNum}`,
            title: baseTitle,
            category: '其他凭证',
            timestamp: '',
            description: '',
            rawFile,
            previewUrl,
            originalFileName: rawFile.name,
            byteSize: rawFile.size,
            sha256Full,
            sha256Short,
            isHashFallback,
          });

          runningTotalBytes += rawFile.size;
        } catch (err) {
          const errMsg =
            err instanceof Error ? err.message : '读取本地文件二进制数据失败';
          rejectedMessages.push(`文件“${rawFile.name}”读取失败：${errMsg}`);
        }
      }

      if (rejectedMessages.length > 0) {
        setUploadErrors(rejectedMessages);
      } else {
        setUploadErrors([]);
      }

      if (newItems.length > 0) {
        setItems((prev) => [...prev, ...newItems]);
        setLastExportMessage(null);
        setExportErrorMessage(null);

        if (options?.fromClipboard) {
          const names = newItems.map((n) => n.originalFileName).join('、');
          setClipboardToastText(
            `已通过剪贴板粘贴添加 ${newItems.length} 张截图（${names}），并完成真实文件头 Magic Bytes 与 SHA-256 校验。`
          );
          setTimeout(() => {
            setClipboardToastText(null);
          }, 4000);
        }
      }
    },
    [items]
  );

  // 全局 Ctrl+V / Cmd+V 剪贴板截图粘贴监听（严格保障 <input>/<textarea> 普通文字粘贴不受影响）
  useEffect(() => {
    const handleGlobalPaste = (event: ClipboardEvent) => {
      const activeEl =
        typeof document !== 'undefined' ? document.activeElement : null;
      const isTextFocused = isEditableTextElement(activeEl);

      const extracted = extractClipboardImageFiles(event.clipboardData, {
        isTextInputFocused: isTextFocused,
        now: new Date(),
      });

      if (!extracted.shouldIntercept || extracted.files.length === 0) {
        return;
      }

      event.preventDefault();
      void handleUploadFiles(extracted.files, { fromClipboard: true });
    };

    window.addEventListener('paste', handleGlobalPaste);
    return () => {
      window.removeEventListener('paste', handleGlobalPaste);
    };
  }, [handleUploadFiles]);

  // 更新单条凭证属性
  const handleUpdateItem = (id: string, patch: Partial<EvidenceItem>) => {
    userEditedBeforeHydrationRef.current = true;
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...patch } : item))
    );
    setLastExportMessage(null);
    setExportErrorMessage(null);
  };

  // 上移 / 下移凭证顺序
  const handleMoveItem = (index: number, direction: 'up' | 'down') => {
    userEditedBeforeHydrationRef.current = true;
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= items.length) return;
    setItems((prev) => {
      const copy = [...prev];
      const temp = copy[index];
      copy[index] = copy[targetIndex];
      copy[targetIndex] = temp;
      return copy;
    });
    setLastExportMessage(null);
    setExportErrorMessage(null);
  };

  // 删除单条凭证
  const handleDeleteItem = (id: string) => {
    userEditedBeforeHydrationRef.current = true;
    setItems((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target && target.previewUrl?.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(target.previewUrl);
        } catch {
          // ignore
        }
      }
      return prev.filter((i) => i.id !== id);
    });
    setLastExportMessage(null);
    setExportErrorMessage(null);
  };

  // 一键按当前顺序重新编号（E01..En）
  const handleRenumberAll = () => {
    userEditedBeforeHydrationRef.current = true;
    setItems((prev) => renumberEvidenceItems(prev));
    setLastExportMessage(null);
    setExportErrorMessage(null);
  };

  // 按发生时间自动升序排列
  const handleSortByTimestamp = () => {
    userEditedBeforeHydrationRef.current = true;
    setItems((prev) => sortEvidenceByTimestampAsc(prev));
    setLastExportMessage(null);
    setExportErrorMessage(null);
  };

  // 执行无损 ZIP 打包与 Windows 原生“另存为”对话框 / 浏览器下载
  const handleExecuteZipExport = async () => {
    if (items.length === 0) {
      setValidationTriggered(true);
      setExportErrorMessage(
        '当前凭证列表为空，无法导出 ZIP 资料包。请先上传至少 1 张本地凭证图片或加载测试样本。'
      );
      return;
    }

    setIsExporting(true);
    setExportErrorMessage(null);
    setLastExportMessage(null);

    try {
      const { zipBlob, zipFilename } = await buildEvidenceZipPackage(
        facts,
        items,
        validation,
        new Date()
      );
      const saveResult = await saveZipBlobToUserDisk(zipBlob, zipFilename);
      if (saveResult.cancelled) {
        return;
      }
      setLastExportMessage(
        `已成功在本地生成并导出：${zipFilename}（共打包 ${items.length} 份原始无损凭证文件，ZIP 大小 ${(
          zipBlob.size / 1024
        ).toFixed(1)} KB）`
      );
    } catch (err) {
      const reason =
        err instanceof Error
          ? err.message
          : '未知打包异常，请检查本地文件是否被移动或删除';
      setExportErrorMessage(
        `生成或下载 ZIP 资料包时发生异常：${reason}。请核对凭证原件后重试。`
      );
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div
      id="top"
      className="min-h-screen flex flex-col bg-[#F8FAFC] text-slate-900"
    >
      {/* 仅顶部 56px 导航栏固定（sticky top-0 z-30 h-14），横幅与单行紧凑步骤条置于非 Sticky 普通文档流 */}
      <TopBarAndBanner
        facts={facts}
        activeMockCaseLabel={
          facts.isMockTestCase ? facts.mockCaseLabel : undefined
        }
        errorCount={validation.errors.length}
        warningCount={validation.warnings.length}
        evidenceCount={items.length}
        totalBytes={totalBytes}
        isWorkspaceEmpty={isWorkspaceEmpty}
        validationTriggered={validationTriggered}
        persistenceState={persistenceState}
        lastSavedTimeText={lastSavedTimeText}
        persistenceErrorText={persistenceErrorText}
        restoredDraftNotice={restoredDraftNotice}
        integrityWarningNotice={integrityWarningNotice}
        clipboardToastText={clipboardToastText}
        onDismissRestoredNotice={() => setRestoredDraftNotice(null)}
        onDismissIntegrityWarning={() => setIntegrityWarningNotice(null)}
        onDismissPersistenceError={() => setPersistenceErrorText(null)}
        onLoadCaseOne={handleLoadCaseOne}
        onLoadCaseTwo={handleLoadCaseTwo}
        onClearWorkspace={handleClearWorkspace}
      />

      {/* Main Two-Column Desktop Workbench (1440px max container) */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column (7 cols): Module B (Basic Facts) + Module C (Evidence Manager) */}
          <div className="lg:col-span-7 space-y-6">
            <CaseBasicFactsForm
              facts={facts}
              validationTriggered={validationTriggered}
              onChange={(updated) => {
                userEditedBeforeHydrationRef.current = true;
                setFacts(updated);
                setLastExportMessage(null);
                setExportErrorMessage(null);
              }}
            />

            <EvidenceManagerPanel
              items={items}
              validation={validation}
              archiveNameMap={archiveNameMap}
              uploadErrors={uploadErrors}
              onDismissUploadErrors={() => setUploadErrors([])}
              onUploadFiles={handleUploadFiles}
              onUpdateItem={handleUpdateItem}
              onMoveItem={handleMoveItem}
              onDeleteItem={handleDeleteItem}
              onRenumberAll={handleRenumberAll}
              onSortByTimestamp={handleSortByTimestamp}
            />
          </div>

          {/* Right Column (5 cols): Sticky at top-20 (80px, leaving 24px below 56px navbar) */}
          <div className="lg:col-span-5 lg:sticky lg:top-20">
            <ValidationAndExportPanel
              facts={facts}
              items={items}
              validation={validation}
              archiveNameMap={archiveNameMap}
              isWorkspaceEmpty={isWorkspaceEmpty}
              validationTriggered={validationTriggered}
              onTriggerValidation={() => setValidationTriggered(true)}
              onLocateIssue={handleLocateIssue}
              isExporting={isExporting}
              lastExportMessage={lastExportMessage}
              exportErrorMessage={exportErrorMessage}
              onDismissExportError={() => setExportErrorMessage(null)}
              onRenumberAll={handleRenumberAll}
              onSortByTimestamp={handleSortByTimestamp}
              onExecuteZipExport={handleExecuteZipExport}
              confirmModalOpen={confirmModalOpen}
              setConfirmModalOpen={setConfirmModalOpen}
            />
          </div>
        </div>
      </main>

      {/* Quiet Compliance Footer */}
      <footer className="border-t border-slate-200 bg-white py-4 px-6 mt-8">
        <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            电商售后举证资料整理器 V0.2.2（纯本地离线版） · 一个简单、可靠、可离线使用的本地电商售后举证资料整理工具
          </span>
          <span>
            零外部上传 · 原始凭证 Byte-for-Byte 无损保护 · 仅供本地归档与人工核对，不对申诉结果作任何承诺
          </span>
        </div>
      </footer>
    </div>
  );
}
