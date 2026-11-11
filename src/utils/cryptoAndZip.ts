import JSZip from 'jszip';
import {
  CaseBasicFacts,
  EvidenceItem,
  ValidationResult,
} from '../types/evidence';
import {
  BLOB_FALLBACK_EXCEEDED_MESSAGE,
  BLOB_FALLBACK_MAX_BYTES,
  RECOMMENDED_BLOB_FALLBACK_MAX_BYTES,
  buildChronologicalTimeline,
  computeTotalRawEvidenceBytes,
  formatDisplaySha256,
  formatDisplayTimestamp,
  formatExactBytes,
  formatReadableBytesWithExact,
  formatStrictField,
  formatVideoDuration,
} from './validator';

export {
  BLOB_FALLBACK_EXCEEDED_MESSAGE,
  BLOB_FALLBACK_MAX_BYTES,
  RECOMMENDED_BLOB_FALLBACK_MAX_BYTES,
  computeTotalRawEvidenceBytes,
};

export interface ComputeSha256Options {
  forceUnavailable?: boolean;
  chunkThresholdBytes?: number;
  signal?: AbortSignal;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

/**
 * V0.3.0 新增：标准 FIPS 180-4 纯 TypeScript 流式增量 SHA-256 哈希计算器
 * 支持对超大视频文件按 2MB 切片（File.slice）逐块流式计算，彻底消除整文件读入内存导致的 OOM 崩溃风险
 */
export class StreamingSha256 {
  private h0 = 0x6a09e667;
  private h1 = 0xbb67ae85;
  private h2 = 0x3c6ef372;
  private h3 = 0xa54ff53a;
  private h4 = 0x510e527f;
  private h5 = 0x9b05688c;
  private h6 = 0x1f83d9ab;
  private h7 = 0x5be0cd19;

  private buffer = new Uint8Array(64);
  private bufferLength = 0;
  private totalBytes = 0;
  private w = new Uint32Array(64);

  update(chunk: Uint8Array): this {
    let offset = 0;
    const len = chunk.byteLength;
    this.totalBytes += len;

    if (this.bufferLength > 0) {
      const needed = 64 - this.bufferLength;
      if (len < needed) {
        this.buffer.set(chunk, this.bufferLength);
        this.bufferLength += len;
        return this;
      }
      this.buffer.set(chunk.subarray(0, needed), this.bufferLength);
      this.processBlock(this.buffer, 0);
      this.bufferLength = 0;
      offset += needed;
    }

    while (offset + 64 <= len) {
      this.processBlock(chunk, offset);
      offset += 64;
    }

    if (offset < len) {
      const remaining = len - offset;
      this.buffer.set(chunk.subarray(offset, len), 0);
      this.bufferLength = remaining;
    }

    return this;
  }

  private processBlock(block: Uint8Array, offset: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] =
        ((block[j] << 24) |
          (block[j + 1] << 16) |
          (block[j + 2] << 8) |
          block[j + 3]) >>>
        0;
    }

    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15];
      const s0 = rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3);
      const w2 = w[i - 2];
      const s1 = rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = this.h0;
    let b = this.h1;
    let c = this.h2;
    let d = this.h3;
    let e = this.h4;
    let f = this.h5;
    let g = this.h6;
    let h = this.h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.h0 = (this.h0 + a) >>> 0;
    this.h1 = (this.h1 + b) >>> 0;
    this.h2 = (this.h2 + c) >>> 0;
    this.h3 = (this.h3 + d) >>> 0;
    this.h4 = (this.h4 + e) >>> 0;
    this.h5 = (this.h5 + f) >>> 0;
    this.h6 = (this.h6 + g) >>> 0;
    this.h7 = (this.h7 + h) >>> 0;
  }

  digestHex(): string {
    const bitLenHi = Math.floor(this.totalBytes / 0x20000000);
    const bitLenLo = (this.totalBytes << 3) >>> 0;

    this.buffer[this.bufferLength++] = 0x80;

    if (this.bufferLength > 56) {
      while (this.bufferLength < 64) {
        this.buffer[this.bufferLength++] = 0;
      }
      this.processBlock(this.buffer, 0);
      this.bufferLength = 0;
    }

    while (this.bufferLength < 56) {
      this.buffer[this.bufferLength++] = 0;
    }

    const view = new DataView(this.buffer.buffer);
    view.setUint32(56, bitLenHi >>> 0, false);
    view.setUint32(60, bitLenLo >>> 0, false);
    this.processBlock(this.buffer, 0);

    const words = [
      this.h0,
      this.h1,
      this.h2,
      this.h3,
      this.h4,
      this.h5,
      this.h6,
      this.h7,
    ];
    return words.map((w) => w.toString(16).padStart(8, '0')).join('');
  }
}

export const STREAMING_HASH_THRESHOLD_BYTES = 4 * 1024 * 1024; // 4 MB
export const STREAMING_HASH_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB

