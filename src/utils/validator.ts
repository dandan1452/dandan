import {
  CaseBasicFacts,
  EvidenceItem,
  ValidationIssue,
  ValidationResult,
} from '../types/evidence';

export const MAX_SINGLE_FILE_BYTES = 20 * 1024 * 1024; // 单张凭证上限 20 MB
export const MAX_TOTAL_WORKSPACE_BYTES = 150 * 1024 * 1024; // 工作区累计上限 150 MB

/**
 * 修复 C：收敛允许上传的图片格式白名单（移除高风险 .svg / image/svg+xml）
 */
export const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/bmp',
]);

export const ALLOWED_IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.bmp',
]);

export type DetectedImageFormat = 'png' | 'jpeg' | 'gif' | 'webp' | 'bmp';

/**
 * 修复 C：真实图片二进制文件头（Magic Bytes）只读核验纯函数
 * 严禁修改原始文件任何字节！仅使用只读 Uint8Array 视图读取头部最多 16 字节签名，并核验文件扩展名与真实文件头是否一致。
 */
export function verifyImageMagicBytes(
  buffer: ArrayBuffer,
  fileName?: string
): {
  valid: boolean;
  detectedFormat: DetectedImageFormat | null;
  reason?: string;
} {
  const genericRejectReason =
    '文件内容不是有效的图片二进制文件头格式（或文件扩展名与真实图片编码不匹配），已拒绝上传。';

  if (!buffer || buffer.byteLength < 2) {
    return {
      valid: false,
      detectedFormat: null,
      reason: genericRejectReason,
    };
  }

  const head = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 16));
  const len = buffer.byteLength;
  let detectedFormat: DetectedImageFormat | null = null;

  // 1. PNG (image/png, .png)：前 8 字节必须为 89 50 4E 47 0D 0A 1A 0A
  if (
    len >= 8 &&
    head[0] === 0x89 &&
    head[1] === 0x50 &&
    head[2] === 0x4e &&
    head[3] === 0x47 &&
    head[4] === 0x0d &&
    head[5] === 0x0a &&
    head[6] === 0x1a &&
    head[7] === 0x0a
  ) {
    detectedFormat = 'png';
  }
  // 2. JPEG (image/jpeg, .jpg/.jpeg)：前 3 字节必须为 FF D8 FF
  else if (
    len >= 3 &&
    head[0] === 0xff &&
    head[1] === 0xd8 &&
    head[2] === 0xff
  ) {
    detectedFormat = 'jpeg';
  }
  // 3. GIF (image/gif, .gif)：前 6 字节必须为 47 49 46 38 37 61 (GIF87a) 或 47 49 46 38 39 61 (GIF89a)
  else if (
    len >= 6 &&
    head[0] === 0x47 &&
    head[1] === 0x49 &&
    head[2] === 0x46 &&
    head[3] === 0x38 &&
    (head[4] === 0x37 || head[4] === 0x39) &&
    head[5] === 0x61
  ) {
    detectedFormat = 'gif';
  }
  // 4. WebP (image/webp, .webp)：byteLength >= 12，前 4 字节为 52 49 46 46 (RIFF) 且第 8..11 字节为 57 45 42 50 (WEBP)
  else if (
    len >= 12 &&
    head[0] === 0x52 &&
    head[1] === 0x49 &&
    head[2] === 0x46 &&
    head[3] === 0x46 &&
    head[8] === 0x57 &&
    head[9] === 0x45 &&
    head[10] === 0x42 &&
    head[11] === 0x50
  ) {
    detectedFormat = 'webp';
  }
  // 5. BMP (image/bmp, .bmp)：前 2 字节必须为 42 4D ("BM")
  else if (len >= 2 && head[0] === 0x42 && head[1] === 0x4d) {
    detectedFormat = 'bmp';
  }

  if (!detectedFormat) {
    return {
      valid: false,
      detectedFormat: null,
      reason: fileName
        ? `文件“${fileName}”：${genericRejectReason}`
        : genericRejectReason,
    };
  }

  // 扩展名与真实文件头一致性核验
  if (fileName && fileName.trim() !== '') {
    const cleanName = fileName.trim();
    const dotIdx = cleanName.lastIndexOf('.');
    if (dotIdx >= 0) {
      const ext = cleanName.slice(dotIdx).toLowerCase();
      const extToFormatMap: Record<string, DetectedImageFormat> = {
        '.png': 'png',
        '.jpg': 'jpeg',
        '.jpeg': 'jpeg',
        '.gif': 'gif',
        '.webp': 'webp',
        '.bmp': 'bmp',
      };
      const expectedFormat = extToFormatMap[ext];
      if (!expectedFormat || expectedFormat !== detectedFormat) {
        return {
          valid: false,
          detectedFormat,
          reason: `文件“${cleanName}”：${genericRejectReason}`,
        };
      }
    }
  }

  return {
    valid: true,
    detectedFormat,
  };
}

