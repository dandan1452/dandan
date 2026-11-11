import React, { useEffect, useState } from 'react';
import { HelpCircle, Info, X } from 'lucide-react';
import {
  CaseBasicFacts,
  DISPUTE_TYPE_PRESETS,
} from '../types/evidence';
import {
  isShortageOrQuantityDispute,
  SHORTAGE_DISPUTE_HINT_STORAGE_KEY,
  SHORTAGE_EVIDENCE_DISCLAIMER_TEXT,
  SHORTAGE_EVIDENCE_HINT_TEXT,
  shouldShowShortageEvidenceHint,
} from '../utils/validator';

interface CaseBasicFactsFormProps {
  facts: CaseBasicFacts;
  validationTriggered: boolean;
  onChange: (updated: CaseBasicFacts) => void;
}

function readInitialHintDismissed(): boolean {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return (
        window.localStorage.getItem(SHORTAGE_DISPUTE_HINT_STORAGE_KEY) ===
        'true'
      );
    }
  } catch {
    // ignore storage errors
  }
  return false;
}

export const CaseBasicFactsForm: React.FC<CaseBasicFactsFormProps> = ({
  facts,
  validationTriggered,
  onChange,
}) => {
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [isShortageHintDismissed, setIsShortageHintDismissed] = useState<boolean>(
    () => readInitialHintDismissed()
  );

  // 当工作区被重置为空白且未触发校验时，清除 touched 状态，保持开屏零红框
  useEffect(() => {
    const isAllEmpty =
      !facts.caseId.trim() &&
      !facts.orderId.trim() &&
      !facts.platformAndDisputeType.trim() &&
      !facts.disputeAmount.trim() &&
      !facts.coreFactsDescription.trim() &&
      !facts.claimDemand.trim();
    if (isAllEmpty && !validationTriggered) {
      setTouched({});
    }
  }, [facts, validationTriggered]);

  const handleFieldChange = (field: keyof CaseBasicFacts, value: string) => {
    onChange({
      ...facts,
      [field]: value,
    });
  };

  const handleBlur = (field: keyof CaseBasicFacts) => {
    setTouched((prev) => ({ ...prev, [field]: true }));
  };

  const handleDismissShortageHint = () => {
    setIsShortageHintDismissed(true);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(SHORTAGE_DISPUTE_HINT_STORAGE_KEY, 'true');
      }
    } catch {
      // ignore storage errors
    }
  };

  const handleReopenShortageHint = () => {
    setIsShortageHintDismissed(false);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem(SHORTAGE_DISPUTE_HINT_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  };

  const isCaseIdEmpty = !facts.caseId.trim();
  const isDisputeTypeEmpty = !facts.platformAndDisputeType.trim();
  const isCoreFactsEmpty = !facts.coreFactsDescription.trim();

  const showCaseIdError =
    isCaseIdEmpty && (Boolean(touched.caseId) || validationTriggered);
  const showDisputeTypeError =
    isDisputeTypeEmpty &&
    (Boolean(touched.platformAndDisputeType) || validationTriggered);
  const showCoreFactsError =
    isCoreFactsEmpty &&
    (Boolean(touched.coreFactsDescription) || validationTriggered);

  const selectValue =
    facts.platformAndDisputeType === ''
      ? ''
      : (DISPUTE_TYPE_PRESETS as readonly string[]).includes(
          facts.platformAndDisputeType
        )
      ? facts.platformAndDisputeType
      : '__CUSTOM__';

  const matchesShortageDispute = isShortageOrQuantityDispute(
    facts.platformAndDisputeType
  );
  const showShortageHintCard = shouldShowShortageEvidenceHint(
    facts.platformAndDisputeType,
    isShortageHintDismissed
  );

  return (
    <section
      id="section-facts"
      aria-labelledby="heading-basic-facts"
      className="scroll-mt-20 bg-white border border-slate-200/90 rounded-xl p-6 shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-4 mb-5 border-b border-slate-100">
        <div>
          <h2
            id="heading-basic-facts"
            className="text-base font-semibold text-slate-900"
          >
            01. 案件基本事实录入
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            录入纠纷基础信息与客观经过。未填写的选填项在导出目录中将如实标记为【未填写】。
          </p>
        </div>
        <span className="text-xs text-slate-500">
          带 <span className="text-red-600 font-semibold">*</span> 为必填项
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-x-5 gap-y-4">
        {/* 第 1 行左：案例/内部记录编号（必填） */}
        <div>
          <label
            htmlFor="input-case-id"
            className="block text-sm font-medium text-slate-700 mb-1.5"
          >
            案例/内部记录编号 <span className="text-red-600">*</span>
          </label>
          <input
            id="input-case-id"
            type="text"
            value={facts.caseId}
            onBlur={() => handleBlur('caseId')}
            onChange={(e) => handleFieldChange('caseId', e.target.value)}
            placeholder="如：案件-202605-001"
            className={`w-full px-3.5 py-2 text-sm text-slate-900 font-mono rounded-lg border transition-colors focus:outline-none focus:ring-2 ${
              showCaseIdError
                ? 'border-red-300 bg-red-50/20 focus:border-red-500 focus:ring-red-500/15'
                : 'border-slate-300 bg-white focus:border-[#2563EB] focus:ring-blue-500/15'
            }`}
          />
          {showCaseIdError && (
            <p className="mt-1 text-xs text-red-600">
              请填写案例/内部记录编号
            </p>
          )}
        </div>

        {/* 第 1 行右：关联订单号（选填，纯文本展示，禁用科学计数法） */}
        <div>
          <label
            htmlFor="input-order-id"
            className="block text-sm font-medium text-slate-700 mb-1.5"
          >
            关联订单号{' '}
            <span className="text-xs font-normal text-slate-400">
              （选填，纯文本存储）
            </span>
          </label>
          <input
            id="input-order-id"
            type="text"
            inputMode="text"
            value={facts.orderId}
            onChange={(e) => handleFieldChange('orderId', e.target.value)}
            placeholder="如：8901234567890123"
            className="w-full px-3.5 py-2 text-sm text-slate-900 font-mono tabular-nums rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-[#2563EB] focus:ring-2 focus:ring-blue-500/15 transition-colors"
          />
        </div>

        {/* 第 2 行左：涉及平台与争议类型（必填） */}
        <div>
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <label
              htmlFor="select-dispute-type"
              className="block text-sm font-medium text-slate-700"
            >
              涉及平台与争议类型 <span className="text-red-600">*</span>
            </label>
            {matchesShortageDispute && isShortageHintDismissed && (
              <button
                type="button"
                id="btn-reopen-shortage-hint"
                onClick={handleReopenShortageHint}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] cursor-pointer"
              >
                <HelpCircle className="w-3.5 h-3.5" />
                <span>查看举证建议</span>
              </button>
            )}
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <select
              id="select-dispute-type"
              aria-label="快速选择争议类型预设"
              value={selectValue}
              onBlur={() => handleBlur('platformAndDisputeType')}
              onChange={(e) => {
                const val = e.target.value;
                if (val === '') {
                  handleFieldChange('platformAndDisputeType', '');
                } else if (val !== '__CUSTOM__') {
                  handleFieldChange('platformAndDisputeType', val);
                }
              }}
              className={`sm:w-44 shrink-0 px-3 py-2 text-sm text-slate-900 rounded-lg border transition-colors focus:outline-none focus:ring-2 ${
                showDisputeTypeError
                  ? 'border-red-300 bg-red-50/20 focus:border-red-500 focus:ring-red-500/15'
                  : 'border-slate-300 bg-slate-50/70 focus:border-[#2563EB] focus:ring-blue-500/15'
              }`}
            >
              <option value="">选择预设类型...</option>
              {DISPUTE_TYPE_PRESETS.map((preset) => (
                <option key={preset} value={preset}>
                  {preset}
                </option>
              ))}
              <option value="__CUSTOM__">自定义输入...</option>
            </select>

            <input
              id="input-dispute-type-custom"
              type="text"
              aria-label="涉及平台与争议类型文本输入"
              value={facts.platformAndDisputeType}
              onBlur={() => handleBlur('platformAndDisputeType')}
              onChange={(e) =>
                handleFieldChange('platformAndDisputeType', e.target.value)
              }
              placeholder="或直接输入，如：淘宝-少件争议 / 商品数量不符"
              className={`flex-1 min-w-0 px-3.5 py-2 text-sm text-slate-900 rounded-lg border transition-colors focus:outline-none focus:ring-2 ${
                showDisputeTypeError
                  ? 'border-red-300 bg-red-50/20 focus:border-red-500 focus:ring-red-500/15'
                  : 'border-slate-300 bg-white focus:border-[#2563EB] focus:ring-blue-500/15'
              }`}
            />
          </div>
          {showDisputeTypeError && (
            <p className="mt-1 text-xs text-red-600">
              请选择或输入涉及平台与争议类型
            </p>
          )}
        </div>

        {/* 第 2 行右：争议金额（元）（选填） */}
        <div>
          <label
            htmlFor="input-dispute-amount"
            className="block text-sm font-medium text-slate-700 mb-1.5"
          >
            争议金额（元）{' '}
            <span className="text-xs font-normal text-slate-400">（选填）</span>
          </label>
          <input
            id="input-dispute-amount"
            type="text"
            value={facts.disputeAmount}
            onChange={(e) => handleFieldChange('disputeAmount', e.target.value)}
            placeholder="如：1299.00 或 368.00元（含运费12元）"
            className="w-full px-3.5 py-2 text-sm text-slate-900 font-mono tabular-nums rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-[#2563EB] focus:ring-2 focus:ring-blue-500/15 transition-colors"
          />
        </div>

        {/* V0.3.0 任务 3：“少件/数量争议”轻量举证建议提示卡（按需显示，支持关闭与“不再提示”） */}
        {showShortageHintCard && (
          <div
            id="shortage-evidence-hint-card"
            role="note"
            aria-label="少件或数量争议举证参考建议"
            className="md:col-span-2 bg-blue-50/70 border border-blue-200 rounded-lg p-3.5 text-xs text-slate-700 flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2.5">
              <Info className="w-4 h-4 text-[#2563EB] shrink-0 mt-0.5" />
              <div className="space-y-1 leading-relaxed">
                <p className="text-slate-800 font-medium">
                  {SHORTAGE_EVIDENCE_HINT_TEXT}
                </p>
                <p className="text-slate-500 text-[11px]">
                  {SHORTAGE_EVIDENCE_DISCLAIMER_TEXT}
                </p>
              </div>
            </div>
            <button
              type="button"
              id="btn-dismiss-shortage-hint"
              onClick={handleDismissShortageHint}
              aria-label="关闭少件争议举证参考建议并不再提示"
              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 bg-white/80 hover:bg-white border border-blue-200/80 rounded-md shrink-0 cursor-pointer transition-colors"
            >
              <X className="w-3 h-3" />
              <span>不再提示</span>
            </button>
          </div>
        )}

        {/* 第 3 行（单列全宽）：案件核心事实说明（必填） */}
        <div className="md:col-span-2">
          <label
            htmlFor="textarea-core-facts"
            className="block text-sm font-medium text-slate-700 mb-1.5"
          >
            案件核心事实说明 <span className="text-red-600">*</span>{' '}
            <span className="text-xs font-normal text-slate-400">
              （请如实填写客观经过，系统不做自动扩写）
            </span>
          </label>
          <textarea
            id="textarea-core-facts"
            rows={3}
            value={facts.coreFactsDescription}
            onBlur={() => handleBlur('coreFactsDescription')}
            onChange={(e) =>
              handleFieldChange('coreFactsDescription', e.target.value)
            }
            placeholder="请客观描述订单发货、物流签收、沟通记录及争议焦点事实..."
            className={`w-full px-3.5 py-2 text-sm text-slate-900 leading-relaxed rounded-lg border transition-colors focus:outline-none focus:ring-2 ${
              showCoreFactsError
                ? 'border-red-300 bg-red-50/20 focus:border-red-500 focus:ring-red-500/15'
                : 'border-slate-300 bg-white focus:border-[#2563EB] focus:ring-blue-500/15'
            }`}
          />
          {showCoreFactsError && (
            <p className="mt-1 text-xs text-red-600">
              请填写案件核心事实说明
            </p>
          )}
        </div>

        {/* 第 4 行（单列精简高度）：我方诉求说明（选填） */}
        <div className="md:col-span-2">
          <label
            htmlFor="textarea-claim-demand"
            className="block text-sm font-medium text-slate-700 mb-1.5"
          >
            我方诉求说明{' '}
            <span className="text-xs font-normal text-slate-400">
              （选填，留空则在导出说明中明确标记为【未填写】）
            </span>
          </label>
          <textarea
            id="textarea-claim-demand"
            rows={2}
            value={facts.claimDemand}
            onChange={(e) => handleFieldChange('claimDemand', e.target.value)}
            placeholder="如：请求平台核实出库与拆包称重凭证，驳回不当退款申请..."
            className="w-full px-3.5 py-2 text-sm text-slate-900 leading-relaxed rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-[#2563EB] focus:ring-2 focus:ring-blue-500/15 transition-colors"
          />
        </div>
      </div>
    </section>
  );
};