function createAbortError(message = '大文件哈希计算已被取消（工作区已清空或切换）'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

/**
 * 读取原始 File 二进制并计算 SHA-256 哈希值（严禁经过 Canvas 二次编码，不返回冗余 buffer）
 * - 小文件（<= 4MB）：直接调用 Web Crypto API crypto.subtle.digest('SHA-256', buffer)
 * - 大文件（> 4MB，如视频原件）：按 2MB 切片（file.slice）分块喂入 StreamingSha256 增量计算，计算结果与整块 digest 100% 相同
 * - V0.3.2（P1-03）：支持 signal?: AbortSignal，在每个 2MB 分片循环前后检测 signal.aborted，一旦触发立即抛出 AbortError 中止后续分片读取
 * - 当不可用或测试指定 forceUnavailable 时：严格返回 { sha256Full: null, sha256Short: null, isHashFallback: true }
 */
export async function computeFileSha256(
  file: File | Blob,
  options?: ComputeSha256Options
): Promise<{
  sha256Full: string | null;
  sha256Short: string | null;
  isHashFallback: boolean;
}> {
  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  if (options?.forceUnavailable) {
    return {
      sha256Full: null,
      sha256Short: null,
      isHashFallback: true,
    };
  }

  const hasSubtleCrypto =
    typeof globalThis !== 'undefined' &&
    Boolean(globalThis.crypto) &&
    Boolean(globalThis.crypto.subtle) &&
    typeof globalThis.crypto.subtle.digest === 'function';

  if (!hasSubtleCrypto) {
    return {
      sha256Full: null,
      sha256Short: null,
      isHashFallback: true,
    };
  }

  const threshold =
    options?.chunkThresholdBytes ?? STREAMING_HASH_THRESHOLD_BYTES;

  try {
    if (file.size > threshold) {
      const hasher = new StreamingSha256();
      let offset = 0;
      while (offset < file.size) {
        if (options?.signal?.aborted) {
          throw createAbortError();
        }
        const end = Math.min(offset + STREAMING_HASH_CHUNK_BYTES, file.size);
        const sliceBuffer = await file.slice(offset, end).arrayBuffer();
        if (options?.signal?.aborted) {
          throw createAbortError();
        }
        hasher.update(new Uint8Array(sliceBuffer));
        offset = end;
      }
      const hashHex = hasher.digestHex();
      return {
        sha256Full: hashHex,
        sha256Short: hashHex.slice(0, 8),
        isHashFallback: false,
      };
    }

    if (options?.signal?.aborted) {
      throw createAbortError();
    }
    const buffer = await file.arrayBuffer();
    if (options?.signal?.aborted) {
      throw createAbortError();
    }
    const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', buffer);
    if (options?.signal?.aborted) {
      throw createAbortError();
    }
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const hashHex = hashArray
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return {
      sha256Full: hashHex,
      sha256Short: hashHex.slice(0, 8),
      isHashFallback: false,
    };
  } catch (err) {
    if (
      err &&
      typeof err === 'object' &&
      'name' in err &&
      (err as { name?: unknown }).name === 'AbortError'
    ) {
      throw err;
    }
    return {
      sha256Full: null,
      sha256Short: null,
      isHashFallback: true,
    };
  }
}

/**
 * 文件名安全化处理（过滤操作系统与 ZIP 路径非法字符，保留中文、字母、数字、下划线与连字符）
 */
export function sanitizeFilenameSegment(
  raw: string,
  fallback = '未填写',
  maxLen = 48
): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return fallback;
  const cleaned = trimmed
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  return cleaned.length > 0 ? cleaned.slice(0, maxLen) : fallback;
}

/**
 * 规范化证据编号为 3 位数字序号（如 E01 / 1 / 001 -> 001；若为含特殊后缀的自定义编号如 E02_A 则保留清洗后形式）
 */
export function normalizeArchiveCodePrefix(
  rawCodeInput: string,
  fallbackIndexOneBased: number
): string {
  const fallback = String(fallbackIndexOneBased).padStart(3, '0');
  const trimmed = (rawCodeInput || '').trim();
  if (!trimmed) return fallback;

  const numericMatch = /^[eE]?0*(\d+)$/.exec(trimmed);
  if (numericMatch) {
    const num = Number(numericMatch[1]);
    if (Number.isFinite(num) && num > 0) {
      return String(num).padStart(3, '0');
    }
  }

  return sanitizeFilenameSegment(trimmed, fallback, 24);
}

const MAX_ARCHIVE_FILENAME_LENGTH = 120;

/**
 * V0.3.0 升级：生成每份凭证在 ZIP 包 03_证据材料/ 目录下的唯一归档文件名（兼容 Windows 大小写不敏感文件系统）
 * 规范：[3位序号/证据编号]_[证据类型标签]_[安全化处理的原始文件名base].[原始扩展名]
 * - 若未选择证据类型标签（evidenceTag 为 ""），自动使用 "未分类"
 * - 限制生成的单个文件名总长度不超过 120 个字符（超出时截断原始文件名 base 部分，完整保留扩展名与防冲突后缀）
 * - 对 usedArchiveNames 集合统一按 toLowerCase() 查重与记录，杜绝覆盖
 */
export function buildArchiveFilenameMap(
  items: EvidenceItem[]
): Map<string, string> {
  const result = new Map<string, string>();
  const codeCountMap = new Map<string, number>();
  const usedArchiveNames = new Set<string>();

  items.forEach((item, index) => {
    const baseCode = normalizeArchiveCodePrefix(item.evidenceCode, index + 1);
    const normalizedCodeKey = baseCode.toLowerCase();
    const prevCodeCount = codeCountMap.get(normalizedCodeKey) ?? 0;
    const nextCodeCount = prevCodeCount + 1;
    codeCountMap.set(normalizedCodeKey, nextCodeCount);

    // 若证据编号重复（不区分大小写），在编号后附加 _dup2, _dup3...
    const effectiveCode =
      nextCodeCount > 1 ? `${baseCode}_dup${nextCodeCount}` : baseCode;

    // 确定证据类型标签段：若提供了 evidenceTag 则用之；若显式为空字符串 "" 则用 "未分类"；若旧版测试未传 evidenceTag 则回退 title 或 "未分类"
    let rawTagSegment = '未分类';
    if (item.evidenceTag !== undefined) {
      rawTagSegment =
        item.evidenceTag.trim() !== '' ? item.evidenceTag.trim() : '未分类';
    } else if (item.title && item.title.trim() !== '') {
      rawTagSegment = item.title.trim();
    }
    const safeTag = sanitizeFilenameSegment(rawTagSegment, '未分类', 24);

    // 拆分原始文件名的 base 与扩展名
    const origTrimmed = (item.originalFileName || '').trim();
    const dotIdx = origTrimmed.lastIndexOf('.');
    const rawBase =
      dotIdx > 0 ? origTrimmed.slice(0, dotIdx) : origTrimmed || `file_${index + 1}`;
    const rawExt = dotIdx > 0 ? origTrimmed.slice(dotIdx) : '.bin';

    const cleanExtCore = rawExt
      .replace(/[^a-zA-Z0-9.]/g, '')
      .slice(0, 10);
    const safeExt =
      cleanExtCore.startsWith('.') && cleanExtCore.length > 1
        ? cleanExtCore
        : '.bin';
    const safeBaseFull = sanitizeFilenameSegment(
      rawBase,
      `file_${index + 1}`,
      96
    );

    const buildLengthCappedName = (dupSuffix: string): string => {
      const prefix = `${effectiveCode}_${safeTag}_`;
      const suffix = `${dupSuffix}${safeExt}`;
      const maxBaseChars = Math.max(
        4,
        MAX_ARCHIVE_FILENAME_LENGTH - prefix.length - suffix.length
      );
      const truncatedBase = safeBaseFull.slice(0, maxBaseChars);
      return `${prefix}${truncatedBase}${suffix}`;
    };

    let candidateName = buildLengthCappedName('');
    let dupIndex = 2;
    while (usedArchiveNames.has(candidateName.toLowerCase())) {
      candidateName = buildLengthCappedName(`_dup${dupIndex}`);
      dupIndex += 1;
    }

    usedArchiveNames.add(candidateName.toLowerCase());
    result.set(item.id, candidateName);
  });

  return result;
}