/**
 * 校验上传的本地文件（真实图片 MIME / 扩展名白名单校验 + 单文件 20MB 与总计 150MB 限制）
 */
export function validateUploadedFile(
  file: Pick<File, 'name' | 'size' | 'type'>,
  currentTotalBytes: number
): { valid: boolean; reason?: string } {
  const fileName = (file.name || '').trim();
  const mime = (file.type || '').trim().toLowerCase();
  const dotIdx = fileName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? fileName.slice(dotIdx).toLowerCase() : '';

  const hasValidMime = ALLOWED_IMAGE_MIMES.has(mime);
  const hasValidExt = ALLOWED_IMAGE_EXTENSIONS.has(ext);

  // 若包含扩展名但不在白名单内（例如 .svg, .exe, .pdf, .txt, .zip），或者既无合法 MIME 又无合法扩展名，直接拒绝
  if ((ext !== '' && !hasValidExt) || (!hasValidMime && !hasValidExt)) {
    return {
      valid: false,
      reason: `文件“${fileName || '未命名文件'}”类型不受支持（仅支持 .jpg/.jpeg/.png/.webp/.gif/.bmp 图片文件）。`,
    };
  }

  // 若 MIME 明确存在且不属于合法图片 MIME（排除空 MIME 的本地特殊环境）
  if (mime !== '' && !hasValidMime) {
    return {
      valid: false,
      reason: `文件“${fileName}”的 MIME 类型（${mime}）不是受支持的图片格式，已拒绝上传。`,
    };
  }

  if (file.size === 0) {
    return {
      valid: false,
      reason: `文件“${fileName}”为空文件（0 Bytes），已拒绝上传。`,
    };
  }

  if (file.size > MAX_SINGLE_FILE_BYTES) {
    return {
      valid: false,
      reason: `文件“${fileName}”大小（${formatExactBytes(file.size)}）超出单张凭证上限（20 MB），已拒绝上传。`,
    };
  }

  if (currentTotalBytes + file.size > MAX_TOTAL_WORKSPACE_BYTES) {
    return {
      valid: false,
      reason: `添加文件“${fileName}”后工作区累计凭证大小将超出总上限（150 MB），已拒绝上传。`,
    };
  }

  return { valid: true };
}

/**
 * 严格解析日期时间字符串为毫秒时间戳：
 * 仅接受合法的 YYYY-MM-DDTHH:mm(:ss)? 或 YYYY-MM-DD HH:mm(:ss)? 格式并校验真实日历有效性
 * 对空字符串或任何非法日期时间（如 "invalid-time", "2026-13-45", "2026-99-99invalid", "昨天"）严格返回 null
 */
