import React, { useState } from 'react';
import {
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  FileArchive,
  Clock,
  Table2,
  FileText,
  Hash,
  ArrowUpDown,
  FolderArchive,
  X,
  LocateFixed,
  ClipboardCheck,
} from 'lucide-react';
import {
  CaseBasicFacts,
  EvidenceItem,
  ValidationIssue,
  ValidationResult,
} from '../types/evidence';
import {
  buildChronologicalTimeline,
  evaluateExportGate,
  formatDisplaySha256,
  formatDisplayTimestamp,
  formatExactBytes,
  formatStrictField,
  parseTimestampMs,
} from '../utils/validator';
import { generateArchiveDocuments } from '../utils/cryptoAndZip';

interface ValidationAndExportPanelProps {
  facts: CaseBasicFacts;
  items: EvidenceItem[];
  validation: ValidationResult;
  archiveNameMap: Map<string, string>;
  isWorkspaceEmpty: boolean;
  validationTriggered: boolean;
  onTriggerValidation: () => void;
  onLocateIssue: (targetSelector: string) => void;
  isExporting: boolean;
  lastExportMessage: string | null;
  exportErrorMessage: string | null;
  onDismissExportError: () => void;
  onRenumberAll: () => void;
  onSortByTimestamp: () => void;
  onExecuteZipExport: () => Promise<void>;
  confirmModalOpen: boolean;
  setConfirmModalOpen: (open: boolean) => void;
}

type PreviewTab = 'timeline' | 'indexTable' | 'catalogRaw';

function resolveIssueTargetSelector(issue: ValidationIssue): string {
  switch (issue.code) {
    case 'MISSING_CASE_ID':
      return '#input-case-id';
    case 'MISSING_DISPUTE_TYPE':
      return '#select-dispute-type';
    case 'MISSING_CORE_FACTS':
      return '#textarea-core-facts';
    case 'EMPTY_EVIDENCE_LIST':
      return '#section-evidence';
    case 'MISSING_EVIDENCE_TAG':
      if (issue.relatedEvidenceIds && issue.relatedEvidenceIds.length > 0) {
        return `#tag-${issue.relatedEvidenceIds[0]}`;
      }
      return '#section-evidence';
    default:
      if (issue.relatedEvidenceIds && issue.relatedEvidenceIds.length > 0) {
        return `#evidence-card-${issue.relatedEvidenceIds[0]}`;
      }
      return '#section-facts';
  }
}

export const ValidationAndExportPanel: React.FC<
  ValidationAndExportPanelProps
