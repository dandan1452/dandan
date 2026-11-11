import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  FlaskConical,
  Download,
  MonitorCheck,
  X,
  Info,
  AlertCircle,
  ChevronDown,
  ShieldCheck,
  ArrowRight,
  HelpCircle,
} from 'lucide-react';
import { CaseBasicFacts } from '../types/evidence';
import { CURRENT_CACHE_NAME, isTauriDesktopEnv } from '../utils/pwaLogic';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type DraftPersistenceState =
  | 'idle'
  | 'saving'
  | 'saved'
  | 'error'
  | 'unavailable';

interface TopBarAndBannerProps {
  facts: CaseBasicFacts;
  activeMockCaseLabel?: string;
  errorCount: number;
  warningCount: number;
  evidenceCount: number;
  totalBytes: number;
  isWorkspaceEmpty: boolean;
  validationTriggered: boolean;
  persistenceState: DraftPersistenceState;
  lastSavedTimeText: string | null;
  persistenceErrorText: string | null;
  restoredDraftNotice: string | null;
  integrityWarningNotice: string | null;
  clipboardToastText: string | null;
  onDismissRestoredNotice: () => void;
  onDismissIntegrityWarning: () => void;
  onDismissPersistenceError: () => void;
  onLoadCaseOne: () => void;
  onLoadCaseTwo: () => void;
  onClearWorkspace: () => void;
}

