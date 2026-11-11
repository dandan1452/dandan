import {
  CaseBasicFacts,
  EvidenceCategory,
  EvidenceItem,
  EvidenceTagPreset,
  MediaType,
  ValidationIssue,
  ValidationResult,
} from '../types/evidence';

export const MAX_SINGLE_IMAGE_BYTES = 20 * 1024 * 1024; // 单张图片上限 20 MB
export const MAX_SINGLE_FILE_BYTES = MAX_SINGLE_IMAGE_BYTES; // 向下兼容旧版单图上限常量
export const MAX_SINGLE_VIDEO_BYTES = 200 * 1024 * 1024; // 单个视频上限 200 MB
export const MAX_TOTAL_WORKSPACE_BYTES = 500 * 1024 * 1024; // 工作区累计上限 500 MB
export const RECOMMENDED_BLOB_FALLBACK_MAX_BYTES = 200 * 1024 * 1024; // 受限浏览器内存 Blob 回退下载硬上限 200 MiB (209,715,200 Bytes)
export const BLOB_FALLBACK_MAX_BYTES = RECOMMENDED_BLOB_FALLBACK_MAX_BYTES;

export const BLOB_FALLBACK_EXCEEDED_MESSAGE =
  '当前浏览器不支持流式直写，普通内存导出模式单次仅支持不超过 200MiB 的证据资料。请使用支持文件流式写入的桌面环境，或减少本次导出文件数量。';

/**
 * V0.3.2（P1-02）：计算待导出凭证列表的原始二进制总字节数（优先取 rawFile.size，回退 byteSize）
 */
export function computeTotalRawEvidenceBytes(
  items: ReadonlyArray<EvidenceItem>
): number {
  return items.reduce((sum, item) => {
    const rawSize =
      item.rawFile?.size ??
      (item as unknown as { file?: { size?: number } }).file?.size ??
      item.byteSize ??
      0;
    return sum + rawSize;
  }, 0);
}

export const MAGIC_BYTES_BOUNDARY_DECLARATION_TEXT =
  '文件头签名筛查（前 64 字节 Magic Bytes）仅用于识别常见文件扩展名伪装与格式错配，不属于完整媒体容器深度解码或杀毒安全检测。';

/**
 * 允许上传的图片格式白名单（移除高风险 .svg / image/svg+xml）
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

/**
 * V0.3.0 新增：允许上传的视频格式白名单（.mp4 / .mov / .webm）
 */
export const ALLOWED_VIDEO_MIMES = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
]);

export const ALLOWED_VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.webm',
]);

export type DetectedImageFormat = 'png' | 'jpeg' | 'gif' | 'webp' | 'bmp';
export type DetectedVideoFormat = 'mp4' | 'mov' | 'webm';
export type DetectedMediaFormat = DetectedImageFormat | DetectedVideoFormat;

const MP4_COMPATIBLE_BRANDS = new Set([
  'isom',
  'iso2',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'M4V ',
  'M4A ',
  'dash',
  'MSNV',
  'f4v ',
  '3gp4',
  '3gp5',
  'mmp4',
  'NDSC',
  'NDSH',
  'NDSM',
  'NDSP',
  'NDSS',
  'NDXC',
  'NDXH',
  'NDXM',
  'NDXP',
  'NDXS',
]);

const QUICKTIME_ATOM_TYPES = new Set([
  'moov',
  'wide',
  'mdat',
  'free',
  'skip',
  'pnot',
]);

function readFourCC(bytes: Uint8Array, offset: number): string {
  if (offset + 4 > bytes.length) return '';
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}

/**
 * V0.3.0 核心函数：基于前 64 字节切片（rawFile.slice(0, 64)）的图片与视频 Magic Bytes 签名核验纯函数
 * 严禁修改原始文件任何字节，严禁读取整个视频进入内存！
 */