export function parseTimestampMs(ts: string): number | null {
  const trimmed = (ts || '').trim();
  if (!trimmed) return null;

  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(
    trimmed
  );
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] !== undefined ? Number(match[6]) : 0;

  if (year < 1970 || year > 2100) return null;
  if (month < 1 || month > 12) return null;
  if (hour < 0 || hour > 23) return null;
  if (minute < 0 || minute > 59) return null;
  if (second < 0 || second > 59) return null;

  const daysInMonths = [
    31,
    (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  if (day < 1 || day > daysInMonths[month - 1]) return null;

  const normalized = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${String(second).padStart(2, '0')}`;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * 格式化时间戳用于可读展示：
 * - 若为空则严格返回【未填写】
 * - 若非空但无法解析为合法时间，则醒目返回 "${原文本}（【无效时间格式】）"
 */
export function formatDisplayTimestamp(ts: string): string {
  const trimmed = (ts || '').trim();
  if (!trimmed) return '【未填写】';
  if (parseTimestampMs(trimmed) === null) {
    return `${trimmed}（【无效时间格式】）`;
  }
  return trimmed.replace('T', ' ');
}

/**
 * 格式化 SHA-256 指纹展示：
 * 当 sha256 为 null 或处于降级状态时，严格显示为【SHA-256 不可用】，严禁使用文件大小冒充短哈希
 */
export function formatDisplaySha256(
  sha256Value: string | null | undefined,
  isHashFallback?: boolean
): string {
  if (isHashFallback || !sha256Value) {
    return '【SHA-256 不可用】';
  }
  return sha256Value;
}

/**
 * 格式化任意文本字段，若为空则严格返回【未填写】，绝不自动编造内容
 */
export function formatStrictField(value: string | undefined | null): string {
  const trimmed = (value ?? '').trim();
  return trimmed.length > 0 ? trimmed : '【未填写】';
}

/**
 * 格式化字节数为带千分位与 Bytes 单位的精确文本（如 45,120 Bytes）
 */
export function formatExactBytes(bytes: number): string {
  return `${bytes.toLocaleString('en-US')} Bytes`;
}

/**
 * 一键按当前顺序重新编号（E01 .. En）
 */
export function renumberEvidenceItems(items: EvidenceItem[]): EvidenceItem[] {
  return items.map((item, idx) => {
    const numStr = String(idx + 1).padStart(2, '0');
    return {
      ...item,
      evidenceCode: `E${numStr}`,
    };
  });
}

/**
 * 按发生时间自动升序排列（未填写或无效时间的凭证保持相对顺序排在末尾）
 */
export function sortEvidenceByTimestampAsc(items: EvidenceItem[]): EvidenceItem[] {
  return [...items].sort((a, b) => {
    const msA = parseTimestampMs(a.timestamp);
    const msB = parseTimestampMs(b.timestamp);
    if (msA === null && msB === null) return 0;
    if (msA === null) return 1;
    if (msB === null) return -1;
    return msA - msB;
  });
}

/**
 * 生成事实时间线预览的排序列表（按发生时间先后升序排列，未填写或无效时间的排在末尾）
 */
export function buildChronologicalTimeline(items: EvidenceItem[]): EvidenceItem[] {
  return sortEvidenceByTimestampAsc(items);
}

/**
 * 确定性合规与防错检查纯函数（严禁使用 AI 猜测）
 */
export function validateWorkspace(
  facts: CaseBasicFacts,
  items: EvidenceItem[]
): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  // 1. 基本事实缺失检查（阻断性错误）
  if (!facts.caseId || facts.caseId.trim() === '') {
    errors.push({
      id: 'err-missing-case-id',
      severity: 'error',
      code: 'MISSING_CASE_ID',
      title: '基本事实缺失：案例/内部记录编号为空',
      message: '请在【案件基本事实录入区】填写“案例/内部记录编号”（必填项）。',
    });
  }

  if (!facts.platformAndDisputeType || facts.platformAndDisputeType.trim() === '') {
    errors.push({
      id: 'err-missing-dispute-type',
      severity: 'error',
      code: 'MISSING_DISPUTE_TYPE',
      title: '基本事实缺失：涉及平台与争议类型为空',
      message: '请在【案件基本事实录入区】选择或输入“涉及平台与争议类型”（必填项）。',
    });
  }

  if (!facts.coreFactsDescription || facts.coreFactsDescription.trim() === '') {
    errors.push({
      id: 'err-missing-core-facts',
      severity: 'error',
      code: 'MISSING_CORE_FACTS',
      title: '基本事实缺失：案件核心事实说明为空',
      message: '请在【案件基本事实录入区】如实填写“案件核心事实说明”（必填项）。',
    });
  }

  // 2. 没有任何凭证检查（阻断性错误）
  if (items.length === 0) {
    errors.push({
      id: 'err-empty-evidence-list',
      severity: 'error',
      code: 'EMPTY_EVIDENCE_LIST',
      title: '没有任何举证凭证',
      message: '当前凭证列表为空，请至少上传 1 张本地原始凭证图片后再导出。',
    });
    return {
      errors,
      warnings,
      isClean: false,
      hasBlockingErrors: errors.length > 0,
      hasWarnings: false,
    };
  }

  // 2.5 恢复凭证完整性损坏检查（阻断性错误 CORRUPTED_RESTORED_FILE）
  items.forEach((item, index) => {
    if (item.integrityError && item.integrityError.trim() !== '') {
      const label = `[${item.evidenceCode.trim() || `第${index + 1}项`}]`;
      errors.push({
        id: `err-corrupted-file-${item.id}`,
        severity: 'error',
        code: 'CORRUPTED_RESTORED_FILE',
        title: `凭证 ${label} 本地暂存恢复完整性校验失败`,
        message: item.integrityError,
        relatedEvidenceIds: [item.id],
        relatedEvidenceCodes: [item.evidenceCode],
      });
    }
  });

  // 3. 重复文件检测（仅对 sha256Full !== null && !item.isHashFallback 的凭证执行二进制哈希分组判重，严禁使用文件名或大小判重）
  const hashGroups = new Map<string, { item: EvidenceItem; index: number }[]>();
  const unavailableHashItems: { item: EvidenceItem; index: number }[] = [];

  items.forEach((item, index) => {
    if (item.isHashFallback || item.sha256Full === null || item.sha256Full.trim() === '') {
      unavailableHashItems.push({ item, index });
      return;
    }
    const key = item.sha256Full;
    const list = hashGroups.get(key) || [];
    list.push({ item, index });
    hashGroups.set(key, list);
  });

  hashGroups.forEach((group, sha256Full) => {
    if (group.length > 1) {
      const codeLabels = group.map(
        ({ item, index }) =>
          `[${item.evidenceCode.trim() || `第${index + 1}项`}]`
      );
      const shortHash = group[0].item.sha256Short || sha256Full.slice(0, 8);
      errors.push({
        id: `err-dup-hash-${sha256Full}`,
        severity: 'error',
        code: 'DUPLICATE_FILE_HASH',
        title: '重复文件检测（SHA-256 完全相同）',
        message: `凭证 ${codeLabels.join(' 与 ')} 的文件二进制内容完全重复（SHA-256: ${shortHash}，字节大小: ${formatExactBytes(group[0].item.byteSize)}）。`,
        relatedEvidenceIds: group.map((g) => g.item.id),
        relatedEvidenceCodes: group.map((g) => g.item.evidenceCode),
      });
    }
  });

  // 若存在任何凭证 SHA-256 不可用，必须在 warnings 中生成 HASH_CHECK_UNAVAILABLE 警告
  if (unavailableHashItems.length > 0) {
    const affectedLabels = unavailableHashItems.map(
      ({ item, index }) => `[${item.evidenceCode.trim() || `第${index + 1}项`}]`
    );
    warnings.push({
      id: 'warn-hash-check-unavailable',
      severity: 'warning',
      code: 'HASH_CHECK_UNAVAILABLE',
      title: `部分或全部凭证 SHA-256 不可用（共 ${unavailableHashItems.length} 份）`,
      message: `当前环境 SHA-256 不可用（如非 HTTPS/localhost 环境），无法对凭证 ${affectedLabels.join('、')} 执行二进制重复文件检查，重复文件校验不完整。`,
      relatedEvidenceIds: unavailableHashItems.map((u) => u.item.id),
      relatedEvidenceCodes: unavailableHashItems.map((u) => u.item.evidenceCode),
    });
  }

  // 4. 重复编号检测（大小写不敏感：统一使用 evidenceCode.trim().toLowerCase() 分组）
  const codeGroups = new Map<string, { item: EvidenceItem; index: number }[]>();
  items.forEach((item, index) => {
    const normalizedCodeKey = item.evidenceCode.trim().toLowerCase();
    const list = codeGroups.get(normalizedCodeKey) || [];
    list.push({ item, index });
    codeGroups.set(normalizedCodeKey, list);
  });

  codeGroups.forEach((group, lowerCode) => {
    if (lowerCode === '') {
      const posLabels = group.map((g) => `第 ${g.index + 1} 项`);
      errors.push({
        id: 'err-empty-evidence-code',
        severity: 'error',
        code: 'DUPLICATE_EVIDENCE_CODE',
        title: '证据编号缺失',
        message: `${posLabels.join('、')} 的证据编号为空，请设置唯一证据编号或点击“一键按当前顺序重新编号”。`,
        relatedEvidenceIds: group.map((g) => g.item.id),
      });
    } else if (group.length > 1) {
      const displayCodes = Array.from(
        new Set(group.map((g) => g.item.evidenceCode.trim()))
      ).join(' / ');
      const posLabels = group.map(
        (g) =>
          `第 ${g.index + 1} 项 [${g.item.evidenceCode.trim()}]（${g.item.title.trim() || g.item.originalFileName}）`
      );
      errors.push({
        id: `err-dup-code-${lowerCode}`,
        severity: 'error',
        code: 'DUPLICATE_EVIDENCE_CODE',
        title: `重复编号检测：存在多份 [${displayCodes}]（不区分大小写）`,
        message: `证据编号 [${displayCodes}] 被重复使用于 ${posLabels.join(' 与 ')}。导出时将自动附加 _dup 序号防覆盖，建议点击“一键按当前顺序重新编号（E01..En）”修正。`,
        relatedEvidenceIds: group.map((g) => g.item.id),
        relatedEvidenceCodes: group.map((g) => g.item.evidenceCode.trim()),
      });
    }
  });

  // 5. 单条凭证完整性提醒（Warnings：缺失证据名称、证据具体说明、缺失发生时间或无效时间格式）
  items.forEach((item, index) => {
    const label = `[${item.evidenceCode.trim() || `第${index + 1}项`}]`;

    if (!item.title || item.title.trim() === '') {
      warnings.push({
        id: `warn-missing-title-${item.id}`,
        severity: 'warning',
        code: 'MISSING_EVIDENCE_TITLE',
        title: `凭证 ${label} 缺失“证据名称/标题”`,
        message: `第 ${index + 1} 项凭证 ${label}（原始文件：${item.originalFileName}）未填写“证据名称/标题”，预览与导出索引中将标记为【未填写】。`,
        relatedEvidenceIds: [item.id],
        relatedEvidenceCodes: [item.evidenceCode],
      });
    }

    if (!item.description || item.description.trim() === '') {
      warnings.push({
        id: `warn-missing-desc-${item.id}`,
        severity: 'warning',
        code: 'MISSING_EVIDENCE_DESCRIPTION',
        title: `凭证 ${label} 缺失“证据具体说明”`,
        message: `第 ${index + 1} 项凭证 ${label}（${item.title.trim() || item.originalFileName}）未填写“证据具体说明”，预览与导出索引中将严格显示为【未填写】。`,
        relatedEvidenceIds: [item.id],
        relatedEvidenceCodes: [item.evidenceCode],
      });
    }

    if (!item.timestamp || item.timestamp.trim() === '') {
      warnings.push({
        id: `warn-missing-time-${item.id}`,
        severity: 'warning',
        code: 'MISSING_EVIDENCE_TIMESTAMP',
        title: `凭证 ${label} 缺失“对应发生时间”`,
        message: `第 ${index + 1} 项凭证 ${label}（${item.title.trim() || item.originalFileName}）未填写“对应发生时间”，无法参与精确时间排序，预览与导出中将显示为【未填写】。`,
        relatedEvidenceIds: [item.id],
        relatedEvidenceCodes: [item.evidenceCode],
      });
    } else if (parseTimestampMs(item.timestamp) === null) {
      warnings.push({
        id: `warn-invalid-time-${item.id}`,
        severity: 'warning',
        code: 'INVALID_EVIDENCE_TIMESTAMP',
        title: `凭证 ${label} 存在无法解析的无效时间格式`,
        message: `第 ${index + 1} 项凭证 ${label} 的对应发生时间“${item.timestamp.trim()}”不是合法的日期时间（需为 YYYY-MM-DD HH:mm 格式），无法参与时间线排序，预览与导出中将标记为【无效时间格式】。`,
        relatedEvidenceIds: [item.id],
        relatedEvidenceCodes: [item.evidenceCode],
      });
    }
  });

  // 6. 时间线顺序倒置提示（当前列表顺序与对应发生时间先后顺序不一致）
  const timestampedEntries = items
    .map((item, index) => ({
      item,
      index,
      ms: parseTimestampMs(item.timestamp),
    }))
    .filter(
      (entry): entry is { item: EvidenceItem; index: number; ms: number } =>
        entry.ms !== null
    );

  for (let i = 0; i < timestampedEntries.length - 1; i++) {
    const current = timestampedEntries[i];
    const next = timestampedEntries[i + 1];
    if (current.ms > next.ms) {
      const curLabel = `[${current.item.evidenceCode.trim() || `第${current.index + 1}项`}]`;
      const nextLabel = `[${next.item.evidenceCode.trim() || `第${next.index + 1}项`}]`;
      warnings.push({
        id: `warn-timeline-inversion-${current.item.id}-${next.item.id}`,
        severity: 'warning',
        code: 'TIMELINE_ORDER_INVERSION',
        title: '时间线顺序倒置提示',
        message: `当前列表第 ${current.index + 1} 项凭证 ${curLabel} 的发生时间（${formatDisplayTimestamp(current.item.timestamp)}）晚于第 ${next.index + 1} 项凭证 ${nextLabel} 的发生时间（${formatDisplayTimestamp(next.item.timestamp)}）。可点击“按发生时间自动升序排列”修正。`,
        relatedEvidenceIds: [current.item.id, next.item.id],
        relatedEvidenceCodes: [current.item.evidenceCode, next.item.evidenceCode],
      });
    }
  }

  return {
    errors,
    warnings,
    isClean: errors.length === 0 && warnings.length === 0,
    hasBlockingErrors: errors.length > 0,
    hasWarnings: warnings.length > 0,
  };
}