export const TopBarAndBanner: React.FC<TopBarAndBannerProps> = ({
  facts,
  activeMockCaseLabel,
  errorCount,
  warningCount,
  evidenceCount,
  totalBytes,
  isWorkspaceEmpty,
  validationTriggered,
  persistenceState,
  lastSavedTimeText,
  persistenceErrorText,
  restoredDraftNotice,
  integrityWarningNotice,
  clipboardToastText,
  onDismissRestoredNotice,
  onDismissIntegrityWarning,
  onDismissPersistenceError,
  onLoadCaseOne,
  onLoadCaseTwo,
  onClearWorkspace,
}) => {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  // 修复 4：诚实核验离线缓存是否真正就绪（初始严格为 false）
  const [isOfflineCacheReady, setIsOfflineCacheReady] = useState(false);
  const [showInstallGuideModal, setShowInstallGuideModal] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [confirmClearModalOpen, setConfirmClearModalOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  // 修复 4：实际检查 serviceWorker active/controller 且 caches.has('evidence-organizer-v0.2.1') === true
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let cancelled = false;

    const verifyOfflineCacheReadiness = async () => {
      try {
        if (
          !('serviceWorker' in navigator) ||
          !('caches' in window) ||
          typeof window.caches?.has !== 'function'
        ) {
          if (!cancelled) setIsOfflineCacheReady(false);
          return;
        }

        const hasController = Boolean(navigator.serviceWorker.controller);
        let hasActiveWorker = hasController;

        if (!hasActiveWorker && typeof navigator.serviceWorker.getRegistration === 'function') {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg && reg.active) {
            hasActiveWorker = true;
          }
        }

        if (!hasActiveWorker) {
          if (!cancelled) setIsOfflineCacheReady(false);
          return;
        }

        const hasCacheBucket = await window.caches.has(CURRENT_CACHE_NAME);
        if (!cancelled) {
          setIsOfflineCacheReady(Boolean(hasCacheBucket));
        }
      } catch {
        if (!cancelled) {
          setIsOfflineCacheReady(false);
        }
      }
    };

    void verifyOfflineCacheReadiness();
    const timer = setTimeout(() => {
      void verifyOfflineCacheReadiness();
    }, 1200);

    const handleControllerChange = () => {
      void verifyOfflineCacheReadiness();
    };

    navigator.serviceWorker?.addEventListener?.(
      'controllerchange',
      handleControllerChange
    );

    return () => {
      cancelled = true;
      clearTimeout(timer);
      navigator.serviceWorker?.removeEventListener?.(
        'controllerchange',
        handleControllerChange
      );
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    const checkStandalone = () => {
      const navStandalone =
        (window.navigator as unknown as { standalone?: boolean }).standalone ===
        true;
      setIsStandalone(mediaQuery.matches || navStandalone);
    };
    checkStandalone();

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
    };

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', checkStandalone);
    }

    return () => {
      window.removeEventListener(
        'beforeinstallprompt',
        handleBeforeInstallPrompt
      );
      window.removeEventListener('appinstalled', handleAppInstalled);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (typeof mediaQuery.removeEventListener === 'function') {
        mediaQuery.removeEventListener('change', checkStandalone);
      }
    };
  }, []);

  // 点击外部或按 Escape 关闭【示例与工具 ▾】下拉菜单
  useEffect(() => {
    if (!toolsMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        setToolsMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setToolsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [toolsMenuOpen]);

  const handleInstallClick = async () => {
    setToolsMenuOpen(false);
    if (deferredPrompt) {
      try {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice.outcome === 'accepted') {
          setDeferredPrompt(null);
        }
      } catch {
        setShowInstallGuideModal(true);
      }
    } else {
      setShowInstallGuideModal(true);
    }
  };

  const isTauriDesktop = isTauriDesktopEnv(
    typeof window !== 'undefined'
      ? (window as unknown as {
          __TAURI_INTERNALS__?: unknown;
          __TAURI__?: unknown;
          location?: { protocol?: string; hostname?: string };
        })
      : undefined
  );

  // 计算步骤 01 必填项完成度 (共 3 项：caseId, platformAndDisputeType, coreFactsDescription)
  const completedRequiredFactsCount = [
    facts.caseId.trim().length > 0,
    facts.platformAndDisputeType.trim().length > 0,
    facts.coreFactsDescription.trim().length > 0,
  ].filter(Boolean).length;

  const totalSizeMb = (totalBytes / (1024 * 1024)).toFixed(1);

  return (
    <>
      {/* 唯一固定顶栏：严格限制为单行紧凑 56px (h-14)，绝不包含任何多行横幅或步骤卡片 */}
      <header
        id="sticky-top-navbar"
        className="sticky top-0 z-30 h-14 bg-[#0F2942] text-white border-b border-slate-800 shadow-xs"
      >
        <div className="max-w-[1440px] h-full mx-auto px-4 sm:px-6 flex items-center justify-between gap-3">
          {/* 左侧：简洁品牌图标 + 产品名称 + 胶囊版本号 V0.2.2 */}
          <a
            href="#top"
            className="inline-flex items-center gap-2.5 text-white hover:opacity-95 transition-opacity min-w-0 shrink-0"
          >
            <span className="w-8 h-8 rounded-lg bg-[#1E3A8A] border border-blue-400/40 flex items-center justify-center shrink-0">
              <svg
                className="w-4 h-4 text-blue-100"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
                <path d="m9 13 2 2 4-4" />
              </svg>
            </span>
            <span className="text-sm sm:text-base font-semibold tracking-tight truncate">
              电商售后举证资料整理器
            </span>
            <span className="px-2 py-0.5 text-xs font-mono font-medium bg-blue-500/25 text-blue-100 border border-blue-400/35 rounded-full shrink-0">
              V0.3.3
            </span>
          </a>

          {/* 中右侧状态区 + 右侧【示例与工具 ▾】收纳菜单 */}
          <div className="flex items-center gap-2.5 shrink-0">
            {/* 实时本地暂存状态徽章 */}
            <span
              className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md bg-slate-800/90 text-slate-200 border border-slate-700 whitespace-nowrap tabular-nums"
              title="本地自动暂存仅用于防止误刷新丢失草稿，受浏览器清理缓存影响，不代表永久备份，重要案件请及时导出 ZIP 归档。"
            >
              {persistenceState === 'saving' && (
                <>
                  <span className="w-2 h-2 rounded-full bg-blue-400 animate-pulse" />
                  <span>正在同步到本地暂存...</span>
                </>
              )}
              {persistenceState === 'saved' && lastSavedTimeText && (
                <>
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  <span>已暂存 {lastSavedTimeText}</span>
                </>
              )}
              {persistenceState === 'idle' && (
                <>
                  <span className="w-2 h-2 rounded-full bg-slate-400" />
                  <span>空白工作区</span>
                </>
              )}
              {(persistenceState === 'error' ||
                persistenceState === 'unavailable') && (
                <>
                  <span className="w-2 h-2 rounded-full bg-amber-400" />
                  <span className="text-amber-200">暂存受限（仅内存）</span>
                </>
              )}
            </span>

            {/* 修复 B & 修复 4：若为 Tauri 桌面环境则直接显示 Windows 桌面客户端状态徽章；否则诚实反映浏览器在线/离线缓存状态 */}
            {isTauriDesktop ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium bg-blue-950/80 text-blue-100 border border-blue-400/40 rounded-md whitespace-nowrap">
                <MonitorCheck className="w-3.5 h-3.5 text-blue-300" />
                <span>Windows 桌面客户端</span>
              </span>
            ) : (
              <>
                <span
                  className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border whitespace-nowrap ${
                    isOnline
                      ? 'bg-emerald-950/60 text-emerald-200 border-emerald-500/35'
                      : 'bg-amber-950/80 text-amber-200 border-amber-400/50'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      isOnline ? 'bg-emerald-400' : 'bg-amber-400'
                    }`}
                  />
                  <span>
                    {!isOnline
                      ? '离线运行中'
                      : isOfflineCacheReady
                      ? '在线（离线缓存已就绪）'
                      : '在线运行'}
                  </span>
                </span>

                {isStandalone && (
                  <span className="hidden lg:inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-blue-950/80 text-blue-200 border border-blue-400/35 rounded-md whitespace-nowrap">
                    <MonitorCheck className="w-3.5 h-3.5 text-blue-300" />
                    <span>独立桌面窗口</span>
                  </span>
                )}

                {!isStandalone && deferredPrompt && (
                  <button
                    type="button"
                    onClick={handleInstallClick}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>安装应用</span>
                  </button>
                )}
              </>
            )}

            {/* 右侧【示例与工具 ▾】下拉菜单（收纳次要操作，不再平铺一堆按钮） */}
            <div ref={menuContainerRef} className="relative">
              <button
                type="button"
                onClick={() => setToolsMenuOpen((prev) => !prev)}
                aria-expanded={toolsMenuOpen}
                aria-haspopup="menu"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 border border-slate-600 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <span>示例与工具</span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-300" />
              </button>

              {toolsMenuOpen && (
                <div
                  role="menu"
                  aria-label="示例与工具菜单"
                  className="absolute right-0 mt-2 w-72 bg-white text-slate-800 rounded-xl shadow-lg border border-slate-200 py-1.5 z-50"
                >
                  <div className="px-3 py-1.5 text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                    内置虚构测试案例演练
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsMenuOpen(false);
                      onLoadCaseOne();
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <div>
                      <div className="font-semibold text-slate-900">
                        加载案例一：完整正常纠纷（虚构测试）
                      </div>
                      <div className="text-[11px] text-slate-500">
                        3 份无冲突凭证 · 演示 0 错误通过态
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsMenuOpen(false);
                      onLoadCaseTwo();
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                  >
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <div>
                      <div className="font-semibold text-slate-900">
                        加载案例二：含重复与缺失项（虚构测试）
                      </div>
                      <div className="text-[11px] text-slate-500">
                        4 份异常凭证 · 演示哈希判重与防错拦截
                      </div>
                    </div>
                  </button>

                  <div className="my-1 border-t border-slate-100" />

                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleInstallClick}
                    className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                  >
                    <HelpCircle className="w-4 h-4 text-[#2563EB] shrink-0" />
                    <div>
                      <div className="font-semibold text-slate-900">
                        桌面快捷安装与离线运行指南
                      </div>
                      <div className="text-[11px] text-slate-500">
                        PWA 独立桌面窗口安装说明
                      </div>
                    </div>
                  </button>

                  <div className="my-1 border-t border-slate-100" />

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsMenuOpen(false);
                      if (isWorkspaceEmpty) {
                        onClearWorkspace();
                      } else {
                        setConfirmClearModalOpen(true);
                      }
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-medium text-red-600 hover:bg-red-50 flex items-center gap-2.5 cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4 text-red-600 shrink-0" />
                    <span>清空当前工作区...</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* 以下所有横幅与单行步骤导航条均位于 sticky 顶栏外部（随文档流自然上下滚动，绝不遮挡正文！） */}
      <div className="max-w-[1440px] w-full mx-auto px-4 sm:px-6 pt-4 space-y-3">
        {/* 温和合规说明与暂存免责声明条（随页面自然滚动） */}
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-2.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2 text-xs text-slate-600 shadow-2xs">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#2563EB] shrink-0" />
            <span>
              <strong className="font-semibold text-slate-800">
                纯本地离线整理工具：
              </strong>
              零外部网络上传，不自动编造事实，原始图片与视频保持 Byte-for-Byte 字节级无损一致。
            </span>
          </div>
          <div className="text-slate-500">
            本地自动暂存仅用于防止误刷新丢失草稿，受浏览器清理缓存影响，不代表永久备份，重要案件请及时导出 ZIP 归档。
          </div>
        </div>

        {/* 修复 1：恢复草稿时发现文件损坏/SHA-256 不匹配的醒目红色告警横幅 */}
        {integrityWarningNotice && (
          <div
            role="alert"
            className="bg-red-50 border border-red-300 rounded-xl px-4 py-3 flex items-start justify-between gap-3 text-xs text-red-900"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-red-950">
                  本地暂存草稿恢复完整性告警
                </div>
                <p className="mt-0.5 text-red-800">{integrityWarningNotice}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onDismissIntegrityWarning}
              aria-label="关闭完整性告警提示"
              className="p-1 text-red-700 hover:text-red-950 hover:bg-red-100 rounded cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* 启动自动恢复温和提示条 */}
        {restoredDraftNotice && (
          <div className="bg-blue-50/90 border border-blue-200 rounded-xl px-4 py-2.5 flex items-center justify-between gap-4 text-xs text-blue-950">
            <div className="flex items-center gap-2 font-medium">
              <Info className="w-4 h-4 text-[#2563EB] shrink-0" />
              <span>{restoredDraftNotice}</span>
            </div>
            <button
              type="button"
              onClick={onDismissRestoredNotice}
              aria-label="关闭草稿恢复提示"
              className="p-1 text-blue-700 hover:text-blue-950 hover:bg-blue-100 rounded cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Ctrl+V 剪贴板粘贴成功即时反馈条 */}
        {clipboardToastText && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2 flex items-center gap-2 text-xs font-medium text-emerald-900">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{clipboardToastText}</span>
          </div>
        )}

        {/* IndexedDB 存储空间不足或不可用告警横幅 */}
        {persistenceErrorText && (
          <div
            role="alert"
            className="bg-amber-50 border border-amber-300 rounded-xl px-4 py-2.5 flex items-center justify-between gap-4 text-xs text-amber-950"
          >
            <div className="flex items-center gap-2 font-medium">
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0" />
              <span>{persistenceErrorText}</span>
            </div>
            <button
              type="button"
              onClick={onDismissPersistenceError}
              aria-label="关闭存储告警提示"
              className="p-1 text-amber-800 hover:text-amber-950 hover:bg-amber-100 rounded cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* 虚构测试样本提示横幅 */}
        {activeMockCaseLabel && (
          <div className="bg-indigo-50/90 border border-indigo-200 rounded-xl px-4 py-2 flex items-center justify-between gap-4 text-xs text-indigo-950">
            <div className="flex items-center gap-2 font-medium">
              <FlaskConical className="w-4 h-4 text-indigo-700 shrink-0" />
              <span>
                当前为虚构测试样本（{activeMockCaseLabel}
                ），仅供离线防错校验与归档演练，请勿作为真实案件提交。
              </span>
            </div>
          </div>
        )}

        {/* 单行紧凑步骤导航条（Step Workflow Bar，非 sticky，随页面自然滚动） */}
        <nav
          aria-label="工作流步骤导航"
          className="bg-white border border-slate-200 rounded-xl px-5 py-3 shadow-xs flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex flex-wrap items-center gap-2 sm:gap-4 text-sm">
            {/* 步骤 1 */}
            <a
              href="#section-facts"
              className="inline-flex items-center gap-2 text-slate-800 hover:text-[#2563EB] transition-colors font-medium"
            >
              <span className="font-semibold text-slate-900">
                ① 案件基本事实
              </span>
              <span
                className={`px-2 py-0.5 text-xs font-mono rounded-md border ${
                  completedRequiredFactsCount === 3
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-slate-100 text-slate-600 border-slate-200'
                }`}
              >
                {completedRequiredFactsCount}/3 已填
              </span>
            </a>

            <ArrowRight
              className="w-4 h-4 text-slate-300 shrink-0 hidden sm:block"
              aria-hidden="true"
            />

            {/* 步骤 2 */}
            <a
              href="#section-evidence"
              className="inline-flex items-center gap-2 text-slate-800 hover:text-[#2563EB] transition-colors font-medium"
            >
              <span className="font-semibold text-slate-900">
                ② 举证凭证与时间线
              </span>
              <span className="px-2 py-0.5 text-xs font-mono rounded-md bg-slate-100 text-slate-700 border border-slate-200 tabular-nums">
                {evidenceCount} 份凭证 · {totalSizeMb} MB
              </span>
            </a>

            <ArrowRight
              className="w-4 h-4 text-slate-300 shrink-0 hidden sm:block"
              aria-hidden="true"
            />

            {/* 步骤 3 */}
            <a
              href="#section-export"
              className="inline-flex items-center gap-2 text-slate-800 hover:text-[#2563EB] transition-colors font-medium"
            >
              <span className="font-semibold text-slate-900">
                ③ 完整性核验与导出
              </span>
              {isWorkspaceEmpty && !validationTriggered ? (
                <span className="px-2 py-0.5 text-xs font-medium rounded-md bg-slate-100 text-slate-600 border border-slate-200">
                  准备就绪
                </span>
              ) : errorCount === 0 && warningCount === 0 ? (
                <span className="px-2 py-0.5 text-xs font-medium rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200">
                  全部通过
                </span>
              ) : errorCount > 0 ? (
                <span className="px-2 py-0.5 text-xs font-medium rounded-md bg-red-50 text-red-700 border border-red-200">
                  {errorCount} 项阻断 · {warningCount} 项提醒
                </span>
              ) : (
                <span className="px-2 py-0.5 text-xs font-medium rounded-md bg-amber-50 text-amber-700 border border-amber-200">
                  {warningCount} 项待补全
                </span>
              )}
            </a>
          </div>

          <div className="text-xs text-slate-500 hidden xl:block">
            支持拖拽原图或直接按 Ctrl+V 粘贴剪贴板截图
          </div>
        </nav>
      </div>

      {/* 清空工作区二次确认弹窗 */}
      {confirmClearModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-clear-confirm-title"
          className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4"
          onClick={() => setConfirmClearModalOpen(false)}
        >
          <div
            className="bg-white rounded-xl max-w-md w-full p-5 shadow-xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-200">
              <h3
                id="modal-clear-confirm-title"
                className="text-base font-semibold text-slate-900"
              >
                确认清空当前工作区？
              </h3>
              <button
                type="button"
                onClick={() => setConfirmClearModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-sm text-slate-600 leading-relaxed">
              清空操作将移除当前已录入的案件事实与全部 {evidenceCount}{' '}
              份凭证，并同步擦除浏览器本地暂存草稿。此操作不可撤销。
            </p>
            <div className="mt-5 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmClearModalOpen(false)}
                className="px-3.5 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmClearModalOpen(false);
                  onClearWorkspace();
                }}
                className="px-3.5 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors cursor-pointer"
              >
                确认清空
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 桌面安装与离线指南弹窗 */}
      {showInstallGuideModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-pwa-guide-title"
          className="fixed inset-0 z-50 bg-slate-900/65 flex items-center justify-center p-4"
          onClick={() => setShowInstallGuideModal(false)}
        >
          <div
            className="bg-white rounded-xl max-w-xl w-full p-5 shadow-xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-4 pb-3 mb-4 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <MonitorCheck className="w-5 h-5 text-[#2563EB]" />
                <h3
                  id="modal-pwa-guide-title"
                  className="text-base font-semibold text-slate-900"
                >
                  桌面快捷安装与离线独立运行指南
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowInstallGuideModal(false)}
                aria-label="关闭桌面安装指南弹窗"
                className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 text-sm text-slate-700 leading-relaxed">
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                <h4 className="font-semibold text-slate-900 mb-1">
                  1. PWA 桌面应用与传统 EXE 安装包的区别
                </h4>
                <p className="text-xs text-slate-600 leading-relaxed">
                  本应用采用标准渐进式 Web 应用（PWA）技术，无需下载百兆安装包，直接通过
                  Chrome 或 Edge 安装为<strong>独立桌面窗口</strong>与桌面快捷图标，首次加载完成后即可断网离线使用。
                </p>
              </div>

              <div className="bg-amber-50/80 border border-amber-200 rounded-lg p-3.5">
                <h4 className="font-semibold text-amber-950 mb-1">
                  2. 为什么在 AI Studio 预览框内不能直接点安装？
                </h4>
                <p className="text-xs text-amber-900 leading-relaxed">
                  云端预览运行在跨域沙箱 <code className="font-mono">iframe</code>{' '}
                  中，需在本地执行以下命令后访问{' '}
                  <code className="font-mono font-semibold">
                    http://localhost:4173
                  </code>{' '}
                  或部署至 HTTPS 站点：
                </p>
                <pre className="mt-2 bg-slate-900 text-slate-100 p-2.5 rounded-md font-mono text-xs overflow-x-auto">
                  npm run build && npm run preview
                </pre>
              </div>

              <div className="bg-blue-50/70 border border-blue-200 rounded-lg p-3.5">
                <h4 className="font-semibold text-slate-900 mb-1">
                  3. 浏览器手动安装分步步骤
                </h4>
                <ol className="list-decimal pl-5 space-y-1 text-xs text-slate-700">
                  <li>
                    在 Chrome / Edge 地址栏右侧点击<strong>“安装应用”</strong>图标（或菜单{' '}
                    <strong>⋯ → 应用 → 将此站点作为应用安装</strong>）。
                  </li>
                  <li>
                    勾选“创建桌面快捷方式”并确认，即可从桌面直接启动独立窗口。
                  </li>
                </ol>
              </div>
            </div>

            <div className="mt-5 pt-3 border-t border-slate-200 flex justify-end">
              <button
                type="button"
                onClick={() => setShowInstallGuideModal(false)}
                className="px-4 py-2 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors cursor-pointer"
              >
                我已了解
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