export function verifyMediaMagicBytes(
  headerBuffer: ArrayBuffer,
  fileName?: string
): {
  valid: boolean;
  mediaType: MediaType | null;
  detectedFormat: DetectedMediaFormat | null;
  fileFormat: string | null;
  reason?: string;
} {
  const genericRejectReason =
    '文件内容不是有效的图片或视频二进制文件头格式（或文件扩展名与真实媒体编码不匹配），已拒绝上传。';

  if (!headerBuffer || headerBuffer.byteLength < 2) {
    return {
      valid: false,
      mediaType: null,
      detectedFormat: null,
      fileFormat: null,
      reason: genericRejectReason,
    };
  }

  const head = new Uint8Array(
    headerBuffer,
    0,
    Math.min(headerBuffer.byteLength, 64)
  );
  const len = head.byteLength;

  let mediaType: MediaType | null = null;
  let detectedFormat: DetectedMediaFormat | null = null;
  let fileFormat: string | null = null;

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
    mediaType = 'image';
    detectedFormat = 'png';
    fileFormat = 'PNG';
  }
  // 2. JPEG (image/jpeg, .jpg/.jpeg)：前 3 字节必须为 FF D8 FF
  else if (
    len >= 3 &&
    head[0] === 0xff &&
    head[1] === 0xd8 &&
    head[2] === 0xff
  ) {
    mediaType = 'image';
    detectedFormat = 'jpeg';
    fileFormat = 'JPG';
  }
  // 3. GIF (image/gif, .gif)：前 6 字节必须为 GIF87a 或 GIF89a
  else if (
    len >= 6 &&
    head[0] === 0x47 &&
    head[1] === 0x49 &&
    head[2] === 0x46 &&
    head[3] === 0x38 &&
    (head[4] === 0x37 || head[4] === 0x39) &&
    head[5] === 0x61
  ) {
    mediaType = 'image';
    detectedFormat = 'gif';
    fileFormat = 'GIF';
  }
  // 4. WebP (image/webp, .webp)：前 4 字节为 RIFF 且第 8..11 字节为 WEBP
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
    mediaType = 'image';
    detectedFormat = 'webp';
    fileFormat = 'WEBP';
  }
  // 5. WebM (video/webm, .webm)：字节偏移 0..3 为 EBML 头 1A 45 DF A3
  else if (
    len >= 4 &&
    head[0] === 0x1a &&
    head[1] === 0x45 &&
    head[2] === 0xdf &&
    head[3] === 0xa3
  ) {
    mediaType = 'video';
    detectedFormat = 'webm';
    fileFormat = 'WEBM';
  }
  // 6. MP4 / MOV (ISO Base Media File Format / QuickTime 容器)
  else if (len >= 8) {
    const atomType = readFourCC(head, 4);
    if (atomType === 'ftyp' && len >= 12) {
      const majorBrand = readFourCC(head, 8);
      if (majorBrand === 'qt  ') {
        mediaType = 'video';
        detectedFormat = 'mov';
        fileFormat = 'MOV';
      } else if (
        MP4_COMPATIBLE_BRANDS.has(majorBrand) ||
        majorBrand.startsWith('mp4') ||
        majorBrand.startsWith('iso')
      ) {
        mediaType = 'video';
        detectedFormat = 'mp4';
        fileFormat = 'MP4';
      }
    } else if (QUICKTIME_ATOM_TYPES.has(atomType)) {
      mediaType = 'video';
      detectedFormat = 'mov';
      fileFormat = 'MOV';
    }
  }

  // 7. BMP (image/bmp, .bmp)：前 2 字节必须为 42 4D ("BM")
  if (!detectedFormat && len >= 2 && head[0] === 0x42 && head[1] === 0x4d) {
    mediaType = 'image';
    detectedFormat = 'bmp';
    fileFormat = 'BMP';
  }

  if (!detectedFormat || !mediaType || !fileFormat) {
    return {
      valid: false,
      mediaType: null,
      detectedFormat: null,
      fileFormat: null,
      reason: fileName
        ? `文件“${fileName}”：${genericRejectReason}`
        : genericRejectReason,
    };
  }

  // 扩展名与真实文件头一致性核验（严禁跨媒体类型或跨格式伪装，如 PNG 改名 .mp4 或 MP4 改名 .jpg）
  if (fileName && fileName.trim() !== '') {
    const cleanName = fileName.trim();
    const dotIdx = cleanName.lastIndexOf('.');
    if (dotIdx >= 0) {
      const ext = cleanName.slice(dotIdx).toLowerCase();
      const extToFormatMap: Record<string, DetectedMediaFormat> = {
        '.png': 'png',
        '.jpg': 'jpeg',
        '.jpeg': 'jpeg',
        '.gif': 'gif',
        '.webp': 'webp',
        '.bmp': 'bmp',
        '.mp4': 'mp4',
        '.mov': 'mov',
        '.webm': 'webm',
      };
      const expectedFormat = extToFormatMap[ext];
      if (!expectedFormat || expectedFormat !== detectedFormat) {
        return {
          valid: false,
          mediaType,
          detectedFormat,
          fileFormat,
          reason: `文件“${cleanName}”：${genericRejectReason}`,
        };
      }
    }
  }

  return {
    valid: true,
    mediaType,
    detectedFormat,
    fileFormat,
  };
}