/**
 * 格式化导出时间戳为 YYYYMMDD_HHmm
 */
export function formatZipTimestamp(date: Date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${yyyy}${mm}${dd}_${hh}${min}`;
}

/**
 * V0.3.0 升级：生成四项式归档说明文件（00_阅读说明.txt、01_案件基本事实说明.txt、02_证据目录.txt）
 * 同时保留 markdownContent / txtContent / jsonMetadataString 供工作台实时预览与向下兼容
 */
export function generateArchiveDocuments(
  facts: CaseBasicFacts,
  items: EvidenceItem[],
  validation: ValidationResult,
  archiveNameMap: Map<string, string>,
  exportedAtIso: string
): {
  readmeTxtContent: string;
  factsTxtContent: string;
  catalogTxtContent: string;
  markdownContent: string;
  txtContent: string;
  jsonMetadataString: string;
} {
  const chronologicalItems = buildChronologicalTimeline(items);

  const imageCount = items.filter((i) => i.mediaType !== 'video').length;
  const videoCount = items.filter((i) => i.mediaType === 'video').length;
  const totalBytes = items.reduce((sum, i) => sum + i.byteSize, 0);

  const checkSummaryLines: string[] = [];
  if (validation.isClean) {
    checkSummaryLines.push(
      '- 检查状态：全部通过（0 个阻断性错误，0 个完整性提醒）'
    );
  } else {
    checkSummaryLines.push(
      `- 检查状态：存在未解决项（${validation.errors.length} 个阻断性错误，${validation.warnings.length} 个完整性提醒）`
    );
    validation.errors.forEach((err, i) => {
      checkSummaryLines.push(`  - [阻断错误 ${i + 1}] ${err.title}：${err.message}`);
    });
    validation.warnings.forEach((warn, i) => {
      checkSummaryLines.push(`  - [完整性提醒 ${i + 1}] ${warn.title}：${warn.message}`);
    });
  }

  // 1. 生成 00_阅读说明.txt（UTF-8 编码，使用 Windows 兼容 \r\n 换行）
  const readmeLines: string[] = [
    '========================================================================',
    '                电商售后举证资料整理包 — 阅读与提交说明',
    '========================================================================',
    '',
    '本压缩包为电商售后举证资料本地整理归档包。若目标电商平台支持直接上传 ZIP 压缩包，可直接提交本包；若平台仅支持逐一上传图片或视频文件，请将本压缩包解压后，从 03_证据材料 文件夹中按编号顺序上传原始凭证，并参考 01_案件基本事实说明.txt 与 02_证据目录.txt 填写平台申诉说明。包内所有图片与视频均保持原始字节（Byte-for-Byte）无损一致。',
    '',
    '------------------------------------------------------------------------',
    '【归档包目录结构说明】',
    '1. 00_阅读说明.txt         ：本文件，说明压缩包使用方式与无损承诺。',
    '2. 01_案件基本事实说明.txt ：案件编号、订单号、争议类型、核心事实与诉求汇总。',
    '3. 02_证据目录.txt         ：证据材料统计摘要、按编号排列的证据清单与 SHA-256 校验值。',
    '4. 03_证据材料/            ：存放全部原始无损图片与视频凭证文件。',
    '------------------------------------------------------------------------',
    '【技术边界与环境容量说明】',
    '- 文件头签名筛查（前 64 字节 Magic Bytes）仅用于识别常见文件扩展名伪装与格式错配，不属于完整媒体容器深度解码或杀毒安全检测。',
    '- 支持 showSaveFilePicker 流式直写磁盘的环境（如 Windows 桌面客户端 / Chrome / Edge）可直接分块流式输出（支持最高 500 MB 满额导出）；在仅支持内存 Blob 回退下载的受限浏览器环境中，由于浏览器需在内存中持有完整 Blob，系统强制实施单次不超过 200 MiB（209,715,200 Bytes）的硬上限保护。',
    '------------------------------------------------------------------------',
    `生成工具：电商售后举证资料整理器 V0.3.3（纯本地离线版）`,
    `导出时间：${exportedAtIso}`,
  ];
  const readmeTxtContent = readmeLines.join('\r\n') + '\r\n';

  // 2. 生成 01_案件基本事实说明.txt（UTF-8 编码，使用 Windows 兼容 \r\n 换行）
  const factsLines: string[] = [
    '========================================================================',
    '                      01. 案件基本事实说明',
    '========================================================================',
    ...(facts.isMockTestCase
      ? [
          `【虚构测试标识】当前导出的数据包含内置虚构测试样本（${facts.mockCaseLabel || '虚构测试案例'}），仅用于功能演示与防错自测，不可作为真实售后申诉凭证提交。`,
          '------------------------------------------------------------------------',
        ]
      : []),
    `1. 案例/内部记录编号   ：${formatStrictField(facts.caseId)}`,
    `2. 关联订单号          ：${formatStrictField(facts.orderId)}`,
    `3. 涉及平台与争议类型  ：${formatStrictField(facts.platformAndDisputeType)}`,
    `4. 争议金额（元）      ：${formatStrictField(facts.disputeAmount)}`,
    `5. 案件核心事实说明    ：${formatStrictField(facts.coreFactsDescription)}`,
    `6. 我方诉求说明        ：${formatStrictField(facts.claimDemand)}`,
    `7. 导出生成时间        ：${exportedAtIso}`,
    '------------------------------------------------------------------------',
    '【确定性合规与完整性核验摘要】',
    ...checkSummaryLines,
    '========================================================================',
  ];
  const factsTxtContent = factsLines.join('\r\n') + '\r\n';

  // 3. 生成 02_证据目录.txt（UTF-8 编码，使用 Windows 兼容 \r\n 换行）
  const catalogLines: string[] = [
    '========================================================================',
    '                      02. 证据目录与校验清单',
    '========================================================================',
    `案件编号：${formatStrictField(facts.caseId)}`,
    `导出时间：${exportedAtIso}`,
    `凭证统计：共 ${items.length} 份证据（图片 ${imageCount} 张，视频 ${videoCount} 个，累计大小 ${formatReadableBytesWithExact(totalBytes)}）`,
    '------------------------------------------------------------------------',
    '【一、按证据编号排列的证据清单】',
    '',
  ];

  if (items.length === 0) {
    catalogLines.push('  （未上传任何凭证）');
  } else {
    items.forEach((item, idx) => {
      const archiveFile = archiveNameMap.get(item.id) || item.originalFileName;
      const fullHashDisplay = formatDisplaySha256(
        item.sha256Full,
        item.isHashFallback
      );
      const effectiveTag =
        item.evidenceTag && item.evidenceTag.trim() !== ''
          ? item.evidenceTag.trim()
          : '【未分类】';
      const durationText =
        item.mediaType === 'video'
          ? formatVideoDuration(item.durationSeconds)
          : null;
      const sizeAndDurationText = durationText
        ? `${formatReadableBytesWithExact(item.byteSize)} | 视频时长：${durationText}`
        : formatReadableBytesWithExact(item.byteSize);

      catalogLines.push(
        `● 序号 ${idx + 1} | 证据编号：${formatStrictField(item.evidenceCode)}`
      );
      catalogLines.push(`  1. 证据编号          ：${formatStrictField(item.evidenceCode)}`);
      catalogLines.push(`  2. 证据类型          ：${effectiveTag}`);
      catalogLines.push(
        `  3. 用户填写的文字说明：${formatStrictField(item.description)}`
      );
      catalogLines.push(`  4. 原始文件名        ：${item.originalFileName}`);
      catalogLines.push(`  5. ZIP 内实际文件名  ：${archiveFile}`);
      catalogLines.push(`  6. 文件大小          ：${sizeAndDurationText}`);
      catalogLines.push(`  7. SHA-256 哈希值    ：${fullHashDisplay}`);
      catalogLines.push(`  8. 相对归档路径      ：03_证据材料/${archiveFile}`);
      catalogLines.push(
        `  - 对应发生时间       ：${formatDisplayTimestamp(item.timestamp)}`
      );
      catalogLines.push('');
    });
  }

  catalogLines.push(
    '------------------------------------------------------------------------',
    '【二、按发生时间升序排列的事实时间线】',
    ''
  );

  if (chronologicalItems.length === 0) {
    catalogLines.push('  （未上传任何凭证）');
  } else {
    chronologicalItems.forEach((item, idx) => {
      const archiveFile = archiveNameMap.get(item.id) || item.originalFileName;
      const effectiveTag =
        item.evidenceTag && item.evidenceTag.trim() !== ''
          ? item.evidenceTag.trim()
          : '【未分类】';
      catalogLines.push(
        `[${idx + 1}] 发生时间：${formatDisplayTimestamp(item.timestamp)} | 证据编号：${formatStrictField(item.evidenceCode)} | 类型：${effectiveTag}`
      );
      catalogLines.push(
        `    文字说明：${formatStrictField(item.description)}`
      );
      catalogLines.push(`    归档路径：03_证据材料/${archiveFile}`);
      catalogLines.push('');
    });
  }

  const catalogTxtContent = catalogLines.join('\r\n') + '\r\n';

  // 4. 构建 Markdown 预览内容（对齐 03_证据材料/ 路径）
  const mockBannerLine = facts.isMockTestCase
    ? `> 【虚构测试标识】当前导出的数据包含内置虚构测试样本（${facts.mockCaseLabel || '虚构测试案例'}），仅用于功能演示与防错自测，不可作为真实售后申诉凭证提交。\n`
    : '';

  const mdLines: string[] = [
    '# 电商售后举证事实时间线与证据目录（V0.3.3）',
    '',
    '> 【纯本地离线整理合规声明】本工具仅在浏览器本地整理资料，不上传任何数据，不自动编造事实。原始图片与视频凭证文件保持字节级（Byte-for-Byte）无损一致。',
    ...(mockBannerLine ? [mockBannerLine.trimEnd()] : []),
    '',
    `导出生成时间：${exportedAtIso}`,
    '',
    '## 一、案件基本事实说明（01_案件基本事实说明.txt）',
    '',
    `- **案例/内部记录编号**：${formatStrictField(facts.caseId)}`,
    `- **关联订单号**：${formatStrictField(facts.orderId)}`,
    `- **涉及平台与争议类型**：${formatStrictField(facts.platformAndDisputeType)}`,
    `- **争议金额（元）**：${formatStrictField(facts.disputeAmount)}`,
    `- **案件核心事实说明**：${formatStrictField(facts.coreFactsDescription)}`,
    `- **我方诉求说明**：${formatStrictField(facts.claimDemand)}`,
    '',
    '## 二、确定性合规与防错检查结果摘要',
    '',
    ...checkSummaryLines,
    '',
    '## 三、事实时间线（按对应发生时间升序排列）',
    '',
  ];

  if (chronologicalItems.length === 0) {
    mdLines.push('【未上传任何凭证】');
  } else {
    chronologicalItems.forEach((item, idx) => {
      const archiveFile = archiveNameMap.get(item.id) || item.originalFileName;
      const shortHashDisplay = formatDisplaySha256(
        item.sha256Short,
        item.isHashFallback
      );
      const effectiveTag =
        item.evidenceTag && item.evidenceTag.trim() !== ''
          ? item.evidenceTag.trim()
          : '【未分类】';
      mdLines.push(
        `${idx + 1}. **发生时间：${formatDisplayTimestamp(item.timestamp)}** | **证据编号：[${formatStrictField(item.evidenceCode)}]** | **证据类型：${effectiveTag}**`
      );
      mdLines.push(`   - **证据名称**：${formatStrictField(item.title)}`);
      mdLines.push(`   - **证据具体说明**：${formatStrictField(item.description)}`);
      mdLines.push(
        `   - **原始文件与校验**：${item.originalFileName}（精确大小：${formatExactBytes(item.byteSize)}，SHA-256 前8位：${shortHashDisplay}，包内路径：\`03_证据材料/${archiveFile}\`）`
      );
    });
  }

  mdLines.push(
    '',
    '## 四、证据目录表（02_证据目录.txt）',
    '',
    '| 序号 | 证据编号 | 证据类型 | 证据名称 | 对应发生时间 | 证据具体说明 | 包内相对归档路径 | 原始文件名 | 精确字节数 | SHA-256 校验值 |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |'
  );

  if (items.length === 0) {
    mdLines.push(
      '| - | 【未填写】 | 【未分类】 | 【未填写】 | 【未填写】 | 【未填写】 | - | - | 0 Bytes | - |'
    );
  } else {
    items.forEach((item, idx) => {
      const archiveFile = archiveNameMap.get(item.id) || item.originalFileName;
      const fullHashDisplay = formatDisplaySha256(
        item.sha256Full,
        item.isHashFallback
      );
      const effectiveTag =
        item.evidenceTag && item.evidenceTag.trim() !== ''
          ? item.evidenceTag.trim()
          : '【未分类】';
      const escapeMdCell = (val: string) =>
        val.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
      mdLines.push(
        `| ${idx + 1} | ${escapeMdCell(formatStrictField(item.evidenceCode))} | ${escapeMdCell(effectiveTag)} | ${escapeMdCell(formatStrictField(item.title))} | ${escapeMdCell(formatDisplayTimestamp(item.timestamp))} | ${escapeMdCell(formatStrictField(item.description))} | \`03_证据材料/${escapeMdCell(archiveFile)}\` | ${escapeMdCell(item.originalFileName)} | ${formatExactBytes(item.byteSize)} | \`${fullHashDisplay}\` |`
      );
    });
  }

  const markdownContent = mdLines.join('\n') + '\n';

  // 合并版纯文本索引（兼容旧调用方 txtContent）
  const txtContent =
    readmeTxtContent +
    '\r\n' +
    factsTxtContent +
    '\r\n' +
    catalogTxtContent;

  // 构建结构化归档元数据 JSON
  const structuredJson = {
    schemaVersion: 'V0.3.3-LOCAL-OFFLINE',
    complianceDeclaration:
      '本工具仅在浏览器本地整理资料，不上传任何数据，不自动编造事实。导出压缩包仅供本地归档与人工核对，包内所有图片与视频均保持原始字节（Byte-for-Byte）无损一致。',
    isMockTestCase: Boolean(facts.isMockTestCase),
    mockCaseLabel: facts.mockCaseLabel || null,
    exportedAt: exportedAtIso,
    mediaStatistics: {
      totalCount: items.length,
      imageCount,
      videoCount,
      totalBytes,
    },
    caseBasicFacts: {
      caseId: formatStrictField(facts.caseId),
      orderId: formatStrictField(facts.orderId),
      platformAndDisputeType: formatStrictField(facts.platformAndDisputeType),
      disputeAmount: formatStrictField(facts.disputeAmount),
      coreFactsDescription: formatStrictField(facts.coreFactsDescription),
      claimDemand: formatStrictField(facts.claimDemand),
    },
    deterministicValidationSummary: {
      isClean: validation.isClean,
      errorCount: validation.errors.length,
      warningCount: validation.warnings.length,
      errors: validation.errors.map((e) => ({
        code: e.code,
        title: e.title,
        message: e.message,
        relatedEvidenceCodes: e.relatedEvidenceCodes ?? [],
      })),
      warnings: validation.warnings.map((w) => ({
        code: w.code,
        title: w.title,
        message: w.message,
        relatedEvidenceCodes: w.relatedEvidenceCodes ?? [],
      })),
    },
    chronologicalTimelineOrder: chronologicalItems.map((item, idx) => {
      const isUnavailable = Boolean(item.isHashFallback || !item.sha256Full);
      const effectiveTag =
        item.evidenceTag && item.evidenceTag.trim() !== ''
          ? item.evidenceTag.trim()
          : '【未分类】';
      return {
        timelineRank: idx + 1,
        evidenceCode: formatStrictField(item.evidenceCode),
        evidenceTag: effectiveTag,
        mediaType: item.mediaType || 'image',
        fileFormat: item.fileFormat || 'PNG',
        durationSeconds: item.durationSeconds ?? null,
        timestamp: formatDisplayTimestamp(item.timestamp),
        title: formatStrictField(item.title),
        category: formatStrictField(item.category),
        description: formatStrictField(item.description),
        archiveRelativePath: `03_证据材料/${archiveNameMap.get(item.id) || item.originalFileName}`,
        originalFileName: item.originalFileName,
        exactByteSize: item.byteSize,
        sha256Full: isUnavailable ? null : item.sha256Full,
        sha256Short: isUnavailable ? null : item.sha256Short,
        hashStatus: isUnavailable ? 'UNAVAILABLE' : 'OK',
      };
    }),
    evidenceIndexByListOrder: items.map((item, idx) => {
      const isUnavailable = Boolean(item.isHashFallback || !item.sha256Full);
      const effectiveTag =
        item.evidenceTag && item.evidenceTag.trim() !== ''
          ? item.evidenceTag.trim()
          : '【未分类】';
      return {
        listOrder: idx + 1,
        evidenceCode: formatStrictField(item.evidenceCode),
        evidenceTag: effectiveTag,
        mediaType: item.mediaType || 'image',
        fileFormat: item.fileFormat || 'PNG',
        durationSeconds: item.durationSeconds ?? null,
        title: formatStrictField(item.title),
        category: formatStrictField(item.category),
        timestamp: formatDisplayTimestamp(item.timestamp),
        description: formatStrictField(item.description),
        archiveRelativePath: `03_证据材料/${archiveNameMap.get(item.id) || item.originalFileName}`,
        originalFileName: item.originalFileName,
        exactByteSize: item.byteSize,
        sha256Full: isUnavailable ? null : item.sha256Full,
        sha256Short: isUnavailable ? null : item.sha256Short,
        hashStatus: isUnavailable ? 'UNAVAILABLE' : 'OK',
        isHashFallback: isUnavailable,
      };
    }),
  };

  return {
    readmeTxtContent,
    factsTxtContent,
    catalogTxtContent,
    markdownContent,
    txtContent,
    jsonMetadataString: JSON.stringify(structuredJson, null, 2),
  };
}

