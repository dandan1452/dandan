/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CaseBasicFacts, EvidenceItem } from './types/evidence';
import {
  ConcurrentUploadCoordinator,
  evaluateExportGate,
  renumberEvidenceItems,
  sortEvidenceByTimestampAsc,
  validateWorkspace,
  verifyMediaMagicBytes,
} from './utils/validator';
import {
  buildArchiveFilenameMap,
  computeFileSha256,
  exportEvidenceZipToDisk,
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

/**
 * 异步提取本地视频文件的元数据（时长与解码器可播放性），带 2.5s 超时保护
 * 若编码不受当前 WebView 支持（如部分 HEVC .mov），安全返回 previewSupported: false，绝不阻塞原件保留与无损导出
 */
function probeVideoMetadata(previewUrl: string): Promise<{
  durationSeconds: number | null;
  previewSupported: boolean;
}> {
  return new Promise((resolve) => {
    if (typeof document === 'undefined' || !previewUrl) {
      resolve({ durationSeconds: null, previewSupported: false });
      return;
    }

    let settled = false;
    const videoEl = document.createElement('video');
    videoEl.preload = 'metadata';
    videoEl.muted = true;
    videoEl.playsInline = true;

    const finish = (result: {
      durationSeconds: number | null;
      previewSupported: boolean;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      videoEl.onloadedmetadata = null;
      videoEl.onerror = null;
      try {
        videoEl.removeAttribute('src');
        videoEl.load();
      } catch {
        // ignore
      }
      resolve(result);
    };

    const timeoutId = setTimeout(() => {
      finish({ durationSeconds: null, previewSupported: false });
    }, 2500);

    videoEl.onloadedmetadata = () => {
      const dur = videoEl.duration;
      finish({
        durationSeconds:
          Number.isFinite(dur) && dur >= 0 ? Math.round(dur) : null,
        previewSupported: true,
      });
    };

    videoEl.onerror = () => {
      finish({ durationSeconds: null, previewSupported: false });
    };

    videoEl.src = previewUrl;
  });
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

  // V0.3.2 多批次并发上传防竞态协调器（同步扣减在途容量 + 同步单调递增分配唯一 3 位编号 + Promise 队列锁 + uploadGeneration 代次取消）
  const uploadCoordinatorRef = useRef<ConcurrentUploadCoordinator | null>(null);
  if (!uploadCoordinatorRef.current) {
    uploadCoordinatorRef.current = new ConcurrentUploadCoordinator();
  }
  const workspaceGenerationRef = useRef<number>(1);

  // V0.3.2 IndexedDB 自动暂存（元数据与二进制分离存储）、16ms 即刻事务入队、写入中途关闭保护与启动恢复锁（Hydration Lock）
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

  /**
   * V0.3.3 / V0.3.2（P1-03 & B-02）：同步推进工作区代次（workspaceGenerationRef）并立即作废所有在途上传批次、同步最新账本与编号池
   */
  const invalidateUploadsAndSync = useCallback((nextItems: EvidenceItem[]) => {
    workspaceGenerationRef.current += 1;
    uploadCoordinatorRef.current?.invalidatePendingUploads(nextItems);
  }, []);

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

  // 启动时从 IndexedDB 恢复未导出的草稿（带 Hydration Lock、V0.2.x 旧草稿无损迁移与用户抢先编辑保护）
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
        latestFactsRef.current = res.draft.facts;
        latestItemsRef.current = res.draft.items;
        invalidateUploadsAndSync(res.draft.items);
        setFacts(res.draft.facts);
        setItems(res.draft.items);
        const timeStr = formatTimeHms(res.draft.savedAt);
        setLastSavedTimeText(timeStr);
        setPersistenceState('saved');
        const migratedCount = res.draft.items.filter(
          (i) =>
            i.migratedFromLegacy && (!i.evidenceTag || !i.evidenceTag.trim())
        ).length;
        setRestoredDraftNotice(
          migratedCount > 0
            ? `已从本地存储无损恢复上次未导出的草稿（保存于 ${timeStr}，含 ${res.draft.items.length} 份凭证；其中 ${migratedCount} 份旧版凭证请补选“证据类型标签”）`
            : `已从浏览器本地存储恢复上次未导出的草稿（保存于 ${timeStr}，含 ${res.draft.items.length} 份凭证）`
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
  }, [invalidateUploadsAndSync]);

  // 当检测到用户修改了案件事实或增删改了凭证列表时，立即同步设为 'saving' 并以 16ms 微任务触发 saveDraft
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

  // 在 beforeunload 监听器中保护正在写入的 IndexedDB 事务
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

  // 实时计算 ZIP 包内唯一归档文件名映射（[3位序号]_[证据标签]_[原始文件名]）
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
    // 铁律：函数入口同步释放旧预览 URL 并立即清空 latestItemsRef、作废在途上传批次
    const prevItemsToRevoke = latestItemsRef.current;
    latestItemsRef.current = [];
    invalidateUploadsAndSync([]);
    revokePreviewUrls(prevItemsToRevoke);
    const loadGen = workspaceGenerationRef.current;
    userEditedBeforeHydrationRef.current = true;
    isHydratingRef.current = false;

    await persistenceManagerRef.current?.clearDraft();
    const { facts: c1Facts, items: c1Items } = await generateMockCaseOne();
    if (workspaceGenerationRef.current !== loadGen) {
      revokePreviewUrls(c1Items);
      return;
    }

    // 异步等待结束后、准备最终替换工作区之前，若 latestItemsRef.current 中仍有不属于 c1Items 的旧条目，将其彻底释放且不释放 c1Items 自身的 previewUrl
    if (latestItemsRef.current.length > 0) {
      const c1UrlSet = new Set(c1Items.map((item) => item.previewUrl));
      const lingeringOldItems = latestItemsRef.current.filter(
        (item) => !c1UrlSet.has(item.previewUrl)
      );
      if (lingeringOldItems.length > 0) {
        revokePreviewUrls(lingeringOldItems);
      }
    }

    latestFactsRef.current = c1Facts;
    latestItemsRef.current = c1Items;
    invalidateUploadsAndSync(c1Items);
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
    // 铁律：函数入口同步释放旧预览 URL 并立即清空 latestItemsRef、作废在途上传批次
    const prevItemsToRevoke = latestItemsRef.current;
    latestItemsRef.current = [];
    invalidateUploadsAndSync([]);
    revokePreviewUrls(prevItemsToRevoke);
    const loadGen = workspaceGenerationRef.current;
    userEditedBeforeHydrationRef.current = true;
    isHydratingRef.current = false;

    await persistenceManagerRef.current?.clearDraft();
    const { facts: c2Facts, items: c2Items } = await generateMockCaseTwo();
    if (workspaceGenerationRef.current !== loadGen) {
      revokePreviewUrls(c2Items);
      return;
    }

    // 异步等待结束后、准备最终替换工作区之前，若 latestItemsRef.current 中仍有不属于 c2Items 的旧条目，将其彻底释放且不释放 c2Items 自身的 previewUrl
    if (latestItemsRef.current.length > 0) {
      const c2UrlSet = new Set(c2Items.map((item) => item.previewUrl));
      const lingeringOldItems = latestItemsRef.current.filter(
        (item) => !c2UrlSet.has(item.previewUrl)
      );
      if (lingeringOldItems.length > 0) {
        revokePreviewUrls(lingeringOldItems);
      }
    }

    latestFactsRef.current = c2Facts;
    latestItemsRef.current = c2Items;
    invalidateUploadsAndSync(c2Items);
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

  // 清空当前工作区（在任何 await 之前同步作废在途上传、重置编号游标与容量账本，并推进 revision 防止在途保存回写）
  const handleClearWorkspace = async () => {
    const prevItemsToRevoke = latestItemsRef.current;
    latestItemsRef.current = [];
    invalidateUploadsAndSync([]);
    userEditedBeforeHydrationRef.current = true;
    isHydratingRef.current = false;
    isSavingInFlightRef.current = false;
    revokePreviewUrls(prevItemsToRevoke);
    skipNextAutoSaveRef.current = true;
    const emptyFacts = createEmptyCaseFacts();
    latestFactsRef.current = emptyFacts;
    setFacts(emptyFacts);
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

  // V0.3.2 多媒体凭证上传（通过 ConcurrentUploadCoordinator + uploadGeneration + AbortSignal 消除上传与清空/切换工作区竞态）
  const handleUploadFiles = useCallback(
    async (
      fileList: FileList | File[],
      options?: { fromClipboard?: boolean }
    ) => {
      const filesArray = Array.from(fileList);
      if (filesArray.length === 0) return;

      userEditedBeforeHydrationRef.current = true;
      const coordinator = uploadCoordinatorRef.current!;
      const startGeneration = workspaceGenerationRef.current;

      const localBatchErrors: string[] = [];

      const batchResult = await coordinator.processUploadBatch<EvidenceItem>(
        filesArray,
        async (rawFile, assignedCode, batchIndex, signal) => {
          const isStale = () =>
            signal.aborted ||
            workspaceGenerationRef.current !== startGeneration;

          let createdPreviewUrl = '';
          try {
            if (isStale()) return null;

            // 铁律：仅读取前 64 字节切片校验 Magic Bytes，绝不将整个大视频读入内存！
            const headerSliceBuffer = await rawFile.slice(0, 64).arrayBuffer();
            if (isStale()) return null;

            const magicCheck = verifyMediaMagicBytes(
              headerSliceBuffer,
              rawFile.name
            );
            if (!magicCheck.valid || !magicCheck.mediaType) {
              localBatchErrors.push(
                magicCheck.reason ||
                  `文件“${rawFile.name}”内容不是有效的图片或视频二进制格式，已拒绝上传。`
              );
              return null;
            }

            const { sha256Full, sha256Short, isHashFallback } =
              await computeFileSha256(rawFile, { signal });
            if (isStale()) return null;

            try {
              createdPreviewUrl = URL.createObjectURL(rawFile);
            } catch {
              createdPreviewUrl = '';
            }

            let durationSeconds: number | null = null;
            let previewSupported = true;
            if (magicCheck.mediaType === 'video') {
              const videoMeta = await probeVideoMetadata(createdPreviewUrl);
              if (isStale()) {
                if (createdPreviewUrl) {
                  try {
                    URL.revokeObjectURL(createdPreviewUrl);
                  } catch {
                    // ignore
                  }
                }
                return null;
              }
              durationSeconds = videoMeta.durationSeconds;
              previewSupported = videoMeta.previewSupported;
            }

            if (isStale()) {
              if (createdPreviewUrl) {
                try {
                  URL.revokeObjectURL(createdPreviewUrl);
                } catch {
                  // ignore
                }
              }
              return null;
            }

            const baseTitle = rawFile.name.replace(/\.[^/.]+$/, '');

            return {
              id: `local-${Date.now()}-${batchIndex}-${Math.random().toString(36).slice(2, 7)}`,
              evidenceCode: assignedCode,
              title: baseTitle,
              evidenceTag: '',
              category: '其他凭证',
              mediaType: magicCheck.mediaType,
              fileFormat: magicCheck.fileFormat || 'PNG',
              durationSeconds,
              previewSupported,
              migratedFromLegacy: false,
              timestamp: '',
              description: '',
              rawFile,
              previewUrl: createdPreviewUrl,
              originalFileName: rawFile.name,
              byteSize: rawFile.size,
              sha256Full,
              sha256Short,
              isHashFallback,
            };
          } catch (err) {
            if (createdPreviewUrl) {
              try {
                URL.revokeObjectURL(createdPreviewUrl);
              } catch {
                // ignore
              }
            }
            const errName =
              err && typeof err === 'object' && 'name' in err
                ? String((err as { name?: unknown }).name)
                : '';
            if (isStale() || errName === 'AbortError') {
              return null;
            }
            const errMsg =
              err instanceof Error
                ? err.message
                : '读取本地文件二进制数据失败';
            localBatchErrors.push(`文件“${rawFile.name}”读取失败：${errMsg}`);
            return null;
          }
        }
      );

      // 若该上传批次在异步执行期间已被清空/切换工作区作废，严禁回写 items 或错误提示，并确保释放任何残留 ObjectURL
      if (
        batchResult.invalidated ||
        workspaceGenerationRef.current !== startGeneration
      ) {
        revokePreviewUrls(batchResult.acceptedItems);
        return;
      }

      const { acceptedItems, rejectedMessages } = batchResult;
      const combinedErrors = [...rejectedMessages, ...localBatchErrors];
      if (combinedErrors.length > 0) {
        setUploadErrors(combinedErrors);
      } else {
        setUploadErrors([]);
      }

      if (acceptedItems.length > 0) {
        if (workspaceGenerationRef.current !== startGeneration) {
          revokePreviewUrls(acceptedItems);
          return;
        }
        const nextSnapshot = [...latestItemsRef.current, ...acceptedItems];
        latestItemsRef.current = nextSnapshot;
        setItems(nextSnapshot);
        setLastExportMessage(null);
        setExportErrorMessage(null);

        if (options?.fromClipboard) {
          const names = acceptedItems
            .map((n) => n.originalFileName)
            .join('、');
          setClipboardToastText(
            `已通过剪贴板粘贴添加 ${acceptedItems.length} 张截图（${names}），并完成真实文件头 Magic Bytes 与 SHA-256 校验。`
          );
          setTimeout(() => {
            setClipboardToastText(null);
          }, 4000);
        }
      }
    },
    [revokePreviewUrls]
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

  // 更新单条凭证属性（修复二 B-02：基于 latestItemsRef.current 同步计算 nextSnapshot，当手动修改 evidenceCode 时同步调用 invalidateUploadsAndSync 作废旧在途上传并重建编号池）
  const handleUpdateItem = (id: string, patch: Partial<EvidenceItem>) => {
    userEditedBeforeHydrationRef.current = true;
    const currentList = latestItemsRef.current;
    const targetItem = currentList.find((item) => item.id === id);
    const isCodeChanged =
      patch.evidenceCode !== undefined &&
      targetItem !== undefined &&
      patch.evidenceCode !== targetItem.evidenceCode;

    const nextSnapshot = currentList.map((item) =>
      item.id === id ? { ...item, ...patch } : item
    );
    latestItemsRef.current = nextSnapshot;

    if (isCodeChanged) {
      // 当用户手动修改了证据编号时，同步递增工作区代次并使旧上传代次失效、中止旧 AbortController、以最新列表重建已提交容量与编号池！
      invalidateUploadsAndSync(nextSnapshot);
    }

    setItems(nextSnapshot);
    setLastExportMessage(null);
    setExportErrorMessage(null);
  };

  // 上移 / 下移凭证顺序
  const handleMoveItem = (index: number, direction: 'up' | 'down') => {
    userEditedBeforeHydrationRef.current = true;
    const currentList = latestItemsRef.current;
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= currentList.length) return;
    const nextSnapshot = [...currentList];
    const temp = nextSnapshot[index];
    nextSnapshot[index] = nextSnapshot[targetIndex];
    nextSnapshot[targetIndex] = temp;
    latestItemsRef.current = nextSnapshot;
    setItems(nextSnapshot);
    setLastExportMessage(null);
    setExportErrorMessage(null);
  };

  // 删除单条凭证（统一基于 latestItemsRef.current 计算 nextSnapshot、同步更新 latestItemsRef、同步调用 invalidateUploadsAndSync）
  const handleDeleteItem = (id: string) => {
    userEditedBeforeHydrationRef.current = true;
    const currentList = latestItemsRef.current;
    const target = currentList.find((i) => i.id === id);
    if (target && target.previewUrl?.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(target.previewUrl);
      } catch {
        // ignore
      }
    }
    const nextSnapshot = currentList.filter((i) => i.id !== id);
    latestItemsRef.current = nextSnapshot;
    invalidateUploadsAndSync(nextSnapshot);
    setItems(nextSnapshot);
    setLastExportMessage(null);
    setExportErrorMessage(null);
  };

  // 一键按当前顺序重新编号（001..N，统一基于 latestItemsRef.current 计算 nextSnapshot、同步更新 latestItemsRef、同步调用 invalidateUploadsAndSync）
  const handleRenumberAll = () => {
    userEditedBeforeHydrationRef.current = true;
    const nextSnapshot = renumberEvidenceItems(latestItemsRef.current);
    latestItemsRef.current = nextSnapshot;
    invalidateUploadsAndSync(nextSnapshot);
    setItems(nextSnapshot);
    setLastExportMessage(null);
    setExportErrorMessage(null);
  };

  // 按发生时间自动升序排列（统一基于 latestItemsRef.current 计算 nextSnapshot、同步更新 latestItemsRef、同步调用 invalidateUploadsAndSync）
  const handleSortByTimestamp = () => {
    userEditedBeforeHydrationRef.current = true;
    const nextSnapshot = sortEvidenceByTimestampAsc(latestItemsRef.current);
    latestItemsRef.current = nextSnapshot;
    invalidateUploadsAndSync(nextSnapshot);
    setItems(nextSnapshot);
    setLastExportMessage(null);
    setExportErrorMessage(null);
  };

  // 执行无损流式 ZIP 打包与 Windows 原生“另存为”对话框 / 浏览器下载（阻断性错误硬拦截，失败时保留工作区全部状态不丢失）
  const handleExecuteZipExport = async () => {
    const exportGate = evaluateExportGate(validation, items.length);

    if (items.length === 0) {
      setValidationTriggered(true);
      setExportErrorMessage(
        '当前凭证列表为空，无法导出 ZIP 资料包。请先上传至少 1 份本地图片或视频凭证，或加载测试样本。'
      );
      return;
    }

    // 铁律：存在任何阻断性错误（hasBlockingErrors === true）时严禁绕过导出！
    if (exportGate.isStrictlyBlocked) {
      setValidationTriggered(true);
      setConfirmModalOpen(true);
      setExportErrorMessage(
        exportGate.blockReason ||
          `当前工作区存在 ${validation.errors.length} 项阻断性错误，已严格拦截导出。请先修正全部阻断项后再执行导出。`
      );
      return;
    }

    setIsExporting(true);
    setExportErrorMessage(null);
    setLastExportMessage(null);

    try {
      const exportResult = await exportEvidenceZipToDisk(
        facts,
        items,
        validation,
        new Date()
      );
      if (exportResult.cancelled) {
        return;
      }
      const modeLabel =
        exportResult.mode === 'stream-file-picker'
          ? '流式直写磁盘'
          : '内存无损打包';
      setLastExportMessage(
        `已成功在本地生成并导出（${modeLabel}）：${exportResult.zipFilename}（含 00_阅读说明、01_案件基本事实说明、02_证据目录及 03_证据材料/ 下 ${items.length} 份原始无损凭证，ZIP 大小 ${(
          exportResult.totalBytesWritten / 1024
        ).toFixed(1)} KB）`
      );
    } catch (err) {
      const reason =
        err instanceof Error
          ? err.message
          : '未知打包异常，请检查本地文件是否被移动或删除';
      setExportErrorMessage(
        `生成或下载 ZIP 资料包时发生异常：${reason}。当前工作区已录入的事实与证据均安全保留，请核对后重试。`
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
            电商售后举证资料整理器 V0.3.3（纯本地离线版） · 一个简单、可靠、可离线使用的本地电商售后举证资料整理工具
          </span>
          <span>
            零外部上传 · 原始图片与视频 Byte-for-Byte 无损保护 · 仅供本地归档与人工核对，不对申诉结果作任何承诺
          </span>
        </div>
      </footer>
    </div>
  );
}