/**
 * 向下兼容函数：真实图片二进制文件头（Magic Bytes）只读核验纯函数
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

  const mediaRes = verifyMediaMagicBytes(buffer, fileName);
  if (!mediaRes.valid || mediaRes.mediaType !== 'image') {
    const isCrossMedia = mediaRes.mediaType === 'video';
    return {
      valid: false,
      detectedFormat:
        mediaRes.mediaType === 'image'
          ? (mediaRes.detectedFormat as DetectedImageFormat)
          : null,
      reason: isCrossMedia
        ? `文件“${fileName || ''}”：${genericRejectReason}`
        : mediaRes.reason || genericRejectReason,
    };
  }

  return {
    valid: true,
    detectedFormat: mediaRes.detectedFormat as DetectedImageFormat,
  };
}

/**
 * 校验上传的本地文件（支持图片 ≤ 20MB、视频 ≤ 200MB、工作区总计 ≤ 500MB）
 */
export function validateUploadedFile(
  file: Pick<File, 'name' | 'size' | 'type'>,
  currentTotalBytes: number
): { valid: boolean; mediaType?: MediaType; reason?: string } {
  const fileName = (file.name || '').trim();
  const mime = (file.type || '').trim().toLowerCase();
  const dotIdx = fileName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? fileName.slice(dotIdx).toLowerCase() : '';

  const isImageExt = ALLOWED_IMAGE_EXTENSIONS.has(ext);
  const isVideoExt = ALLOWED_VIDEO_EXTENSIONS.has(ext);
  const isImageMime = ALLOWED_IMAGE_MIMES.has(mime);
  const isVideoMime = ALLOWED_VIDEO_MIMES.has(mime);

  const hasValidExt = isImageExt || isVideoExt;
  const hasValidMime = isImageMime || isVideoMime;

  // 若包含扩展名但不在白名单内（例如 .svg, .exe, .pdf, .txt, .zip, .avi），或者既无合法 MIME 又无合法扩展名，直接拒绝
  if ((ext !== '' && !hasValidExt) || (!hasValidMime && !hasValidExt)) {
    return {
      valid: false,
      reason: `文件“${fileName || '未命名文件'}”类型不受支持（仅支持 .jpg/.jpeg/.png/.webp/.gif/.bmp 图片与 .mp4/.mov/.webm 视频文件）。`,
    };
  }

  // 若 MIME 明确存在且不属于合法图片/视频 MIME，或扩展名与 MIME 跨媒体类型冲突
  if (mime !== '' && !hasValidMime) {
    return {
      valid: false,
      reason: `文件“${fileName}”的 MIME 类型（${mime}）不是受支持的图片或视频格式，已拒绝上传。`,
    };
  }

  if (
    mime !== '' &&
    ((isImageExt && isVideoMime) || (isVideoExt && isImageMime))
  ) {
    return {
      valid: false,
      reason: `文件“${fileName}”的扩展名与 MIME 类型（${mime}）不匹配，已拒绝上传。`,
    };
  }

  const mediaType: MediaType =
    isVideoExt || isVideoMime ? 'video' : 'image';

  if (file.size === 0) {
    return {
      valid: false,
      mediaType,
      reason: `文件“${fileName}”为空文件（0 Bytes），已拒绝上传。`,
    };
  }

  if (mediaType === 'image' && file.size > MAX_SINGLE_IMAGE_BYTES) {
    return {
      valid: false,
      mediaType,
      reason: `图片文件“${fileName}”大小（${formatExactBytes(file.size)}）超出单张图片上限（20 MB），已拒绝上传。`,
    };
  }

  if (mediaType === 'video' && file.size > MAX_SINGLE_VIDEO_BYTES) {
    return {
      valid: false,
      mediaType,
      reason: `视频文件“${fileName}”大小（${formatExactBytes(file.size)}）超出单个视频上限（200 MB），已拒绝上传。`,
    };
  }

  if (currentTotalBytes + file.size > MAX_TOTAL_WORKSPACE_BYTES) {
    return {
      valid: false,
      mediaType,
      reason: `添加文件“${fileName}”后工作区累计凭证大小将超出总上限（500 MB，旧版限额 150 MB），已拒绝上传。`,
    };
  }

  return { valid: true, mediaType };
}