> = ({
  facts,
  items,
  validation,
  archiveNameMap,
  isWorkspaceEmpty,
  validationTriggered,
  onTriggerValidation,
  onLocateIssue,
  isExporting,
  lastExportMessage,
  exportErrorMessage,
  onDismissExportError,
  onRenumberAll,
  onSortByTimestamp,
  onExecuteZipExport,
  confirmModalOpen,
  setConfirmModalOpen,
}) => {
  const [activeTab, setActiveTab] = useState<PreviewTab>('timeline');

  const chronologicalItems = buildChronologicalTimeline(items);
  const { catalogTxtContent } = generateArchiveDocuments(
    facts,
    items,
    validation,
    archiveNameMap,
    '实时本地预览'
  );

  const exportGate = evaluateExportGate(validation, items.length);
  const showCalmReadyGuide = isWorkspaceEmpty && !validationTriggered;
  const missingDescriptionCount = items.filter(
    (item) => !item.description || item.description.trim() === ''
  ).length;
  const missingTagCount = items.filter(
    (item) => !item.evidenceTag || item.evidenceTag.trim() === ''
  ).length;

  const handleExportButtonClick = () => {
    onTriggerValidation();
    if (items.length === 0) {
      return;
    }
    if (exportGate.canExportDirectly) {
      void onExecuteZipExport();
    } else {
      setConfirmModalOpen(true);
    }
  };

  return (
    <div id="section-export" className="scroll-mt-20 space-y-6">
      {/* Module D: Deterministic Compliance & Error Checking + Primary Export CTA */}
      <section
        id="section-validation"
        aria-labelledby="heading-validation-panel"
        className="scroll-mt-20 bg-white border border-slate-200/90 rounded-xl p-6 shadow-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-4 mb-4 border-b border-slate-100">
          <div>
            <h2
              id="heading-validation-panel"
              className="text-base font-semibold text-slate-900"
            >
              03. 合规核验与无损资料包导出
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              基于确定性规则与 SHA-256 字节校验，自动生成四项式标准归档包。
            </p>
          </div>
          {!showCalmReadyGuide && (
            <div className="text-xs font-mono font-medium tabular-nums">
              {validation.isClean ? (
                <span className="text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-md">
                  ✓ 0 错误 · 0 警告
                </span>
              ) : (
                <span className="text-slate-700 bg-slate-100 px-2.5 py-1 rounded-md">
                  <strong className="text-red-600">
                    {validation.errors.length} 错误
                  </strong>
                  {' · '}
                  <strong className="text-amber-700">
                    {validation.warnings.length} 提醒
                  </strong>
                </span>
              )}
            </div>
          )}
        </div>

        {/* 状态 1：空白工作区未开始录入时，展示平和的《举证整理准备就绪》引导状态卡 */}
        {showCalmReadyGuide ? (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <ClipboardCheck className="w-4 h-4 text-[#2563EB] shrink-0" />
                <h3 className="text-sm font-semibold text-slate-900">
                  举证整理准备就绪
                </h3>
              </div>
              <button
                type="button"
                onClick={onTriggerValidation}
                className="text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] cursor-pointer"
              >
                立即检查必填项
              </button>
            </div>
            <ul className="mt-3 space-y-2 text-xs text-slate-600">
              <li className="flex items-center gap-2">
                <span className="text-slate-400 font-mono">○</span>
                <span>
                  填写左侧 3 项案件基本事实（编号、争议类型、事实说明）
                </span>
              </li>
              <li className="flex items-center gap-2">
                <span className="text-slate-400 font-mono">○</span>
                <span>
                  上传本地图片（≤20MB）或视频（≤200MB），并选择证据类型标签
                </span>
              </li>
              <li className="flex items-center gap-2">
                <span className="text-slate-400 font-mono">○</span>
                <span>
                  一键导出含 00_阅读说明、01_基本事实、02_证据目录与 03_证据材料/ 的无损 ZIP 包
                </span>
              </li>
            </ul>
          </div>
        ) : validation.isClean ? (
          /* 全部通过状态 */
          <div className="bg-emerald-50/80 border border-emerald-200 text-emerald-900 rounded-xl p-4 flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-emerald-950">
                全部核验通过（0 个错误，0 个警告）
              </p>
              <p className="text-xs text-emerald-800 mt-1 leading-relaxed">
                案件必填事实完整、全部 {items.length} 份凭证已设置证据标签、SHA-256 哈希无重复、编号唯一且时间线顺序正常，可直接导出无损 ZIP 资料包。
              </p>
            </div>
          </div>
        ) : (
          /* 状态 2：录入了数据或主动触发校验后，展示紧凑告警列表与一键【定位】按钮 */
          <div className="space-y-3">
            {validation.errors.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-red-800 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 text-red-600" />
                    <span>阻断性错误（{validation.errors.length} 项）</span>
                  </span>
                  {validation.errors.some(
                    (e) => e.code === 'DUPLICATE_EVIDENCE_CODE'
                  ) && (
                    <button
                      type="button"
                      onClick={onRenumberAll}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium text-red-800 bg-red-50 hover:bg-red-100 border border-red-200 rounded cursor-pointer"
                    >
                      <Hash className="w-3 h-3" />
                      <span>一键重编 001..N</span>
                    </button>
                  )}
                </div>

                <ul className="space-y-1.5">
                  {validation.errors.map((err) => {
                    const targetSelector = resolveIssueTargetSelector(err);
                    return (
                      <li
                        key={err.id}
                        className="bg-red-50/70 border border-red-200 text-red-900 rounded-lg px-3 py-2.5 text-xs flex items-start justify-between gap-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-red-900">
                            {err.title}
                          </div>
                          <p className="mt-0.5 text-red-800 leading-relaxed">
                            {err.message}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onLocateIssue(targetSelector)}
                          aria-label={`定位到 ${err.title}`}
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-red-800 bg-white hover:bg-red-100 border border-red-200 rounded-md shrink-0 cursor-pointer transition-colors"
                        >
                          <LocateFixed className="w-3 h-3" />
                          <span>定位</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {validation.warnings.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-amber-900 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                    <span>完整性提醒（{validation.warnings.length} 项）</span>
                  </span>
                  {validation.warnings.some(
                    (w) => w.code === 'TIMELINE_ORDER_INVERSION'
                  ) && (
                    <button
                      type="button"
                      onClick={onSortByTimestamp}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded cursor-pointer"
                    >
                      <ArrowUpDown className="w-3 h-3" />
                      <span>按时间自动升序</span>
                    </button>
                  )}
                </div>

                <ul className="space-y-1.5">
                  {validation.warnings.map((warn) => {
                    const targetSelector = resolveIssueTargetSelector(warn);
                    return (
                      <li
                        key={warn.id}
                        className="bg-amber-50/70 border border-amber-200 text-amber-900 rounded-lg px-3 py-2.5 text-xs flex items-start justify-between gap-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-amber-950">
                            {warn.title}
                          </div>
                          <p className="mt-0.5 text-amber-800 leading-relaxed">
                            {warn.message}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onLocateIssue(targetSelector)}
                          aria-label={`定位到 ${warn.title}`}
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-amber-900 bg-white hover:bg-amber-100 border border-amber-200 rounded-md shrink-0 cursor-pointer transition-colors"
                        >
                          <LocateFixed className="w-3 h-3" />
                          <span>定位</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* Prominent Export Primary CTA Area */}
        <div className="mt-5 pt-4 border-t border-slate-100">
          {items.length > 0 &&
            (missingDescriptionCount > 0 || missingTagCount > 0) && (
              <div className="mb-3 p-2.5 bg-amber-50/70 border border-amber-200 text-amber-900 rounded-lg text-xs leading-relaxed space-y-1">
                {missingTagCount > 0 && (
                  <div className="text-red-800 font-medium">
                    • 当前有 <strong>{missingTagCount}</strong> 份证据尚未选择“证据类型标签”（必填阻断项，补齐后方可导出 ZIP）。
                  </div>
                )}
                {missingDescriptionCount > 0 && (
                  <div>
                    • 当前有 <strong>{missingDescriptionCount}</strong> 份证据未填写文字说明（允许导出，目录中将标记为【未填写】）
                  </div>
                )}
              </div>
            )}

          {exportErrorMessage && (
            <div
              role="alert"
              className="mb-3 p-3 bg-red-50 border border-red-200 text-red-800 rounded-lg text-xs flex items-start justify-between gap-2"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <div>
                  <strong className="font-semibold">导出提示：</strong>
                  <span>{exportErrorMessage}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={onDismissExportError}
                aria-label="关闭导出错误提示"
                className="p-0.5 text-red-700 hover:text-red-950 rounded cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {lastExportMessage && (
            <div className="mb-3 p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg text-xs font-medium">
              {lastExportMessage}
            </div>
          )}

          <button
            type="button"
            onClick={handleExportButtonClick}
            disabled={isExporting || items.length === 0}
            className="w-full inline-flex items-center justify-center gap-2 bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-medium text-sm rounded-lg py-3 px-4 shadow-xs disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <FileArchive className="w-4 h-4" />
            <span>
              {isExporting
                ? '正在生成本地无损 ZIP 资料包...'
                : '打包导出无损举证资料包 (.ZIP)'}
            </span>
          </button>
          <p className="mt-2 text-center text-xs text-slate-500">
            内含 00_阅读说明.txt + 01_案件基本事实说明.txt + 02_证据目录.txt + 03_证据材料/
          </p>
          <p className="mt-1 text-center text-[11px] text-slate-400">
            流式直写模式（桌面端 / Chromium 另存为）支持最高 500MB；普通浏览器内存 Blob 降级模式建议单次导出 ≤ 200MB
          </p>
        </div>
      </section>

      {/* Module E: Segmented Tabs Preview (时间线视图 | 索引表 | 02_证据目录预览) */}
      <section
        id="section-timeline"
        aria-labelledby="heading-timeline-export"
        className="bg-white border border-slate-200/90 rounded-xl p-6 shadow-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 mb-4 border-b border-slate-100">
          <div>
            <h2
              id="heading-timeline-export"
              className="text-base font-semibold text-slate-900"
            >
              04. 归档目录实时预览
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              未填写字段严格显示为【未填写】，绝不编造事实。
            </p>
          </div>

          {/* 3段式分段控制器（Segmented Tabs） */}
          <div
            role="tablist"
            aria-label="预览模式切换"
            className="inline-flex items-center p-1 bg-slate-100 rounded-lg"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'timeline'}
              onClick={() => setActiveTab('timeline')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'timeline'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Clock className="w-3.5 h-3.5 text-[#2563EB]" />
              <span>时间线视图</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'indexTable'}
              onClick={() => setActiveTab('indexTable')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'indexTable'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Table2 className="w-3.5 h-3.5 text-[#2563EB]" />
              <span>证据清单</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'catalogRaw'}
              onClick={() => setActiveTab('catalogRaw')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'catalogRaw'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileText className="w-3.5 h-3.5 text-[#2563EB]" />
              <span>02_证据目录.txt</span>
            </button>
          </div>
        </div>

        {/* Case Basic Facts Summary Strip inside Preview */}
        <div className="mb-4 bg-slate-50/80 border border-slate-200/80 rounded-lg p-3.5 text-xs space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-700">
            <span>
              <strong className="text-slate-900">案例编号：</strong>
              <span className="font-mono font-medium">
                {formatStrictField(facts.caseId)}
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="text-slate-900">关联订单号：</strong>
              <span className="font-mono tabular-nums">
                {formatStrictField(facts.orderId)}
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="text-slate-900">争议类型：</strong>
              <span>{formatStrictField(facts.platformAndDisputeType)}</span>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="text-slate-900">争议金额：</strong>
              <span className="font-mono tabular-nums">
                {formatStrictField(facts.disputeAmount)}
              </span>
            </span>
          </div>
          <div className="text-slate-700 leading-relaxed pt-1 border-t border-slate-200/70">
            <strong className="text-slate-900">案件核心事实说明：</strong>
            <span>{formatStrictField(facts.coreFactsDescription)}</span>
          </div>
          <div className="text-slate-700 leading-relaxed">
            <strong className="text-slate-900">我方诉求说明：</strong>
            <span>{formatStrictField(facts.claimDemand)}</span>
          </div>
        </div>

        {/* Tab 1: Chronological Fact Timeline View */}
        {activeTab === 'timeline' && (
          <div className="space-y-2.5">
            {chronologicalItems.length === 0 ? (
              <div className="text-xs text-slate-500 text-center py-6 bg-slate-50/60 rounded-lg border border-slate-200/80">
                上传图片或视频凭证后将在此实时串联“事实时间线 + 证据类型标签 + 证明说明”。
              </div>
            ) : (
              <ol className="space-y-2.5">
                {chronologicalItems.map((item, idx) => {
                  const archiveFile =
                    archiveNameMap.get(item.id) || item.originalFileName;
                  const isTimeMissingOrInvalid =
                    !item.timestamp.trim() ||
                    parseTimestampMs(item.timestamp) === null;
                  const shortHashDisplay = formatDisplaySha256(
                    item.sha256Short,
                    item.isHashFallback
                  );
                  const effectiveTag =
                    item.evidenceTag && item.evidenceTag.trim() !== ''
                      ? item.evidenceTag.trim()
                      : '【未分类】';

                  return (
                    <li
                      key={item.id}
                      className="border border-slate-200 rounded-lg p-3 bg-white hover:bg-slate-50/50 transition-colors"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs pb-1.5 mb-1.5 border-b border-slate-100">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-semibold text-[#2563EB]">
                            [{formatStrictField(item.evidenceCode)}]
                          </span>
                          <span className="px-1.5 py-0.5 text-[11px] font-medium bg-blue-50 text-blue-800 border border-blue-200 rounded">
                            {effectiveTag}
                          </span>
                          <span className="font-medium text-slate-900">
                            {formatStrictField(item.title)}
                          </span>
                        </div>
                        <span
                          className={`font-mono text-[11px] ${
                            isTimeMissingOrInvalid
                              ? 'text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded'
                              : 'text-slate-500'
                          }`}
                        >
                          #{idx + 1} · {formatDisplayTimestamp(item.timestamp)}
                        </span>
                      </div>

                      <div className="text-xs text-slate-700 leading-relaxed">
                        {formatStrictField(item.description)}
                      </div>
                      <div className="mt-1.5 text-[11px] font-mono text-slate-400 flex flex-wrap items-center gap-x-2">
                        <span>03_证据材料/{archiveFile}</span>
                        <span>·</span>
                        <span>SHA-256: {shortHashDisplay}</span>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        )}

        {/* Tab 2: Evidence Index Table View */}
        {activeTab === 'indexTable' && (
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-700 font-semibold">
                  <th className="py-2.5 px-3 whitespace-nowrap">编号</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">
                    类型标签 / 名称
                  </th>
                  <th className="py-2.5 px-3 whitespace-nowrap">发生时间</th>
                  <th className="py-2.5 px-3">文字说明</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">
                    大小 / SHA-256
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {items.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="py-6 text-center text-slate-500"
                    >
                      暂无凭证数据
                    </td>
                  </tr>
                ) : (
                  items.map((item) => {
                    const shortHashDisplay = formatDisplaySha256(
                      item.sha256Short,
                      item.isHashFallback
                    );
                    const effectiveTag =
                      item.evidenceTag && item.evidenceTag.trim() !== ''
                        ? item.evidenceTag.trim()
                        : '【未分类】';
                    return (
                      <tr key={item.id} className="hover:bg-slate-50">
                        <td className="py-2 px-3 font-mono font-semibold text-[#2563EB] whitespace-nowrap">
                          {formatStrictField(item.evidenceCode)}
                        </td>
                        <td className="py-2 px-3 font-medium text-slate-900">
                          <div>{effectiveTag}</div>
                          <div className="text-[11px] text-slate-500 font-normal">
                            {formatStrictField(item.title)}
                          </div>
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                          {formatDisplayTimestamp(item.timestamp)}
                        </td>
                        <td className="py-2 px-3 text-slate-700 max-w-xs">
                          {formatStrictField(item.description)}
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px] text-right tabular-nums whitespace-nowrap">
                          <div>{formatExactBytes(item.byteSize)}</div>
                          <div className="text-slate-500">
                            {shortHashDisplay}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Tab 3: Raw 02_证据目录.txt Preview */}
        {activeTab === 'catalogRaw' && (
          <div>
            <pre className="bg-slate-900 text-slate-100 p-4 rounded-lg text-xs font-mono overflow-x-auto max-h-96 leading-relaxed">
              {catalogTxtContent}
            </pre>
          </div>
        )}

        {/* Compact Archive Structure Footer */}
        <div className="mt-4 pt-3 border-t border-slate-100 flex items-center gap-2 text-xs text-slate-500">
          <FolderArchive className="w-4 h-4 text-slate-400 shrink-0" />
          <span>
            ZIP 包结构：00_阅读说明.txt + 01_案件基本事实说明.txt + 02_证据目录.txt + 03_证据材料/ ({items.length} 份)
          </span>
        </div>
      </section>

      {/* Modal when Exporting with Blocking Errors vs Warning-Only Confirmation */}
      {confirmModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-export-confirm-title"
          className="fixed inset-0 z-50 bg-slate-900/75 flex items-center justify-center p-4"
          onClick={() => setConfirmModalOpen(false)}
        >
          <div
            className="bg-white rounded-xl max-w-xl w-full p-5 shadow-xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            {exportGate.isStrictlyBlocked ? (
              /* 分支 1：存在阻断性错误（hasBlockingErrors === true）——严格拦截，绝不渲染【知情并继续导出 ZIP】按钮 */
              <>
                <div className="flex items-center justify-between gap-4 pb-3 mb-3 border-b border-slate-200">
                  <div className="flex items-center gap-2 text-red-700">
                    <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />
                    <h3
                      id="modal-export-confirm-title"
                      className="text-base font-semibold text-slate-900"
                    >
                      ⛔ 存在阻断性错误 — 需修正后方可导出
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setConfirmModalOpen(false)}
                    aria-label="关闭导出阻断弹窗"
                    className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100 cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="text-xs text-slate-700 space-y-3 max-h-[55vh] overflow-y-auto pr-1">
                  <p className="leading-relaxed">
                    当前工作区存在{' '}
                    <strong className="text-red-600">
                      {validation.errors.length} 个阻断性错误
                    </strong>
                    （如未选择证据类型标签、案件核心必填项缺失、重复 SHA-256 文件、重复证据编号或暂存恢复文件损坏）。为保障归档证据链合法有效，请先修正以下阻断项后再执行导出：
                  </p>

                  <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg p-3 space-y-1.5">
                    <div className="font-semibold text-red-900">
                      待修正的阻断性错误（{validation.errors.length} 项）：
                    </div>
                    {validation.errors.map((err) => (
                      <div key={err.id} className="text-red-800">
                        • <strong>{err.title}</strong>：{err.message}
                      </div>
                    ))}
                  </div>

                  {validation.warnings.length > 0 && (
                    <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg p-3 space-y-1">
                      <div className="font-semibold text-amber-900">
                        同时存在完整性提醒（{validation.warnings.length} 项，非阻断）：
                      </div>
                      {validation.warnings.map((warn) => (
                        <div key={warn.id} className="text-amber-800">
                          • {warn.title}：{warn.message}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="mt-5 pt-3 border-t border-slate-200 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmModalOpen(false);
                      if (validation.errors.length > 0) {
                        onLocateIssue(
                          resolveIssueTargetSelector(validation.errors[0])
                        );
                      }
                    }}
                    className="px-4 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors cursor-pointer"
                  >
                    返回定位并修正错误
                  </button>
                </div>
              </>
            ) : (
              /* 分支 2：0 个阻断性错误，仅存在完整性提醒（warnings.length > 0）——允许用户知情确认后继续导出 */
              <>
                <div className="flex items-center justify-between gap-4 pb-3 mb-3 border-b border-slate-200">
                  <div className="flex items-center gap-2 text-amber-800">
                    <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                    <h3
                      id="modal-export-confirm-title"
                      className="text-base font-semibold text-slate-900"
                    >
                      存在完整性提醒项 — 导出前核对确认
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setConfirmModalOpen(false)}
                    aria-label="关闭导出确认弹窗"
                    className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100 cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="text-xs text-slate-700 space-y-3 max-h-[55vh] overflow-y-auto pr-1">
                  <p className="leading-relaxed">
                    当前工作区已通过全部阻断性校验（0 个阻断错误），但存在{' '}
                    <strong className="text-amber-700">
                      {validation.warnings.length} 个完整性提醒
                    </strong>
                    。如您选择继续导出：
                  </p>
                  <ul className="list-disc pl-5 space-y-1 text-slate-600">
                    <li>
                      所有未填写的选填字段将在 01_案件基本事实说明.txt 与 02_证据目录.txt 中如实记录为{' '}
                      <strong className="text-slate-900">【未填写】</strong>；
                    </li>
                    <li>
                      上述完整性提醒将如实写入归档核对摘要。
                    </li>
                  </ul>

                  {validation.warnings.length > 0 && (
                    <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg p-3 space-y-1">
                      <div className="font-semibold text-amber-900">
                        完整性提醒（{validation.warnings.length} 项）：
                      </div>
                      {missingDescriptionCount > 0 && (
                        <div className="font-semibold text-amber-950">
                          • 当前有 {missingDescriptionCount} 份证据未填写文字说明（允许导出，目录中将标记为【未填写】）
                        </div>
                      )}
                      {validation.warnings.map((warn) => (
                        <div key={warn.id} className="text-amber-800">
                          • {warn.title}：{warn.message}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="mt-5 pt-3 border-t border-slate-200 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setConfirmModalOpen(false)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
                  >
                    返回修改补充
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmModalOpen(false);
                      void onExecuteZipExport();
                    }}
                    className="px-4 py-2 text-xs font-medium text-white bg-amber-700 hover:bg-amber-800 rounded-lg transition-colors cursor-pointer"
                  >
                    知情并继续导出 ZIP
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