export interface ZipStreamWritableTarget {
  write: (chunk: Uint8Array) => Promise<void> | void;
  close?: () => Promise<void> | void;
}

interface JszipGenericWorkerLike {
  name: string;
  streamInfo: Record<string, unknown>;
  generatedError: Error | null;
  extraStreamInfo: Record<string, unknown>;
  isPaused: boolean;
  isFinished: boolean;
  isLocked: boolean;
  _listeners: {
    data: Array<(chunk: { data: Uint8Array; meta: { percent: number } }) => void>;
    end: Array<() => void>;
    error: Array<(err: unknown) => void>;
  };
  previous: unknown;
  push: (chunk: { data: Uint8Array; meta: { percent: number } }) => void;
  end: () => boolean;
  error: (err: unknown) => boolean;
  resume: () => boolean;
  pause: () => boolean;
}

/**
 * 为大文件（> 4MB，如 100MB/200MB/500MB 视频）创建基于 File.slice(offset, end) 的按需分块 GenericWorker
 * 避免 JSZip 内部 prepareContent 在入列时调用 blob.arrayBuffer() 一次性将整块大文件复制进内存
 */
function createBlobSliceWorkerForJszip(
  zipInstance: JSZip,
  referenceEntryName: string,
  blob: File | Blob,
  chunkSize: number = STREAMING_HASH_CHUNK_BYTES
): unknown {
  const refEntry = zipInstance.files[referenceEntryName] as unknown as {
    _decompressWorker?: () => unknown;
  };
  if (!refEntry || typeof refEntry._decompressWorker !== 'function') {
    return blob;
  }

  const sampleDataWorker = refEntry._decompressWorker();
  const genericProto = Object.getPrototypeOf(
    Object.getPrototypeOf(sampleDataWorker)
  ) as JszipGenericWorkerLike | null;
  if (!genericProto || typeof genericProto.resume !== 'function') {
    return blob;
  }

  const worker = Object.create(genericProto) as JszipGenericWorkerLike;
  worker.name = 'BlobSliceStreamWorker';
  worker.streamInfo = {};
  worker.generatedError = null;
  worker.extraStreamInfo = {};
  worker.isPaused = true;
  worker.isFinished = false;
  worker.isLocked = false;
  worker._listeners = { data: [], end: [], error: [] };
  worker.previous = null;

  let offset = 0;
  let reading = false;

  const pump = () => {
    if (worker.isPaused || worker.isFinished || reading) {
      return;
    }
    if (offset >= blob.size) {
      worker.end();
      return;
    }
    reading = true;
    const nextOffset = Math.min(offset + chunkSize, blob.size);
    blob
      .slice(offset, nextOffset)
      .arrayBuffer()
      .then((sliceBuf) => {
        reading = false;
        offset = nextOffset;
        if (worker.isFinished) {
          return;
        }
        worker.push({
          data: new Uint8Array(sliceBuf),
          meta: {
            percent: blob.size > 0 ? (offset / blob.size) * 100 : 100,
          },
        });
        if (!worker.isPaused && !worker.isFinished) {
          pump();
        }
      })
      .catch((err) => {
        reading = false;
        worker.error(err);
      });
  };

  worker.resume = function (this: JszipGenericWorkerLike) {
    if (!genericProto.resume.call(this)) {
      return false;
    }
    pump();
    return true;
  };

  return worker;
}

