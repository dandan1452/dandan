import JSZip from 'jszip';
import {
  CaseBasicFacts,
  EvidenceItem,
  ValidationResult,
} from '../types/evidence';
import {
  buildChronologicalTimeline,
  formatDisplaySha256,
  formatDisplayTimestamp,
  formatExactBytes,
  formatStrictField,
} from './validator';

export interface ComputeSha256Options {
  forceUnavailable?: boolean;
}

/**
 * 读取原始 File 二进制并计算 SHA-256 哈希值（严禁经过 Canvas 二次编码，不返回冗余 buffer）
 * 当 crypto.subtle.digest 不可用、抛错或测试指定 forceUnavailable 时：
 * 严禁伪造 FALLBACK_size_name 哈希，严格返回 { sha256Full: null, sha256Short: null, isHashFallback: true }
 */
export async function computeFileSha256(
  file: File,
  options?: ComputeSha256Options
): Promise<{
  sha256Full: string | null;
  sha256Short: string | null;
  isHashFallback: boolean;
}> {
  if (options?.forceUnavailable) {
    return {
      sha256Full: null,
      sha256Short: null,
      isHashFallback: true,
    };
  }

  if (
    typeof globalThis !== 'undefined' &&
    globalThis.crypto &&
    globalThis.crypto.subtle &&
    typeof globalThis.crypto.subtle.digest === 'function'
  ) {
    try {
      const buffer = await file.arrayBuffer();
      const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', buffer);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      const hashHex = hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
      return {
        sha256Full: hashHex,
        sha256Short: hashHex.slice(0, 8),
        isHashFallback: false,
      };
    } catch {
      return {
        sha256Full: null,
        sha256Short: null,
        isHashFallback: true,
      };
    }
  }

  return {
    sha256Full: null,
    sha256Short: null,
    isHashFallback: true,
  };
}

/**
 * 文件名安全化处理（过滤操作系统与 ZIP 路径非法字符，保留中文、字母、数字、下划线与连字符）
 */
export function sanitizeFilenameSegment(raw: string, fallback = '未填写'): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return fallback;
  const cleaned = trimmed
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  return cleaned.length > 0 ? cleaned.slice(0, 48) : fallback;
}

/**
 * 生成每份凭证在 ZIP 包 证据原件/ 目录下的唯一归档文件名（兼容 Windows 大小写不敏感文件系统）
 * 规范：[证据编号]_[安全化处理的证据名称]_[原始文件名]
 * - 对证据编号计数使用 rawCode.toLowerCase()，使 e01 与 E01 被识别为同一编号序列并触发 _dup2
 * - 对 usedArchiveNames 集合统一按 toLowerCase() 查重与记录，保留输出文件名的原始大小写
 */
