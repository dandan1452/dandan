export type DisputeTypePreset =
  | '收货后仅退款争议'
  | '退货调包/少件争议'
  | '物流签收未收到货争议'
  | '恶意售后/运费争议'
  | '其他售后纠纷';

export const DISPUTE_TYPE_PRESETS: DisputeTypePreset[] = [
  '收货后仅退款争议',
  '退货调包/少件争议',
  '物流签收未收到货争议',
  '恶意售后/运费争议',
  '其他售后纠纷',
];

export type EvidenceCategory =
  | '订单与交易快照'
  | '聊天沟通记录'
  | '物流与签收底单'
  | '发货打包/验货凭证'
  | '商品实物对比图'
  | '其他凭证';

export const EVIDENCE_CATEGORIES: EvidenceCategory[] = [
  '订单与交易快照',
  '聊天沟通记录',
  '物流与签收底单',
  '发货打包/验货凭证',
  '商品实物对比图',
  '其他凭证',
];

export interface CaseBasicFacts {
  caseId: string; // 案例/内部记录编号（必填）
  orderId: string; // 关联订单号（选填，纯文本展示，禁用科学计数法）
  platformAndDisputeType: string; // 涉及平台与争议类型（必填）
  disputeAmount: string; // 争议金额（元）（选填）
  coreFactsDescription: string; // 案件核心事实说明（必填）
  claimDemand: string; // 我方诉求说明（选填）
  isMockTestCase?: boolean; // 是否为内置虚构测试案例
  mockCaseLabel?: string; // 虚构测试标识说明
}

export interface EvidenceItem {
  id: string; // 内部唯一 UUID，用于 React key 与操作索引
  evidenceCode: string; // 证据编号，如 E01, E02（允许用户手动修改）
  title: string; // 证据名称/标题（必填）
  category: EvidenceCategory; // 凭证分类
  timestamp: string; // 对应发生时间 YYYY-MM-DDTHH:mm 或 YYYY-MM-DD HH:mm
  description: string; // 证据具体说明（必填）
  rawFile: File; // 原始 File 对象引用（严禁经过 Canvas 重绘或二次压缩，不保存冗余 rawBuffer）
  previewUrl: string; // URL.createObjectURL(file) 本地预览地址
  originalFileName: string; // 原始文件名
  byteSize: number; // 精确字节大小 (file.size)
  sha256Full: string | null; // 完整 SHA-256 哈希值（不可用时严格为 null，严禁伪造哈希）
  sha256Short: string | null; // SHA-256 前 8 位（不可用时严格为 null）
  isHashFallback?: boolean; // 是否处于 SHA-256 不可用降级状态
  integrityError?: string | null; // 当从本地存储恢复校验发现字节数或 SHA-256 与保存前不一致时记录具体损坏原因
}

export type IssueSeverity = 'error' | 'warning';

export type IssueCode =
  | 'MISSING_CASE_ID'
  | 'MISSING_DISPUTE_TYPE'
  | 'MISSING_CORE_FACTS'
  | 'EMPTY_EVIDENCE_LIST'
  | 'CORRUPTED_RESTORED_FILE'
  | 'DUPLICATE_FILE_HASH'
  | 'DUPLICATE_EVIDENCE_CODE'
  | 'HASH_CHECK_UNAVAILABLE'
  | 'MISSING_EVIDENCE_TITLE'
  | 'MISSING_EVIDENCE_DESCRIPTION'
  | 'MISSING_EVIDENCE_TIMESTAMP'
  | 'INVALID_EVIDENCE_TIMESTAMP'
  | 'TIMELINE_ORDER_INVERSION';

export interface ValidationIssue {
  id: string;
  severity: IssueSeverity;
  code: IssueCode;
  title: string;
  message: string;
  relatedEvidenceIds?: string[];
  relatedEvidenceCodes?: string[];
}

export interface ValidationResult {
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  isClean: boolean;
  hasBlockingErrors: boolean;
  hasWarnings: boolean;
}