/**
 * 格式化视频时长秒数为 MM:SS（如 15.4 -> "00:15"）
 */
export function formatVideoDuration(
  durationSeconds: number | null | undefined
): string | null {
  if (
    durationSeconds === null ||
    durationSeconds === undefined ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds < 0
  ) {
    return null;
  }
  const totalSec = Math.round(durationSeconds);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * 根据新选择的 11 项证据类型标签映射兼容旧版的 category 字段
 */
export function mapEvidenceTagToLegacyCategory(
  tag: EvidenceTagPreset | string | undefined
): EvidenceCategory {
  switch (tag) {
    case '出库打包照片':
    case '出库打包视频':
    case '发货称重图':
      return '发货打包/验货凭证';
    case '物流揽收记录':
      return '物流与签收底单';
    case '退货开箱照片':
    case '退货开箱视频':
    case '退货称重图':
    case '商品状态照片':
      return '商品实物对比图';
    case '聊天记录截图':
      return '聊天沟通记录';
    case '平台页面截图':
      return '订单与交易快照';
    default:
      return '其他凭证';
  }
}

/**
 * V0.3.0 任务 3：“少件/数量争议”轻量举证建议提示卡触发判定纯函数與标准文案
 */
export const SHORTAGE_DISPUTE_HINT_STORAGE_KEY = 'DISMISSED_HINT_SHORTAGE_V0_3';

export const SHORTAGE_EVIDENCE_HINT_TEXT =
  '举证参考建议： 少件或数量争议，建议优先准备出库打包过程照片或连续视频、发货称重记录、物流揽收重量记录。如涉及退货商品数量争议，再补充退货开箱视频及退货称重记录。';

export const SHORTAGE_EVIDENCE_DISCLAIMER_TEXT =
  '注：以上仅为常见售后资料整理参考，非平台官方强制规则，不代表提供后必定申诉成功，请以实际客观事实为准。';

export function isShortageOrQuantityDispute(
  platformAndDisputeType: string | undefined | null
): boolean {
  const text = (platformAndDisputeType || '').trim();
  if (!text) return false;
  return text.includes('少件') || text.includes('数量');
}

export function shouldShowShortageEvidenceHint(
  platformAndDisputeType: string | undefined | null,
  isDismissed: boolean
): boolean {
  if (isDismissed) return false;
  return isShortageOrQuantityDispute(platformAndDisputeType);
}

/**
 * 严格解析日期时间字符串为毫秒时间戳：
 * 仅接受合法的 YYYY-MM-DDTHH:mm(:ss)? 或 YYYY-MM-DD HH:mm(:ss)? 格式并校验真实日历有效性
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
 * 格式化字节数为精确字节 + 可读 KB/MB（如 45,120 Bytes (44.1 KB)）
 */
export function formatReadableBytesWithExact(bytes: number): string {
  const exact = formatExactBytes(bytes);
  if (bytes >= 1024 * 1024) {
    return `${exact} (${(bytes / (1024 * 1024)).toFixed(2)} MB)`;
  }
  return `${exact} (${(bytes / 1024).toFixed(1)} KB)`;
}

/**
 * 一键按当前顺序重新编号（V0.3.0 统一生成 3 位数字序号 001 .. N）
 */
export function renumberEvidenceItems(items: EvidenceItem[]): EvidenceItem[] {
  return items.map((item, idx) => {
    const numStr = String(idx + 1).padStart(3, '0');
    return {
      ...item,
      evidenceCode: numStr,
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
      message: '当前凭证列表为空，请至少上传 1 份本地原始图片或视频凭证后再导出。',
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
      const label = `[${item.evidenceCode.trim() || String(index + 1).padStart(3, '0')}]`;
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
          `[${item.evidenceCode.trim() || String(index + 1).padStart(3, '0')}]`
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
      ({ item, index }) => `[${item.evidenceCode.trim() || String(index + 1).padStart(3, '0')}]`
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
        message: `证据编号 [${displayCodes}] 被重复使用于 ${posLabels.join(' 与 ')}。导出时将自动附加 _dup 序号防覆盖，建议点击“一键重新编号 (001..N)”修正。`,
        relatedEvidenceIds: group.map((g) => g.item.id),
        relatedEvidenceCodes: group.map((g) => g.item.evidenceCode.trim()),
      });
    }
  });

  // 5. 单条凭证完整性提醒（缺失证据类型标签、缺失证据名称、缺失证据具体说明、缺失发生时间或无效时间格式）
  items.forEach((item, index) => {
    const label = `[${item.evidenceCode.trim() || String(index + 1).padStart(3, '0')}]`;

    // V0.3.0 强制要求：检查是否已选择证据类型标签（当 !item.evidenceTag || item.evidenceTag.trim() === '' 时触发 MISSING_EVIDENCE_TAG 阻断性错误）
    if (!item.evidenceTag || item.evidenceTag.trim() === '') {
      errors.push({
        id: `err-missing-tag-${item.id}`,
        severity: 'error',
        code: 'MISSING_EVIDENCE_TAG',
        title: `凭证 ${label} 尚未选择“证据类型标签”`,
        message: `第 ${index + 1} 项凭证 ${label}（${item.originalFileName}）尚未选择“证据类型标签”（必填项），请在凭证卡片下拉框中选择对应的证据类型（未选择时归档目录将标记为【未分类】）。`,
        relatedEvidenceIds: [item.id],
        relatedEvidenceCodes: [item.evidenceCode],
      });
    }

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
      const curLabel = `[${current.item.evidenceCode.trim() || String(current.index + 1).padStart(3, '0')}]`;
      const nextLabel = `[${next.item.evidenceCode.trim() || String(next.index + 1).padStart(3, '0')}]`;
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

/**
 * V0.3.1 任务三（P1-03）：导出门禁纯函数（MISSING_EVIDENCE_TAG 与 CORRUPTED_RESTORED_FILE 等阻断性错误严禁绕过导出）
 */
export interface ExportGateDecision {
  canExportImmediately: boolean;
  canExportDirectly: boolean;
  canExportAfterWarningConfirm: boolean;
  isStrictlyBlocked: boolean;
  blockingReason: string | null;
  blockReason: string | null;
  missingDescriptionCount: number;
  missingTagCount: number;
  corruptedFileCount: number;
}

export function evaluateExportGate(
  validation: ValidationResult,
  itemCount: number
): ExportGateDecision {
  const missingDescriptionCount = validation.warnings.filter(
    (w) => w.code === 'MISSING_EVIDENCE_DESCRIPTION'
  ).length;
  const missingTagCount = validation.errors.filter(
    (e) => e.code === 'MISSING_EVIDENCE_TAG'
  ).length;
  const corruptedFileCount = validation.errors.filter(
    (e) => e.code === 'CORRUPTED_RESTORED_FILE'
  ).length;

  // 铁律 1：当 itemCount === 0 或存在任何阻断性错误（errors.length > 0）时，严格阻断导出，严禁通过确认弹窗绕过
  if (
    itemCount <= 0 ||
    validation.hasBlockingErrors ||
    validation.errors.length > 0
  ) {
    const blockingReason =
      itemCount <= 0
        ? '当前凭证列表为空，请至少上传 1 份本地原始图片或视频凭证后再导出。'
        : `当前工作区存在 ${validation.errors.length} 项阻断性错误（${validation.errors
            .map((e) => e.title)
            .join('；')}），必须修正后方可导出 ZIP 资料包。`;
    return {
      canExportImmediately: false,
      canExportDirectly: false,
      canExportAfterWarningConfirm: false,
      isStrictlyBlocked: true,
      blockingReason,
      blockReason: blockingReason,
      missingDescriptionCount,
      missingTagCount,
      corruptedFileCount,
    };
  }

  // 铁律 2：仅当 0 个阻断性错误且存在非阻断提醒（warnings.length > 0）时，允许弹出知情确认框后导出
  if (validation.warnings.length > 0) {
    return {
      canExportImmediately: false,
      canExportDirectly: false,
      canExportAfterWarningConfirm: true,
      isStrictlyBlocked: false,
      blockingReason: null,
      blockReason: null,
      missingDescriptionCount,
      missingTagCount: 0,
      corruptedFileCount: 0,
    };
  }

  // 铁律 3：当 validation.isClean === true 时，可直接立即导出
  return {
    canExportImmediately: true,
    canExportDirectly: true,
    canExportAfterWarningConfirm: false,
    isStrictlyBlocked: false,
    blockingReason: null,
    blockReason: null,
    missingDescriptionCount: 0,
    missingTagCount: 0,
    corruptedFileCount: 0,
  };
}

/**
 * V0.3.2 修复三（P1-03）：多批次并发上传协调器（串行队列锁 + 原子预留容量账本 + 全局唯一编号分配 + uploadGeneration 代次/令牌取消机制）
 * 彻底消除“上传异步处理中点击清空工作区/加载案例/重新编号”引发的幽灵证据复活、编号错乱与容量账本下溢竞态
 */
export interface UploadBatchCandidateResult<T = EvidenceItem> {
  item?: T;
  rejectedReason?: string;
}

export type UploadCandidateAsyncProcessor<T = EvidenceItem> = (
  file: File,
  assignedCode: string,
  batchIndexOrMediaType: number,
  signal: AbortSignal
) => Promise<T | UploadBatchCandidateResult<T> | null>;

interface ReservedUploadSlot {
  file: File;
  assignedCode: string;
  batchIndex: number;
  mediaType: MediaType;
  reservedBytes: number;
  immediateRejectReason?: string;
}

export class ConcurrentUploadCoordinator {
  private committedBytes = 0;
  private reservedInFlightBytes = 0;
  private allocatedCodesLowerSet = new Set<string>();
  private nextCodeCursor = 1;
  private uploadGeneration = 1;
  private activeAbortControllers = new Set<AbortController>();
  private queueTail: Promise<void> = Promise.resolve();
  private maxTotalBytes: number;

  constructor(options?: {
    initialItems?: Pick<EvidenceItem, 'byteSize' | 'evidenceCode'>[];
    maxTotalBytes?: number;
  }) {
    this.maxTotalBytes = options?.maxTotalBytes ?? MAX_TOTAL_WORKSPACE_BYTES;
    if (options?.initialItems) {
      this.syncWithWorkspaceItems(options.initialItems);
    }
  }

  /**
   * 释放被作废在途批次已创建的临时 ObjectURL，杜绝内存泄漏
   */
  private revokeCandidatePreviewUrl(candidate: unknown): void {
    if (!candidate || typeof candidate !== 'object') return;
    const previewUrl = (candidate as { previewUrl?: unknown }).previewUrl;
    if (typeof previewUrl === 'string' && previewUrl.length > 0) {
      try {
        URL.revokeObjectURL(previewUrl);
      } catch {
        // ignore
      }
    }
  }

  /**
   * V0.3.2（P1-03）：立即作废所有在途上传批次并重置/同步工作区账本与编号游标
   * 在清空工作区、切换内置案例、删除凭证、一键重新编号、时间线重排或草稿恢复完成时同步调用
   */
  invalidatePendingUploads(
    syncedItems?: ReadonlyArray<{
      evidenceCode?: string;
      indexNumber?: string;
      byteSize?: number;
      fileSize?: number;
    }>
  ): number {
    this.uploadGeneration += 1;
    for (const controller of this.activeAbortControllers) {
      try {
        controller.abort();
      } catch {
        // ignore
      }
    }
    this.activeAbortControllers.clear();
    this.reservedInFlightBytes = 0;

    if (syncedItems && syncedItems.length > 0) {
      const committed = syncedItems.reduce(
        (sum, item) => sum + (item.byteSize ?? item.fileSize ?? 0),
        0
      );
      const codes = syncedItems.map((item) =>
        (item.evidenceCode ?? item.indexNumber ?? '').trim()
      );
      this.syncWorkspaceState(committed, codes);
    } else {
      this.syncWorkspaceState(0, []);
    }

    return this.uploadGeneration;
  }

  /**
   * 与当前已落入工作区的凭证列表同步（在清空工作区、删除凭证、一键重新编号或加载内置案例时调用）
   */
  syncWithWorkspaceItems(
    items: Pick<EvidenceItem, 'byteSize' | 'evidenceCode'>[]
  ): void {
    const committed = items.reduce((sum, item) => sum + item.byteSize, 0);
    const codes = items.map((item) => item.evidenceCode);
    this.syncWorkspaceState(committed, codes);
  }

  /**
   * 按已提交总字节数与已存在编号数组同步工作区基准状态
   */
  syncWorkspaceState(committedBytes: number, existingCodes: string[]): void {
    this.committedBytes = Math.max(0, committedBytes);
    this.allocatedCodesLowerSet.clear();
    let maxNumeric = 0;
    for (const rawCode of existingCodes) {
      const code = (rawCode || '').trim();
      if (code) {
        this.allocatedCodesLowerSet.add(code.toLowerCase());
        const m = /^0*(\d+)$/.exec(code);
        if (m) {
          const n = Number(m[1]);
          if (Number.isFinite(n) && n > maxNumeric) {
            maxNumeric = n;
          }
        }
      }
    }
    this.nextCodeCursor = Math.max(1, maxNumeric + 1);
  }

  getUploadGeneration(): number {
    return this.uploadGeneration;
  }

  getCommittedBytes(): number {
    return this.committedBytes;
  }

  getReservedInFlightBytes(): number {
    return this.reservedInFlightBytes;
  }

  getInFlightReservedBytes(): number {
    return this.reservedInFlightBytes;
  }

  getTotalEffectiveBytes(): number {
    return this.committedBytes + this.reservedInFlightBytes;
  }

  getAllocatedCodesSnapshot(): string[] {
    return Array.from(this.allocatedCodesLowerSet);
  }

  /**
   * 同步分配全局唯一的 3 位递增证据编号（001, 002, ...）
   */
  private allocateNextUniqueCodeSync(): string {
    let cursor = Math.max(1, this.nextCodeCursor);
    while (true) {
      const candidate = String(cursor).padStart(3, '0');
      const lower = candidate.toLowerCase();
      if (!this.allocatedCodesLowerSet.has(lower)) {
        this.allocatedCodesLowerSet.add(lower);
        this.nextCodeCursor = cursor + 1;
        return candidate;
      }
      cursor += 1;
    }
  }

  /**
   * 提交一批上传文件：
   * 1. 在调用入口同步捕获 batchGeneration 与 AbortController，同步执行容量检查、同步预占容量并同步分配全局唯一 3 位编号
   * 2. 通过内部 Promise 串行队列有序执行异步 Magic Bytes 与 SHA-256 处理
   * 3. 每个文件异步处理前后严格核验 batchGeneration === this.uploadGeneration && !signal.aborted：
   *    一旦发现所属代次已过期，严禁触碰当前新代次的 reservedInFlightBytes / committedBytes / 编号集合，立即释放临时 previewUrl 并静默丢弃返回
   */
  processUploadBatch<T = EvidenceItem>(
    fileList: FileList | File[],
    processor: UploadCandidateAsyncProcessor<T>,
    onBatchCommitted?: (acceptedItems: T[]) => void
  ): Promise<{
    acceptedItems: T[];
    rejectedMessages: string[];
    rejectedReasons: string[];
    invalidated: boolean;
    generation: number;
  }> {
    const batchGeneration = this.uploadGeneration;
    const filesArray = Array.from(fileList);
    if (filesArray.length === 0) {
      return Promise.resolve({
        acceptedItems: [],
        rejectedMessages: [],
        rejectedReasons: [],
        invalidated: false,
        generation: batchGeneration,
      });
    }

    const batchAbortController = new AbortController();
    this.activeAbortControllers.add(batchAbortController);

    // 第一阶段（同步原子预留）：在进入异步队列前，立即在当前同步宏任务内完成容量预占与唯一编号锁定
    const slots: ReservedUploadSlot[] = [];
    for (let i = 0; i < filesArray.length; i++) {
      const rawFile = filesArray[i];
      const currentEffectiveTotal =
        this.committedBytes + this.reservedInFlightBytes;
      const adjustedUsedBytes =
        currentEffectiveTotal +
        (MAX_TOTAL_WORKSPACE_BYTES - this.maxTotalBytes);

      const check = validateUploadedFile(rawFile, adjustedUsedBytes);
      if (!check.valid || !check.mediaType) {
        slots.push({
          file: rawFile,
          assignedCode: '',
          batchIndex: i,
          mediaType: check.mediaType ?? 'image',
          reservedBytes: 0,
          immediateRejectReason:
            check.reason || `文件“${rawFile.name}”未通过上传校验，已拒绝。`,
        });
        continue;
      }

      this.reservedInFlightBytes += rawFile.size;
      const assignedCode = this.allocateNextUniqueCodeSync();
      slots.push({
        file: rawFile,
        assignedCode,
        batchIndex: i,
        mediaType: check.mediaType,
        reservedBytes: rawFile.size,
      });
    }

    const isStaleGeneration = (): boolean =>
      batchGeneration !== this.uploadGeneration ||
      batchAbortController.signal.aborted;

    const cleanupStaleAcceptedItems = (itemsToRevoke: T[]) => {
      for (const item of itemsToRevoke) {
        this.revokeCandidatePreviewUrl(item);
      }
    };

    // 第二阶段（串行队列锁执行）：保证多批次按进入顺序依次异步校验与提交状态
    const batchTask = this.queueTail.then(async () => {
      try {
        if (isStaleGeneration()) {
          return {
            acceptedItems: [] as T[],
            rejectedMessages: [] as string[],
            rejectedReasons: [] as string[],
            invalidated: true,
            generation: batchGeneration,
          };
        }

        const acceptedItems: T[] = [];
        const rejectedMessages: string[] = [];

        for (const slot of slots) {
          if (isStaleGeneration()) {
            cleanupStaleAcceptedItems(acceptedItems);
            return {
              acceptedItems: [] as T[],
              rejectedMessages: [] as string[],
              rejectedReasons: [] as string[],
              invalidated: true,
              generation: batchGeneration,
            };
          }

          if (slot.immediateRejectReason) {
            rejectedMessages.push(slot.immediateRejectReason);
            continue;
          }

          try {
            const rawRes = await processor(
              slot.file,
              slot.assignedCode,
              slot.batchIndex,
              batchAbortController.signal
            );

            let resolvedItem: T | null = null;
            let rejectedReason: string | undefined;

            if (
              rawRes &&
              typeof rawRes === 'object' &&
              ('item' in rawRes || 'rejectedReason' in rawRes)
            ) {
              const candidate = rawRes as UploadBatchCandidateResult<T>;
              resolvedItem = candidate.item ?? null;
              rejectedReason = candidate.rejectedReason;
            } else {
              resolvedItem = (rawRes as T | null) ?? null;
            }

            // 关键防线：await 返回后第一时间校验代次！若已被清空/切换工作区作废，严禁触碰新代次的计数器与编号池
            if (isStaleGeneration()) {
              if (resolvedItem) {
                this.revokeCandidatePreviewUrl(resolvedItem);
              }
              cleanupStaleAcceptedItems(acceptedItems);
              return {
                acceptedItems: [] as T[],
                rejectedMessages: [] as string[],
                rejectedReasons: [] as string[],
                invalidated: true,
                generation: batchGeneration,
              };
            }

            if (resolvedItem) {
              this.reservedInFlightBytes = Math.max(
                0,
                this.reservedInFlightBytes - slot.reservedBytes
              );
              this.committedBytes += slot.reservedBytes;
              this.allocatedCodesLowerSet.add(slot.assignedCode.toLowerCase());
              acceptedItems.push(resolvedItem);
            } else {
              // 仅在同一有效代次内，异步 Magic Bytes 或读取失败才回退当前代次的预占容量并回收编号
              this.reservedInFlightBytes = Math.max(
                0,
                this.reservedInFlightBytes - slot.reservedBytes
              );
              this.allocatedCodesLowerSet.delete(
                slot.assignedCode.toLowerCase()
              );
              if (rejectedReason) {
                rejectedMessages.push(rejectedReason);
              }
            }
          } catch (err) {
            if (isStaleGeneration()) {
              cleanupStaleAcceptedItems(acceptedItems);
              return {
                acceptedItems: [] as T[],
                rejectedMessages: [] as string[],
                rejectedReasons: [] as string[],
                invalidated: true,
                generation: batchGeneration,
              };
            }

            this.reservedInFlightBytes = Math.max(
              0,
              this.reservedInFlightBytes - slot.reservedBytes
            );
            this.allocatedCodesLowerSet.delete(slot.assignedCode.toLowerCase());
            const errMsg =
              err instanceof Error
                ? err.message
                : '读取本地文件二进制数据失败';
            rejectedMessages.push(`文件“${slot.file.name}”读取失败：${errMsg}`);
          }
        }

        if (isStaleGeneration()) {
          cleanupStaleAcceptedItems(acceptedItems);
          return {
            acceptedItems: [] as T[],
            rejectedMessages: [] as string[],
            rejectedReasons: [] as string[],
            invalidated: true,
            generation: batchGeneration,
          };
        }

        if (acceptedItems.length > 0 && onBatchCommitted) {
          onBatchCommitted(acceptedItems);
        }

        return {
          acceptedItems,
          rejectedMessages,
          rejectedReasons: rejectedMessages,
          invalidated: false,
          generation: batchGeneration,
        };
      } finally {
        this.activeAbortControllers.delete(batchAbortController);
      }
    });

    this.queueTail = batchTask.then(
      () => undefined,
      () => undefined
    );

    return batchTask;
  }
}