export function buildArchiveFilenameMap(items: EvidenceItem[]): Map<string, string> {
  const result = new Map<string, string>();
  const codeCountMap = new Map<string, number>();
  const usedArchiveNames = new Set<string>();

  items.forEach((item, index) => {
    const rawCode = sanitizeFilenameSegment(
      item.evidenceCode,
      `E${String(index + 1).padStart(2, '0')}`
    );
    const normalizedCodeKey = rawCode.toLowerCase();
    const prevCodeCount = codeCountMap.get(normalizedCodeKey) ?? 0;
    const nextCodeCount = prevCodeCount + 1;
    codeCountMap.set(normalizedCodeKey, nextCodeCount);

    // 若证据编号重复（不区分大小写），在编号后附加 _dup2, _dup3...
    const effectiveCode = nextCodeCount > 1 ? `${rawCode}_dup${nextCodeCount}` : rawCode;
    const safeTitle = sanitizeFilenameSegment(item.title, '未填写名称');
    const safeOrigName = sanitizeFilenameSegment(
      item.originalFileName,
      `file_${index + 1}.bin`
    );

    let candidateName = `${effectiveCode}_${safeTitle}_${safeOrigName}`;
    let dupIndex = 2;
    while (usedArchiveNames.has(candidateName.toLowerCase())) {
      const dotIdx = safeOrigName.lastIndexOf('.');
      if (dotIdx > 0) {
        const base = safeOrigName.slice(0, dotIdx);
        const ext = safeOrigName.slice(dotIdx);
        candidateName = `${effectiveCode}_${safeTitle}_${base}_dup${dupIndex}${ext}`;
      } else {
        candidateName = `${effectiveCode}_${safeTitle}_${safeOrigName}_dup${dupIndex}`;
      }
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
 * 生成 00_举证事实时间线与证据索引.md、00_举证事实时间线与证据索引.txt 及 01_结构化归档元数据.json 内容
 * 铁律：
 * - 未填写字段严格显示为【未填写】，绝不自动补全或编造事实
 * - SHA-256 不可用时，Markdown/TXT 严格显示为【SHA-256 不可用】，JSON 中 sha256Full/sha256Short 为 null 且 hashStatus 为 "UNAVAILABLE"
 */
export function generateArchiveDocuments(
  facts: CaseBasicFacts,
  items: EvidenceItem[],
  validation: ValidationResult,
  archiveNameMap: Map<string, string>,
  exportedAtIso: string
): {
  markdownContent: string;
  txtContent: string;
  jsonMetadataString: string;
} {
  const chronologicalItems = buildChronologicalTimeline(items);

  const mockBannerLine = facts.isMockTestCase
    ? `> 【虚构测试标识】当前导出的数据包含内置虚构测试样本（${facts.mockCaseLabel || '虚构测试案例'}），仅用于功能演示与防错自测，不可作为真实售后申诉凭证提交。\n`
    : '';

  const checkSummaryLines: string[] = [];
  if (validation.isClean) {
    checkSummaryLines.push('- 检查状态：全部通过（0 个阻断性错误，0 个完整性提醒）');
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

  // 构建 Markdown 内容
  const mdLines: string[] = [
    '# 电商售后举证事实时间线与证据索引',
    '',
    '> 【纯本地离线整理合规声明】本工具仅在浏览器本地整理资料，不上传任何数据，不自动编造事实。导出压缩包仅供本地归档与人工核对，请解压后按平台要求上传原图。原始凭证文件保持字节级（Byte-for-Byte）无损一致。',
    ...(mockBannerLine ? [mockBannerLine.trimEnd()] : []),
    '',
    `导出生成时间：${exportedAtIso}`,
    '',
    '## 一、案件基本事实汇总',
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
      const shortHashDisplay = formatDisplaySha256(item.sha256Short, item.isHashFallback);
      mdLines.push(
        `${idx + 1}. **发生时间：${formatDisplayTimestamp(item.timestamp)}** | **证据编号：[${formatStrictField(item.evidenceCode)}]** | **分类：${formatStrictField(item.category)}**`
      );
      mdLines.push(`   - **证据名称**：${formatStrictField(item.title)}`);
      mdLines.push(`   - **证据具体说明**：${formatStrictField(item.description)}`);
      mdLines.push(
        `   - **原始文件与校验**：${item.originalFileName}（精确大小：${formatExactBytes(item.byteSize)}，SHA-256 前8位：${shortHashDisplay}，包内路径：\`证据原件/${archiveFile}\`）`
      );
    });
  }

  mdLines.push(
    '',
    '## 四、证据索引表（按当前凭证列表顺序排列）',
    '',
    '| 序号 | 证据编号 | 证据名称 | 凭证分类 | 对应发生时间 | 证据具体说明 | 包内归档文件名 | 原始文件名 | 精确字节数 | SHA-256 校验值 |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |'
  );

  if (items.length === 0) {
    mdLines.push(
      '| - | 【未填写】 | 【未填写】 | 【未填写】 | 【未填写】 | 【未填写】 | - | - | 0 Bytes | - |'
    );
  } else {
    items.forEach((item, idx) => {
      const archiveFile = archiveNameMap.get(item.id) || item.originalFileName;
      const fullHashDisplay = formatDisplaySha256(item.sha256Full, item.isHashFallback);
      const escapeMdCell = (val: string) => val.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
      mdLines.push(
        `| ${idx + 1} | ${escapeMdCell(formatStrictField(item.evidenceCode))} | ${escapeMdCell(formatStrictField(item.title))} | ${escapeMdCell(formatStrictField(item.category))} | ${escapeMdCell(formatDisplayTimestamp(item.timestamp))} | ${escapeMdCell(formatStrictField(item.description))} | \`证据原件/${escapeMdCell(archiveFile)}\` | ${escapeMdCell(item.originalFileName)} | ${formatExactBytes(item.byteSize)} | \`${fullHashDisplay}\` |`
      );
    });
  }

  const markdownContent = mdLines.join('\n') + '\n';

  // 构建 Windows 记事本友好纯文本 TXT（使用 CRLF 换行）
  const txtLines: string[] = [
    '========================================================================',
    '                电商售后举证事实时间线与证据索引（本地归档）',
    '========================================================================',
    '【合规声明】本工具仅在浏览器本地整理资料，不上传任何数据，不自动编造事实。',
    '导出压缩包仅供本地归档与人工核对，请解压后按平台要求上传原图。',
    '原始凭证文件保持字节级（Byte-for-Byte）无损一致。',
    ...(facts.isMockTestCase
      ? [
          `【虚构测试标识】当前导出的数据包含内置虚构测试样本（${facts.mockCaseLabel || '虚构测试案例'}），仅用于功能演示与防错自测。`,
        ]
      : []),
    `导出生成时间：${exportedAtIso}`,
    '------------------------------------------------------------------------',
    '【一、案件基本事实汇总】',
    `1. 案例/内部记录编号：${formatStrictField(facts.caseId)}`,
    `2. 关联订单号        ：${formatStrictField(facts.orderId)}`,
    `3. 涉及平台与争议类型：${formatStrictField(facts.platformAndDisputeType)}`,
    `4. 争议金额（元）    ：${formatStrictField(facts.disputeAmount)}`,
    `5. 案件核心事实说明  ：${formatStrictField(facts.coreFactsDescription)}`,
    `6. 我方诉求说明      ：${formatStrictField(facts.claimDemand)}`,
    '------------------------------------------------------------------------',
    '【二、确定性合规与防错检查结果摘要】',
    ...checkSummaryLines,
    '------------------------------------------------------------------------',
    '【三、事实时间线（按对应发生时间升序排列）】',
  ];

  if (chronologicalItems.length === 0) {
    txtLines.push('  （未上传任何凭证）');
  } else {
    chronologicalItems.forEach((item, idx) => {
      const archiveFile = archiveNameMap.get(item.id) || item.originalFileName;
      const shortHashDisplay = formatDisplaySha256(item.sha256Short, item.isHashFallback);
      txtLines.push(
        `[${idx + 1}] 发生时间：${formatDisplayTimestamp(item.timestamp)} | 证据编号：${formatStrictField(item.evidenceCode)} | 分类：${formatStrictField(item.category)}`
      );
      txtLines.push(`    证据名称    ：${formatStrictField(item.title)}`);
      txtLines.push(`    证据具体说明：${formatStrictField(item.description)}`);
      txtLines.push(
        `    原始文件信息：${item.originalFileName} | 精确字节数：${formatExactBytes(item.byteSize)} | SHA-256前8位：${shortHashDisplay}`
      );
      txtLines.push(`    包内归档路径：证据原件/${archiveFile}`);
      txtLines.push('');
    });
  }

  txtLines.push(
    '------------------------------------------------------------------------',
    '【四、证据索引表（按当前凭证列表顺序排列）】'
  );

  if (items.length === 0) {
    txtLines.push('  （未上传任何凭证）');
  } else {
    items.forEach((item, idx) => {
      const archiveFile = archiveNameMap.get(item.id) || item.originalFileName;
      const fullHashDisplay = formatDisplaySha256(item.sha256Full, item.isHashFallback);
      txtLines.push(`● 序号 ${idx + 1} | 证据编号：${formatStrictField(item.evidenceCode)}`);
      txtLines.push(`  - 证据名称      ：${formatStrictField(item.title)}`);
      txtLines.push(`  - 凭证分类      ：${formatStrictField(item.category)}`);
      txtLines.push(`  - 对应发生时间  ：${formatDisplayTimestamp(item.timestamp)}`);
      txtLines.push(`  - 证据具体说明  ：${formatStrictField(item.description)}`);
      txtLines.push(`  - 包内归档文件名：证据原件/${archiveFile}`);
      txtLines.push(`  - 原始文件名    ：${item.originalFileName}`);
      txtLines.push(`  - 精确字节数    ：${formatExactBytes(item.byteSize)} (${item.byteSize})`);
      txtLines.push(`  - SHA-256 校验值：${fullHashDisplay}`);
      txtLines.push('');
    });
  }

  const txtContent = txtLines.join('\r\n') + '\r\n';

  // 构建 01_结构化归档元数据.json（不含图片 Base64，仅含文本与文件哈希）
  const structuredJson = {
    schemaVersion: 'V0.1.1-LOCAL-OFFLINE',
    complianceDeclaration:
      '本工具仅在浏览器本地整理资料，不上传任何数据，不自动编造事实。导出压缩包仅供本地归档与人工核对，请解压后按平台要求上传原图。',
    isMockTestCase: Boolean(facts.isMockTestCase),
    mockCaseLabel: facts.mockCaseLabel || null,
    exportedAt: exportedAtIso,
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
      return {
        timelineRank: idx + 1,
        evidenceCode: formatStrictField(item.evidenceCode),
        timestamp: formatDisplayTimestamp(item.timestamp),
        title: formatStrictField(item.title),
        category: formatStrictField(item.category),
        description: formatStrictField(item.description),
        archiveRelativePath: `证据原件/${archiveNameMap.get(item.id) || item.originalFileName}`,
        originalFileName: item.originalFileName,
        exactByteSize: item.byteSize,
        sha256Full: isUnavailable ? null : item.sha256Full,
        sha256Short: isUnavailable ? null : item.sha256Short,
        hashStatus: isUnavailable ? 'UNAVAILABLE' : 'OK',
      };
    }),
    evidenceIndexByListOrder: items.map((item, idx) => {
      const isUnavailable = Boolean(item.isHashFallback || !item.sha256Full);
      return {
        listOrder: idx + 1,
        evidenceCode: formatStrictField(item.evidenceCode),
        title: formatStrictField(item.title),
        category: formatStrictField(item.category),
        timestamp: formatDisplayTimestamp(item.timestamp),
        description: formatStrictField(item.description),
        archiveRelativePath: `证据原件/${archiveNameMap.get(item.id) || item.originalFileName}`,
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
    markdownContent,
    txtContent,
    jsonMetadataString: JSON.stringify(structuredJson, null, 2),
  };
}

/**
 * 构建包含无损原始凭证文件的本地 ZIP 二进制包
 * 直接从原始 File 对象读取 ArrayBuffer 写入 JSZip（兼容浏览器与 Node.js 测试环境，严禁经过 Canvas 重绘或压缩）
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
  const zip = new JSZip();
  const archiveNameMap = buildArchiveFilenameMap(items);
  const exportedAtIso = exportDate.toLocaleString('zh-CN', { hour12: false });

  const { markdownContent, txtContent, jsonMetadataString } = generateArchiveDocuments(
    facts,
    items,
    validation,
    archiveNameMap,
    exportedAtIso
  );

  // 写入根目录下的索引与结构化归档文件
  zip.file('00_举证事实时间线与证据索引.md', markdownContent);
  zip.file('00_举证事实时间线与证据索引.txt', txtContent);
  zip.file('01_结构化归档元数据.json', jsonMetadataString);

  // 写入 证据原件/ 文件夹（直接读取原始 File 对象的二进制字节写入，确保 Byte-for-Byte 100% 一致）
  const originalsFolder = zip.folder('证据原件');
  if (originalsFolder) {
    for (const item of items) {
      const archiveFileName = archiveNameMap.get(item.id) || item.originalFileName;
      const rawArrayBuffer = await item.rawFile.arrayBuffer();
      originalsFolder.file(archiveFileName, rawArrayBuffer);
    }
  }

  const safeCaseId = sanitizeFilenameSegment(facts.caseId, '未填写案例编号');
  const zipFilename = `售后举证包_${safeCaseId}_${formatZipTimestamp(exportDate)}.zip`;
  const zipArrayBuffer = await zip.generateAsync({ type: 'arraybuffer' });
  const zipBlob = new Blob([zipArrayBuffer], { type: 'application/zip' });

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

/**
 * 3.1 ZIP 导出支持 Windows 原生“另存为”对话框（window.showSaveFilePicker）与平滑回退
 * - 若当前运行环境支持 window.showSaveFilePicker（Chromium / Edge WebView2 原生支持）：呼出 Windows 原生“另存为”对话框
 * - 若用户主动取消对话框（AbortError）：静默中止不报错（返回 { cancelled: true }）
 * - 若环境不支持或处于跨域 iframe 受限沙箱：自动平滑回退到 URL.createObjectURL + <a download> 下载方式
 */
export async function saveZipBlobToUserDisk(
  zipBlob: Blob,
  suggestedFilename: string
): Promise<{
  cancelled: boolean;
  method: 'file-picker' | 'anchor-download';
}> {
  type SaveFilePickerWindow = Window & {
    showSaveFilePicker?: (options?: {
      suggestedName?: string;
      types?: Array<{
        description: string;
        accept: Record<string, string[]>;
      }>;
    }) => Promise<{
      createWritable: () => Promise<{
        write: (data: Blob) => Promise<void>;
        close: () => Promise<void>;
      }>;
    }>;
  };

  const win =
    typeof window !== 'undefined' ? (window as SaveFilePickerWindow) : undefined;

  if (win && typeof win.showSaveFilePicker === 'function') {
    try {
      const fileHandle = await win.showSaveFilePicker({
        suggestedName: suggestedFilename,
        types: [
          {
            description: 'ZIP 归档压缩包',
            accept: { 'application/zip': ['.zip'] },
          },
        ],
      });
      const writable = await fileHandle.createWritable();
      await writable.write(zipBlob);
      await writable.close();
      return {
        cancelled: false,
        method: 'file-picker',
      };
    } catch (err) {
      const errName =
        err && typeof err === 'object' && 'name' in err
          ? String((err as { name?: unknown }).name)
          : '';
      // 用户主动点击“取消”关闭另存为对话框，静默中止不报错
      if (errName === 'AbortError') {
        return {
          cancelled: true,
          method: 'file-picker',
        };
      }
      // 若因跨域 iframe SecurityError 等原因无法调用 showSaveFilePicker，平滑回退至 <a download>
    }
  }

  triggerBrowserDownload(zipBlob, suggestedFilename);
  return {
    cancelled: false,
    method: 'anchor-download',
  };
}

