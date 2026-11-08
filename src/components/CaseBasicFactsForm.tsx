import React, { useEffect, useState } from 'react';
import {
  CaseBasicFacts,
  DISPUTE_TYPE_PRESETS,
} from '../types/evidence';

interface CaseBasicFactsFormProps {
  facts: CaseBasicFacts;
  validationTriggered: boolean;
  onChange: (updated: CaseBasicFacts) => void;
}

export const CaseBasicFactsForm: React.FC<CaseBasicFactsFormProps> = ({
  facts,
  validationTriggered,
  onChange,
}) => {
  const [touched, setTouched] = useState<Record<string, boolean>>({});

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
      : DISPUTE_TYPE_PRESETS.includes(facts.platformAndDisputeType as any)
      ? facts.platformAndDisputeType
      : '__CUSTOM__';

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
            录入纠纷基础信息与客观经过。未填写的选填项在导出索引中将如实标记为【未填写】。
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
          <label
            htmlFor="select-dispute-type"
            className="block text-sm font-medium text-slate-700 mb-1.5"
          >
            涉及平台与争议类型 <span className="text-red-600">*</span>
          </label>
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
              placeholder="或直接输入，如：淘宝-退货调包争议"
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
              （选填，留空则在导出索引中明确标记为【未填写】）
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