/**
 * 构建配置好四项式归档目录（00_阅读说明.txt、01_案件基本事实说明.txt、02_证据目录.txt、03_证据材料/）的 JSZip 实例
 */
function createConfiguredEvidenceZip(
  facts: CaseBasicFacts,
  items: EvidenceItem[],
  validation: ValidationResult,
  exportDate: Date = new Date()
): {
  zip: JSZip;
  zipFilename: string;
  archiveNameMap: Map<string, string>;
} {
  const zip = new JSZip();
  const archiveNameMap = buildArchiveFilenameMap(items);
  const exportedAtIso = exportDate.toLocaleString('zh-CN', { hour12: false });

  const {
    readmeTxtContent,
    factsTxtContent,
    catalogTxtContent,
  } = generateArchiveDocuments(
    facts,
    items,
    validation,
    archiveNameMap,
    exportedAtIso
  );

  // 严格只写入四项式标准归档结构（根目录仅含 00_阅读说明.txt、01_案件基本事实说明.txt、02_证据目录.txt 与 03_证据材料/）
  zip.file('00_阅读说明.txt', readmeTxtContent);
  zip.file('01_案件基本事实说明.txt', factsTxtContent);
  zip.file('02_证据目录.txt', catalogTxtContent);

  const materialsFolder = zip.folder('03_证据材料');
  if (materialsFolder) {
    for (const item of items) {
      const archiveFileName =
        archiveNameMap.get(item.id) || item.originalFileName;
      const isVideo =
        item.mediaType === 'video' ||
        /\.(mp4|mov|webm)$/i.test(item.originalFileName);
      // 对大于 4MB 的大文件使用按需分片 BlobSliceStreamWorker，彻底消除一次性整包 arrayBuffer() 内存复制
      const fileInputData =
        item.rawFile.size > STREAMING_HASH_THRESHOLD_BYTES
          ? createBlobSliceWorkerForJszip(zip, '00_阅读说明.txt', item.rawFile)
          : item.rawFile;

      materialsFolder.file(archiveFileName, fileInputData as Blob, {
        binary: true,
        compression: isVideo ? 'STORE' : 'DEFLATE',
      });
    }
  }

  const safeCaseId = sanitizeFilenameSegment(facts.caseId, '未填写案例编号');
  const zipFilename = `售后举证包_${safeCaseId}_${formatZipTimestamp(exportDate)}.zip`;

  return {
    zip,
    zipFilename,
    archiveNameMap,
  };
}

/**
 * V0.3.1 任务一（P1-01）：真正的 generateInternalStream 分块流式写出引擎
 * 每产生一个分块立即通过 pause() -> writable.write(chunk) -> resume() 背压写入目标流并释放分块内存，不在内存中堆积完整的相连 ZIP 数组
 */
export async function streamEvidenceZipToWritable(
  facts: CaseBasicFacts,
  items: EvidenceItem[],
  validation: ValidationResult,
  writable: ZipStreamWritableTarget,
  exportDate: Date = new Date()
): Promise<{
  zipFilename: string;
  totalZipBytes: number;
  totalBytesWritten: number;
  chunkCount: number;
  archiveNameMap: Map<string, string>;
}> {
  const { zip, zipFilename, archiveNameMap } = createConfiguredEvidenceZip(
    facts,
    items,
    validation,
    exportDate
  );

  const internalStream = zip.generateInternalStream({
    type: 'uint8array',
    streamFiles: true,
  });

  let totalZipBytes = 0;
  let chunkCount = 0;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let streamEnded = false;
    let pendingWriteCount = 0;

    const failOnce = (err: unknown) => {
      if (settled) return;
      settled = true;
      try {
        internalStream.pause();
      } catch {
        // ignore
      }
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const tryFinish = () => {
      if (settled || !streamEnded || pendingWriteCount > 0) {
        return;
      }
      settled = true;
      Promise.resolve(writable.close ? writable.close() : undefined)
        .then(() => resolve())
        .catch((err) => reject(err));
    };

    internalStream.on('data', (chunk: Uint8Array) => {
      if (settled) return;
      internalStream.pause();
      pendingWriteCount += 1;
      Promise.resolve(writable.write(chunk))
        .then(() => {
          pendingWriteCount -= 1;
          totalZipBytes += chunk.byteLength;
          chunkCount += 1;
          if (settled) return;
          if (streamEnded) {
            tryFinish();
          } else {
            internalStream.resume();
          }
        })
        .catch((err) => {
          pendingWriteCount -= 1;
          failOnce(err);
        });
    });

    internalStream.on('error', (err: Error) => {
      failOnce(err);
    });

    internalStream.on('end', () => {
      streamEnded = true;
      tryFinish();
    });

    internalStream.resume();
  });

  return {
    zipFilename,
    totalZipBytes,
    totalBytesWritten: totalZipBytes,
    chunkCount,
    archiveNameMap,
  };
}

/**
 * V0.3.2 升级（修复二 P1-02）：通过 streamEvidenceZipToWritable 分块收集构建 Blob
 * 供不支持 showSaveFilePicker 的回退下载及单元测试使用。
 * 硬性安全防线（拦截点 1）：在函数入口第一行（创建 JSZip 或读取任何文件切片前）强制校验原始文件累计总大小 <= 200MiB（209,715,200 Bytes），超出即刻硬拦截抛出明确错误！
 */
export async function buildEvidenceZipPackage(
  facts: CaseBasicFacts,
  items: EvidenceItem[],
  validation: ValidationResult,
  exportDate: Date = new Date()
): Promise<{
  zipBlob: Blob;
  zipFilename: string;
  archiveNameMap: Map<string, string>;
}> {
  const totalRawBytes = computeTotalRawEvidenceBytes(items);
  if (totalRawBytes > BLOB_FALLBACK_MAX_BYTES) {
    throw new Error(BLOB_FALLBACK_EXCEEDED_MESSAGE);
  }

  const chunks: BlobPart[] = [];
  const { zipFilename, archiveNameMap } = await streamEvidenceZipToWritable(
    facts,
    items,
    validation,
    {
      write: (chunk) => {
        // 拷贝当前分块视图对应的安全切片放入 BlobPart 列表，由 Blob 分段持有而无需拼接单一连续大 ArrayBuffer
        const copy = new Uint8Array(chunk.byteLength);
        copy.set(chunk);
        chunks.push(copy.buffer as ArrayBuffer);
      },
    },
    exportDate
  );

  const zipBlob = new Blob(chunks, {
    type: 'application/zip',
  });

  return {
    zipBlob,
    zipFilename,
    archiveNameMap,
  };
}

/**
 * 触发浏览器原生 <a download> 下载，不引入额外依赖
 */
export function triggerBrowserDownload(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || !document.body) {
    return;
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 3000);
}

export interface SaveFilePickerWritable {
  write: (data: Blob | Uint8Array | ArrayBuffer) => Promise<void>;
  close: () => Promise<void>;
  abort?: (reason?: unknown) => Promise<void> | void;
}

export interface SaveFilePickerHandle {
  createWritable: () => Promise<SaveFilePickerWritable>;
}

export interface SaveFilePickerWindow {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{
      description: string;
      accept: Record<string, string[]>;
    }>;
  }) => Promise<SaveFilePickerHandle>;
}

/**
 * V0.3.3 修复一（B-01）+ V0.3.2 修复（P1-01 & P1-02）：
 * 严格区分三类边界场景与两阶段异常来源：
 * - 情况 A（环境不支持 showSaveFilePicker，即 typeof win?.showSaveFilePicker !== 'function'）：
 *   进入回退内存 Blob 导出分支，在入口第一行校验 computeTotalRawEvidenceBytes(items) <= 200MiB，超限立即阻断报错；<= 200MiB 时调用 buildEvidenceZipPackage + triggerBrowserDownload。
 * - 情况 B（第一阶段：仅包裹 await win.showSaveFilePicker(...)）：
 *   只有 showSaveFilePicker() 自身抛出的 AbortError 才代表用户在文件选择框中主动点击取消，安全返回 { cancelled: true, exportMode: 'cancelled', ... }，严禁回退内存 Blob。
 * - 情况 C（第二阶段：包裹 fileHandle.createWritable()、流式写入 write() 与 close()）：
 *   在此阶段发生的任何异常（包括 AbortError！）均属于真实导出失败！若已创建 fileWritable 且尚未关闭，立即调用 await fileWritable.abort() 清理磁盘半成品文件；严禁返回 cancelled: true，严禁回退调用 buildEvidenceZipPackage()，直接抛出清晰 Error！
 */
export async function exportEvidenceZipToDisk(
  facts: CaseBasicFacts,
  items: EvidenceItem[],
  validation: ValidationResult,
  exportDate: Date = new Date(),
  pickerWindow?: SaveFilePickerWindow
): Promise<{
  cancelled: boolean;
  exportMode: 'stream' | 'fallback-blob' | 'cancelled';
  method: 'file-picker-stream' | 'anchor-download';
  mode: 'stream-file-picker' | 'fallback-blob-download';
  zipFilename: string;
  totalZipBytes: number;
  totalBytesWritten: number;
}> {
  const safeCaseId = sanitizeFilenameSegment(facts.caseId, '未填写案例编号');
  const suggestedFilename = `售后举证包_${safeCaseId}_${formatZipTimestamp(exportDate)}.zip`;

  const win: SaveFilePickerWindow | undefined =
    pickerWindow !== undefined
      ? pickerWindow
      : typeof window !== 'undefined'
        ? (window as unknown as SaveFilePickerWindow)
        : undefined;

  if (win && typeof win.showSaveFilePicker === 'function') {
    // 第一阶段（仅包裹 await win.showSaveFilePicker(...)）
    let fileHandle: SaveFilePickerHandle;
    try {
      fileHandle = await win.showSaveFilePicker({
        suggestedName: suggestedFilename,
        types: [
          {
            description: 'ZIP 归档压缩包',
            accept: { 'application/zip': ['.zip'] },
          },
        ],
      });
    } catch (pickerErr) {
      const errName =
        pickerErr && typeof pickerErr === 'object' && 'name' in pickerErr
          ? String((pickerErr as { name?: unknown }).name)
          : '';
      // 只有 showSaveFilePicker() 自身抛出的 AbortError 才代表用户主动取消文件选择！
      if (errName === 'AbortError') {
        return {
          cancelled: true,
          exportMode: 'cancelled',
          method: 'file-picker-stream',
          mode: 'stream-file-picker',
          zipFilename: suggestedFilename,
          totalZipBytes: 0,
          totalBytesWritten: 0,
        };
      }
      const reason =
        pickerErr instanceof Error && pickerErr.message
          ? pickerErr.message
          : String(pickerErr || '文件选择器调用失败');
      throw new Error(`流式导出写入磁盘失败：${reason}`);
    }

    // 第二阶段（包裹 fileHandle.createWritable()、流式写入 write() 与 close()）
    let fileWritable: SaveFilePickerWritable | null = null;
    let writableClosed = false;
    try {
      fileWritable = await fileHandle.createWritable();
      const { zipFilename, totalZipBytes } = await streamEvidenceZipToWritable(
        facts,
        items,
        validation,
        {
          write: (chunk) => fileWritable!.write(chunk),
          close: async () => {
            await fileWritable!.close();
            writableClosed = true;
          },
        },
        exportDate
      );
      return {
        cancelled: false,
        exportMode: 'stream',
        method: 'file-picker-stream',
        mode: 'stream-file-picker',
        zipFilename,
        totalZipBytes,
        totalBytesWritten: totalZipBytes,
      };
    } catch (streamOrWriteErr) {
      // 在 createWritable / write / close 阶段发生的任何异常（包括 AbortError！）均属于真实导出失败！
      if (
        fileWritable &&
        !writableClosed &&
        typeof fileWritable.abort === 'function'
      ) {
        try {
          await fileWritable.abort(streamOrWriteErr);
        } catch {
          // ignore secondary abort error
        }
      }
      const reason =
        streamOrWriteErr instanceof Error && streamOrWriteErr.message
          ? streamOrWriteErr.message
          : String(streamOrWriteErr || '未知磁盘写入异常');
      throw new Error(`流式导出写入磁盘失败：${reason}`);
    }
  }

  // 情况 A：当前运行环境不支持 showSaveFilePicker，进入内存 Blob 回退导出分支（入口硬拦截点 2：校验 <= 200MiB）
  const totalRawBytes = computeTotalRawEvidenceBytes(items);
  if (totalRawBytes > BLOB_FALLBACK_MAX_BYTES) {
    throw new Error(BLOB_FALLBACK_EXCEEDED_MESSAGE);
  }

  const { zipBlob, zipFilename } = await buildEvidenceZipPackage(
    facts,
    items,
    validation,
    exportDate
  );
  triggerBrowserDownload(zipBlob, zipFilename);
  return {
    cancelled: false,
    exportMode: 'fallback-blob',
    method: 'anchor-download',
    mode: 'fallback-blob-download',
    zipFilename,
    totalZipBytes: zipBlob.size,
    totalBytesWritten: zipBlob.size,
  };
}

/**
 * 向下兼容接口：将已生成的 zipBlob 写入磁盘或触发下载（同样采用两阶段 try/catch 拆分，createWritable / write / close 阶段的 AbortError 同样调用 writable.abort() 并抛出 Error，绝不返回 cancelled: true，且绝不回退生成内存 Blob）
 */
export async function saveZipBlobToUserDisk(
  zipBlob: Blob,
  suggestedFilename: string,
  pickerWindow?: SaveFilePickerWindow
): Promise<{
  cancelled: boolean;
  method: 'file-picker' | 'anchor-download';
}> {
  const win: SaveFilePickerWindow | undefined =
    pickerWindow !== undefined
      ? pickerWindow
      : typeof window !== 'undefined'
        ? (window as unknown as SaveFilePickerWindow)
        : undefined;

  if (win && typeof win.showSaveFilePicker === 'function') {
    // 第一阶段（仅包裹 await win.showSaveFilePicker(...)）
    let fileHandle: SaveFilePickerHandle;
    try {
      fileHandle = await win.showSaveFilePicker({
        suggestedName: suggestedFilename,
        types: [
          {
            description: 'ZIP 归档压缩包',
            accept: { 'application/zip': ['.zip'] },
          },
        ],
      });
    } catch (pickerErr) {
      const errName =
        pickerErr && typeof pickerErr === 'object' && 'name' in pickerErr
          ? String((pickerErr as { name?: unknown }).name)
          : '';
      if (errName === 'AbortError') {
        return {
          cancelled: true,
          method: 'file-picker',
        };
      }
      const reason =
        pickerErr instanceof Error && pickerErr.message
          ? pickerErr.message
          : String(pickerErr || '文件选择器调用失败');
      throw new Error(`流式导出写入磁盘失败：${reason}`);
    }

    // 第二阶段（包裹 createWritable()、write() 与 close()）
    let writable: SaveFilePickerWritable | null = null;
    let writableClosed = false;
    try {
      writable = await fileHandle.createWritable();
      await writable.write(zipBlob);
      await writable.close();
      writableClosed = true;
      return {
        cancelled: false,
        method: 'file-picker',
      };
    } catch (streamOrWriteErr) {
      if (writable && !writableClosed && typeof writable.abort === 'function') {
        try {
          await writable.abort(streamOrWriteErr);
        } catch {
          // ignore secondary abort error
        }
      }
      const reason =
        streamOrWriteErr instanceof Error && streamOrWriteErr.message
          ? streamOrWriteErr.message
          : String(streamOrWriteErr || '未知磁盘写入异常');
      throw new Error(`流式导出写入磁盘失败：${reason}`);
    }
  }

  triggerBrowserDownload(zipBlob, suggestedFilename);
  return {
    cancelled: false,
    method: 'anchor-download',
  };
}

