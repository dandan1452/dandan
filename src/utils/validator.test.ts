import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import {
  validateWorkspace,
  validateUploadedFile,
  verifyImageMagicBytes,
  verifyMediaMagicBytes,
  renumberEvidenceItems,
  sortEvidenceByTimestampAsc,
  formatStrictField,
  formatDisplayTimestamp,
  parseTimestampMs,
  MAX_SINGLE_FILE_BYTES,
  MAX_SINGLE_IMAGE_BYTES,
  MAX_SINGLE_VIDEO_BYTES,
  MAX_TOTAL_WORKSPACE_BYTES,
  SHORTAGE_DISPUTE_HINT_STORAGE_KEY,
  SHORTAGE_EVIDENCE_HINT_TEXT,
  SHORTAGE_EVIDENCE_DISCLAIMER_TEXT,
  MAGIC_BYTES_BOUNDARY_DECLARATION_TEXT,
  isShortageOrQuantityDispute,
  shouldShowShortageEvidenceHint,
  evaluateExportGate,
  ConcurrentUploadCoordinator,
  BLOB_FALLBACK_MAX_BYTES,
  BLOB_FALLBACK_EXCEEDED_MESSAGE,
  RECOMMENDED_BLOB_FALLBACK_MAX_BYTES,
  computeTotalRawEvidenceBytes,
} from './validator';
import {
  buildArchiveFilenameMap,
  buildEvidenceZipPackage,
  streamEvidenceZipToWritable,
  exportEvidenceZipToDisk,
  saveZipBlobToUserDisk,
  generateArchiveDocuments,
  computeFileSha256,
  StreamingSha256,
} from './cryptoAndZip';
import {
  generateMockCaseOne,
  generateMockCaseTwo,
  createEmptyCaseFacts,
  createDeterministicPngBytes,
  createDeterministicMp4Bytes,
  createDeterministicMovBytes,
  createDeterministicWebmBytes,
} from './mockCases';
import {
  ACTIVE_WORKSPACE_KEY,
  SimulatedIndexedDBAdapter,
  WorkspacePersistenceManager,
} from './workspaceStorage';
import { extractClipboardImageFiles } from './clipboardHelper';
import {
  CURRENT_CACHE_NAME,
  getObsoleteCacheNames,
  shouldCacheSameOriginAsset,
  verifyPngBinaryHeader,
  verifyIcoBinaryHeader,
  isTauriDesktopEnv,
} from './pwaLogic';
import { EvidenceItem, EVIDENCE_TAG_PRESETS } from '../types/evidence';

test('1. 真实 buildEvidenceZipPackage() 端到端闭环测试：验证无损打包、解压、SHA-256 100% 一致与 JSON 元数据', async () => {
  const { facts, items } = await generateMockCaseOne();
  const validation = validateWorkspace(facts, items);
  assert.equal(validation.isClean, true);

  const fixedDate = new Date('2026-05-06T15:30:00');
  const { zipBlob, zipFilename, archiveNameMap } = await buildEvidenceZipPackage(
    facts,
    items,
    validation,
    fixedDate
  );

  assert.ok(zipFilename.startsWith('售后举证包_'), 'ZIP 文件名应符合规范前缀');
  assert.ok(zipFilename.endsWith('.zip'), 'ZIP 文件名应以 .zip 结尾');
  assert.ok(zipBlob.size > 0, '生成的 zipBlob 大小必须大于 0');

  // 将真实返回的 zipBlob 转换为 ArrayBuffer 并使用 JSZip 解压
  const zipBuffer = await zipBlob.arrayBuffer();
  const loadedZip = await JSZip.loadAsync(zipBuffer);

  // 验证根目录严格只有四项式说明文件（00_阅读说明.txt, 01_案件基本事实说明.txt, 02_证据目录.txt, 03_证据材料/），严禁包含旧版冗余文件
  const readmeEntry = loadedZip.file('00_阅读说明.txt');
  const factsEntry = loadedZip.file('01_案件基本事实说明.txt');
  const catalogEntry = loadedZip.file('02_证据目录.txt');
  assert.ok(readmeEntry, 'ZIP 内必须包含 00_阅读说明.txt');
  assert.ok(factsEntry, 'ZIP 内必须包含 01_案件基本事实说明.txt');
  assert.ok(catalogEntry, 'ZIP 内必须包含 02_证据目录.txt');
  assert.equal(
    loadedZip.file('00_举证事实时间线与证据索引.md'),
    null,
    'ZIP 根目录严禁包含旧版冗余文件 00_举证事实时间线与证据索引.md'
  );
  assert.equal(
    loadedZip.file('00_举证事实时间线与证据索引.txt'),
    null,
    'ZIP 根目录严禁包含旧版冗余文件 00_举证事实时间线与证据索引.txt'
  );
  assert.equal(
    loadedZip.file('01_结构化归档元数据.json'),
    null,
    'ZIP 根目录严禁包含旧版冗余文件 01_结构化归档元数据.json'
  );

  // 逐一解压 03_证据材料/ 下的每个文件，比对 byteLength 与重新计算的 SHA-256 与原始 File 100% 一致
  for (const item of items) {
    const expectedArchiveName = archiveNameMap.get(item.id)!;
    const fileEntry = loadedZip.file(`03_证据材料/${expectedArchiveName}`);
    assert.ok(
      fileEntry,
      `ZIP 内应存在归档文件 03_证据材料/${expectedArchiveName}`
    );

    const extractedBuffer = await fileEntry.async('arraybuffer');
    assert.equal(
      extractedBuffer.byteLength,
      item.byteSize,
      `解压后文件 ${expectedArchiveName} 字节长度必须与原始 File (item.byteSize) 100% 一致`
    );

    const extractedFile = new File([extractedBuffer], item.originalFileName, {
      type: item.rawFile.type,
    });
    const recomputed = await computeFileSha256(extractedFile);
    assert.equal(
      recomputed.sha256Full,
      item.sha256Full,
      `解压后文件 ${expectedArchiveName} 的 SHA-256 必须与原始 File 100% 一致`
    );
  }

  // 解析解压出的四项式归档文本并校验内容与换行格式
  const readmeRawText = await readmeEntry.async('string');
  const factsRawText = await factsEntry.async('string');
  const catalogRawText = await catalogEntry.async('string');
  assert.ok(readmeRawText.includes('03_证据材料'), '00_阅读说明.txt 应包含 03_证据材料 说明');
  assert.ok(
    readmeRawText.includes(MAGIC_BYTES_BOUNDARY_DECLARATION_TEXT),
    '00_阅读说明.txt 应包含 64 字节 Magic Bytes 筛查技术边界声明'
  );
  assert.ok(factsRawText.includes(facts.caseId), '01_案件基本事实说明.txt 应包含案件编号');
  assert.ok(catalogRawText.includes(facts.caseId), '02_证据目录.txt 应包含案件编号');
  assert.ok(catalogRawText.includes('\r\n'), '02_证据目录.txt 应使用 Windows 兼容 CRLF 换行');

  // 同时校验 generateArchiveDocuments() 返回的结构化 JSON 元数据（供 UI 预览与导出审计使用）
  const { markdownContent, jsonMetadataString } = generateArchiveDocuments(
    facts,
    items,
    validation,
    archiveNameMap,
    fixedDate.toLocaleString('zh-CN', { hour12: false })
  );
  assert.ok(markdownContent.includes(facts.caseId));
  const parsedJson = JSON.parse(jsonMetadataString);
  assert.equal(parsedJson.schemaVersion, 'V0.3.3-LOCAL-OFFLINE');
  assert.equal(parsedJson.caseBasicFacts.caseId, facts.caseId);
  assert.equal(parsedJson.deterministicValidationSummary.isClean, true);
  assert.equal(parsedJson.evidenceIndexByListOrder.length, 3);
  for (const entry of parsedJson.evidenceIndexByListOrder) {
    assert.equal(entry.hashStatus, 'OK');
    assert.equal(typeof entry.sha256Full, 'string');
    assert.equal(entry.sha256Full.length, 64);
  }
});

test('2. SHA-256 不可用（降级）场景专项测试：严禁伪造哈希、严禁用文件名/大小判重、必须报 HASH_CHECK_UNAVAILABLE', async () => {
  const { facts } = await generateMockCaseOne();
  const payloadA = new Uint8Array([10, 20, 30, 40, 50, 60]);
  const payloadB = new Uint8Array([99, 88, 77, 66, 55, 44]); // 字节长度相同但内容不同

  const file1 = new File([payloadA], 'same.png', { type: 'image/png' });
  const file2 = new File([payloadB], 'same.png', { type: 'image/png' });

  const hash1 = await computeFileSha256(file1, { forceUnavailable: true });
  const hash2 = await computeFileSha256(file2, { forceUnavailable: true });

  assert.equal(hash1.sha256Full, null);
  assert.equal(hash1.sha256Short, null);
  assert.equal(hash1.isHashFallback, true);
  assert.equal(hash2.sha256Full, null);
  assert.equal(hash2.isHashFallback, true);

  const degradedItems: EvidenceItem[] = [
    {
      id: 'deg-1',
      evidenceCode: '001',
      title: '凭证一',
      evidenceTag: '其他',
      category: '其他凭证',
      timestamp: '2026-05-01T10:00',
      description: '说明一',
      rawFile: file1,
      previewUrl: '',
      originalFileName: file1.name,
      byteSize: file1.size,
      sha256Full: hash1.sha256Full,
      sha256Short: hash1.sha256Short,
      isHashFallback: hash1.isHashFallback,
    },
    {
      id: 'deg-2',
      evidenceCode: '002',
      title: '凭证二',
      evidenceTag: '其他',
      category: '其他凭证',
      timestamp: '2026-05-01T11:00',
      description: '说明二',
      rawFile: file2,
      previewUrl: '',
      originalFileName: file2.name,
      byteSize: file2.size,
      sha256Full: hash2.sha256Full,
      sha256Short: hash2.sha256Short,
      isHashFallback: hash2.isHashFallback,
    },
  ];

  const validation = validateWorkspace(facts, degradedItems);

  assert.equal(
    validation.errors.some((e) => e.code === 'DUPLICATE_FILE_HASH'),
    false,
    'SHA-256 不可用时严禁使用文件名或大小误判 DUPLICATE_FILE_HASH'
  );

  assert.equal(validation.isClean, false);
  const hashWarn = validation.warnings.find(
    (w) => w.code === 'HASH_CHECK_UNAVAILABLE'
  );
  assert.ok(hashWarn, '必须报出 HASH_CHECK_UNAVAILABLE 警告');
  assert.ok(
    hashWarn.message.includes('重复文件校验不完整'),
    '警告文案必须提示重复文件校验不完整'
  );

  const { zipBlob, archiveNameMap } = await buildEvidenceZipPackage(
    facts,
    degradedItems,
    validation,
    new Date('2026-05-06T16:00:00')
  );
  const loadedZip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
  assert.ok(loadedZip.file('00_阅读说明.txt'));
  assert.ok(loadedZip.file('01_案件基本事实说明.txt'));
  assert.equal(loadedZip.file('00_举证事实时间线与证据索引.md'), null);
  assert.equal(loadedZip.file('01_结构化归档元数据.json'), null);

  const catalogText = await loadedZip.file('02_证据目录.txt')!.async('string');
  const { markdownContent, txtContent, jsonMetadataString } =
    generateArchiveDocuments(
      facts,
      degradedItems,
      validation,
      archiveNameMap,
      '2026/05/06 16:00:00'
    );
  const jsonObj = JSON.parse(jsonMetadataString);

  assert.ok(
    catalogText.includes('【SHA-256 不可用】'),
    '02_证据目录.txt 必须标注【SHA-256 不可用】'
  );
  assert.ok(
    markdownContent.includes('【SHA-256 不可用】'),
    'Markdown 必须标注【SHA-256 不可用】'
  );
  assert.ok(
    txtContent.includes('【SHA-256 不可用】'),
    'TXT 必须标注【SHA-256 不可用】'
  );
  assert.equal(jsonObj.evidenceIndexByListOrder[0].sha256Full, null);
  assert.equal(jsonObj.evidenceIndexByListOrder[0].sha256Short, null);
  assert.equal(jsonObj.evidenceIndexByListOrder[0].hashStatus, 'UNAVAILABLE');
});

test('3. 非空但无效的时间格式拦截测试：禁止无效时间导致 isClean === true', async () => {
  assert.equal(parseTimestampMs(''), null);
  assert.equal(parseTimestampMs('2026-99-99invalid'), null);
  assert.equal(parseTimestampMs('2026-13-45T10:00'), null);
  assert.equal(parseTimestampMs('2026-02-30T10:00'), null);
  assert.equal(parseTimestampMs('invalid-time'), null);
  assert.equal(parseTimestampMs('昨天'), null);
  assert.ok(parseTimestampMs('2026-05-01T14:15') !== null);

  const { facts, items } = await generateMockCaseOne();
  items[0].timestamp = '2026-99-99invalid';

  const result = validateWorkspace(facts, items);
  assert.equal(result.isClean, false, '存在无效时间格式时 isClean 必须为 false');

  const invalidTimeWarn = result.warnings.find(
    (w) => w.code === 'INVALID_EVIDENCE_TIMESTAMP'
  );
  assert.ok(invalidTimeWarn, '必须报出 INVALID_EVIDENCE_TIMESTAMP 警告');
  assert.ok(
    invalidTimeWarn.title.includes('存在无法解析的无效时间格式'),
    '警告标题应明确提示存在无法解析的无效时间格式'
  );

  assert.equal(
    formatDisplayTimestamp('2026-99-99invalid'),
    '2026-99-99invalid（【无效时间格式】）'
  );
});

test('4. 空白工作区纯净度测试：createEmptyCaseFacts() 严禁预填任何争议类型', () => {
  const emptyFacts = createEmptyCaseFacts();
  assert.equal(emptyFacts.caseId, '');
  assert.equal(emptyFacts.orderId, '');
  assert.equal(
    emptyFacts.platformAndDisputeType,
    '',
    'platformAndDisputeType 必须初始化为空字符串 ""'
  );
  assert.equal(emptyFacts.disputeAmount, '');
  assert.equal(emptyFacts.coreFactsDescription, '');
  assert.equal(emptyFacts.claimDemand, '');
  assert.equal(emptyFacts.isMockTestCase, false);

  const validation = validateWorkspace(emptyFacts, []);
  assert.equal(validation.isClean, false);
  const errorCodes = validation.errors.map((e) => e.code);
  assert.ok(errorCodes.includes('MISSING_CASE_ID'));
  assert.ok(errorCodes.includes('MISSING_DISPUTE_TYPE'));
  assert.ok(errorCodes.includes('MISSING_CORE_FACTS'));
  assert.ok(errorCodes.includes('EMPTY_EVIDENCE_LIST'));
});

test('5. Windows 大小写不敏感文件名防冲突与重复编号测试：覆盖场景 A（多份编号/标题/文件名仅大小写不同）与场景 B（特殊字符清洗后落入相同前缀且文件名仅大小写不同）', async () => {
  const { facts } = await generateMockCaseOne();

  const createTestEvidenceItem = async (
    id: string,
    evidenceCode: string,
    title: string,
    originalFileName: string,
    bytes: number[]
  ): Promise<EvidenceItem> => {
    const rawFile = new File([new Uint8Array(bytes)], originalFileName, {
      type: originalFileName.toLowerCase().endsWith('.jpg')
        ? 'image/jpeg'
        : 'image/png',
    });
    const hash = await computeFileSha256(rawFile);
    return {
      id,
      evidenceCode,
      title,
      evidenceTag: title,
      category: '聊天沟通记录',
      timestamp: '2026-05-01T10:00',
      description: `${id} 说明`,
      rawFile,
      previewUrl: '',
      originalFileName,
      byteSize: rawFile.size,
      sha256Full: hash.sha256Full,
      sha256Short: hash.sha256Short,
      isHashFallback: hash.isHashFallback,
    };
  };

  const itemA1 = await createTestEvidenceItem(
    'sceneA-1',
    'e01',
    'Chat',
    'Photo.JPG',
    [11, 22, 33, 44]
  );
  const itemA2 = await createTestEvidenceItem(
    'sceneA-2',
    'E01',
    'chat',
    'photo.jpg',
    [55, 66, 77, 88, 99]
  );
  const itemA3 = await createTestEvidenceItem(
    'sceneA-3',
    'e01',
    'CHAT',
    'PHOTO.JPG',
    [101, 102, 103, 104, 105, 106]
  );

  const itemB1 = await createTestEvidenceItem(
    'sceneB-1',
    'E02/A*',
    'Order:?Info',
    'a.png',
    [201, 202, 203]
  );
  const itemB2 = await createTestEvidenceItem(
    'sceneB-2',
    'e02:a?',
    'order/|info',
    'A.PNG',
    [204, 205, 206, 207]
  );
  const itemB3 = await createTestEvidenceItem(
    'sceneB-3',
    'E03',
    'Proof',
    'a.png',
    [211, 212]
  );
  const itemB4 = await createTestEvidenceItem(
    'sceneB-4',
    'e03',
    'Proof',
    'a.png',
    [213, 214, 215]
  );
  const itemB5 = await createTestEvidenceItem(
    'sceneB-5',
    '003:dup2',
    'proof',
    'A.PNG',
    [216, 217, 218, 219]
  );

  const allItems: EvidenceItem[] = [
    itemA1,
    itemA2,
    itemA3,
    itemB1,
    itemB2,
    itemB3,
    itemB4,
    itemB5,
  ];

  const archiveMap = buildArchiveFilenameMap(allItems);
  assert.equal(archiveMap.size, allItems.length);

  const lowerCaseNameSet = new Set(
    Array.from(archiveMap.values()).map((name) => name.toLowerCase())
  );
  assert.equal(
    lowerCaseNameSet.size,
    allItems.length,
    'Windows 大小写不敏感文件系统下，所有归档文件名转小写后的唯一集合数量必须严格等于凭证总数量（100% 零冲突）'
  );

  assert.ok(archiveMap.get('sceneA-2')!.includes('_dup2'));
  assert.ok(archiveMap.get('sceneA-3')!.includes('_dup3'));
  assert.ok(archiveMap.get('sceneB-2')!.includes('_dup2'));
  assert.ok(archiveMap.get('sceneB-5')!.includes('_dup2'));

  const validation = validateWorkspace(facts, allItems);
  const dupCodeErr = validation.errors.find(
    (e) => e.code === 'DUPLICATE_EVIDENCE_CODE'
  );
  assert.ok(dupCodeErr, 'e01 与 E01 必须触发大小写不敏感的重复编号错误');

  const { zipBlob } = await buildEvidenceZipPackage(
    facts,
    allItems,
    validation,
    new Date('2026-05-06T18:00:00')
  );
  const loadedZip = await JSZip.loadAsync(await zipBlob.arrayBuffer());

  const extractedEvidenceFiles = Object.keys(loadedZip.files).filter(
    (p) => p.startsWith('03_证据材料/') && !loadedZip.files[p].dir
  );
  assert.equal(
    extractedEvidenceFiles.length,
    allItems.length,
    '解压后 03_证据材料/ 目录下的文件数量必须严格等于凭证总数量'
  );

  for (const item of allItems) {
    const archiveFileName = archiveMap.get(item.id)!;
    const zipEntry = loadedZip.file(`03_证据材料/${archiveFileName}`);
    assert.ok(zipEntry, `ZIP 包中必须存在 03_证据材料/${archiveFileName}`);

    const extractedBytes = new Uint8Array(await zipEntry.async('arraybuffer'));
    const originalBytes = new Uint8Array(await item.rawFile.arrayBuffer());
    assert.deepEqual(
      extractedBytes,
      originalBytes,
      `凭证 ${item.id} (${archiveFileName}) 解压后的二进制字节必须与原始字节 100% 一致`
    );
  }
});

test('6. 非法文件类型与超大文件上传校验测试：拒绝 .exe/.pdf/0字节/图片超20MB/视频超200MB/总计超500MB，放行合法图片与视频', () => {
  assert.equal(
    validateUploadedFile(
      { name: 'malware.exe', size: 1024, type: 'application/x-msdownload' },
      0
    ).valid,
    false
  );
  assert.equal(
    validateUploadedFile(
      { name: 'statement.pdf', size: 2048, type: 'application/pdf' },
      0
    ).valid,
    false
  );
  assert.equal(
    validateUploadedFile(
      { name: 'disguised.exe', size: 1024, type: 'image/png' },
      0
    ).valid,
    false
  );

  const emptyCheck = validateUploadedFile(
    { name: 'empty.png', size: 0, type: 'image/png' },
    0
  );
  assert.equal(emptyCheck.valid, false);
  assert.ok(emptyCheck.reason?.includes('空文件'));

  const overSingleImageLimit = validateUploadedFile(
    {
      name: 'huge.jpg',
      size: MAX_SINGLE_FILE_BYTES + 1,
      type: 'image/jpeg',
    },
    0
  );
  assert.equal(overSingleImageLimit.valid, false);
  assert.ok(overSingleImageLimit.reason?.includes('20 MB'));

  const overSingleVideoLimit = validateUploadedFile(
    {
      name: 'huge_unboxing.mp4',
      size: MAX_SINGLE_VIDEO_BYTES + 1,
      type: 'video/mp4',
    },
    0
  );
  assert.equal(overSingleVideoLimit.valid, false);
  assert.ok(overSingleVideoLimit.reason?.includes('200 MB'));

  const overTotalLimit = validateUploadedFile(
    {
      name: 'extra.png',
      size: 5 * 1024 * 1024,
      type: 'image/png',
    },
    MAX_TOTAL_WORKSPACE_BYTES - 2 * 1024 * 1024
  );
  assert.equal(overTotalLimit.valid, false);
  assert.ok(overTotalLimit.reason?.includes('500 MB'));

  assert.equal(
    validateUploadedFile(
      { name: 'evidence_01.png', size: 45120, type: 'image/png' },
      0
    ).valid,
    true
  );
  assert.equal(
    validateUploadedFile(
      { name: 'pack_video.mp4', size: 35 * 1024 * 1024, type: 'video/mp4' },
      45120
    ).valid,
    true
  );
});

test('7. 内置案例二（异常样本）与辅助函数回归测试', async () => {
  const { facts, items } = await generateMockCaseTwo();
  const validation = validateWorkspace(facts, items);
  assert.equal(validation.isClean, false);

  const errorCodes = validation.errors.map((e) => e.code);
  assert.ok(errorCodes.includes('DUPLICATE_FILE_HASH'));
  assert.ok(errorCodes.includes('DUPLICATE_EVIDENCE_CODE'));

  const warningCodes = validation.warnings.map((w) => w.code);
  assert.ok(warningCodes.includes('MISSING_EVIDENCE_DESCRIPTION'));
  assert.ok(warningCodes.includes('MISSING_EVIDENCE_TIMESTAMP'));
  assert.ok(warningCodes.includes('TIMELINE_ORDER_INVERSION'));

  const archiveMap = buildArchiveFilenameMap(items);
  const { markdownContent, txtContent } = generateArchiveDocuments(
    facts,
    items,
    validation,
    archiveMap,
    '2026-05-06 10:00:00'
  );
  assert.ok(markdownContent.includes('【未填写】'));
  assert.ok(txtContent.includes('【未填写】'));

  const sorted = sortEvidenceByTimestampAsc(items);
  const renumbered = renumberEvidenceItems(sorted);
  assert.deepEqual(
    renumbered.map((i) => i.evidenceCode),
    ['001', '002', '003', '004']
  );
  assert.equal(formatStrictField(''), '【未填写】');
});

test('8. IndexedDB 自动暂存、恢复与图片二进制 100% 完整性测试', async () => {
  const adapter = new SimulatedIndexedDBAdapter();
  const manager = new WorkspacePersistenceManager(adapter);

  const { facts, items } = await generateMockCaseOne();
  assert.equal(items.length, 3);

  const itemsWithTempBlobUrl = items.map((item, idx) => ({
    ...item,
    previewUrl: `blob:http://localhost:3000/temp-object-url-${idx}`,
  }));

  const saveRes = await manager.saveDraft(facts, itemsWithTempBlobUrl);
  assert.equal(saveRes.ok, true);
  if (saveRes.ok) {
    assert.equal(saveRes.revision, 1);
    assert.equal(saveRes.superseded, false);
    assert.ok(saveRes.savedAt.length > 0, '必须返回有效的 savedAt ISO 时间戳');
  }

  const rawStoredRecord = adapter.peekRawRecord();
  assert.ok(rawStoredRecord, '底层存储必须存在 ACTIVE_WORKSPACE_V0_2 记录');
  assert.equal(rawStoredRecord.schemaVersion, '0.3.3');
  for (const rawItem of rawStoredRecord.items) {
    assert.equal(
      'previewUrl' in rawItem,
      false,
      '绝对禁止将临时 blob: previewUrl 写入 IndexedDB'
    );
  }

  const loadRes = await manager.loadDraft();
  assert.equal(loadRes.ok, true);
  if (loadRes.ok && loadRes.draft) {
    assert.equal(loadRes.hasIntegrityWarning, false);
    const draft = loadRes.draft;
    assert.deepEqual(
      draft.facts,
      facts,
      '恢复出的案件基本事实必须与保存前 100% 一致'
    );
    assert.equal(draft.items.length, 3);

    for (let i = 0; i < items.length; i++) {
      const origItem: EvidenceItem = items[i];
      const restoredItem: EvidenceItem = draft.items[i];

      assert.equal(
        restoredItem.byteSize,
        origItem.byteSize,
        `第 ${i + 1} 张恢复图片 byteSize 必须与保存前 100% 一致`
      );
      assert.equal(restoredItem.evidenceTag, origItem.evidenceTag);

      const origBytes = new Uint8Array(await origItem.rawFile.arrayBuffer());
      const restoredBytes = new Uint8Array(
        await restoredItem.rawFile.arrayBuffer()
      );
      assert.deepEqual(
        restoredBytes,
        origBytes,
        `第 ${i + 1} 张恢复图片的实际 arrayBuffer() 字节流必须 100% Byte-for-Byte 一致`
      );

      const recomputedHash = await computeFileSha256(restoredItem.rawFile);
      assert.equal(
        recomputedHash.sha256Full,
        origItem.sha256Full,
        `第 ${i + 1} 张恢复图片重新计算的 SHA-256 必须与保存前 100% 一致`
      );
    }
  }
});

test('9. 清空工作区同步擦除与高频连续编辑防竞态（Race Condition）测试', async () => {
  const adapter = new SimulatedIndexedDBAdapter({
    delayByRevision: {
      1: 50,
      2: 30,
      3: 10,
    },
  });
  const manager = new WorkspacePersistenceManager(adapter);
  const { facts, items } = await generateMockCaseOne();

  const factsRev1 = { ...facts, caseId: 'CASE-REV-1-OLD' };
  const factsRev2 = { ...facts, caseId: 'CASE-REV-2-MID' };
  const factsRev3 = { ...facts, caseId: 'CASE-REV-3-LATEST' };

  const p1 = manager.saveDraft(factsRev1, [items[0]]);
  const p2 = manager.saveDraft(factsRev2, [items[0], items[1]]);
  const p3 = manager.saveDraft(factsRev3, items);

  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r3.ok, true);
  if (r1.ok && r2.ok && r3.ok) {
    assert.equal(r1.superseded, true, '较慢完成的 revision 1 必须标记为被取代');
    assert.equal(r2.superseded, true, 'revision 2 必须标记为被取代');
    assert.equal(r3.superseded, false, '最新的 revision 3 必须为有效提交');
  }

  const loadedAfterRace = await manager.loadDraft();
  assert.equal(loadedAfterRace.ok, true);
  if (loadedAfterRace.ok && loadedAfterRace.draft) {
    assert.equal(loadedAfterRace.draft.revision, 3);
    assert.equal(loadedAfterRace.draft.facts.caseId, 'CASE-REV-3-LATEST');
    assert.equal(loadedAfterRace.draft.items.length, 3);
  } else {
    assert.fail('竞态保存后必须能读取到最新草稿');
  }

  const clearRes = await manager.clearDraft();
  assert.equal(clearRes.ok, true);

  const loadedAfterClear = await manager.loadDraft();
  assert.equal(loadedAfterClear.ok, true);
  if (loadedAfterClear.ok) {
    assert.equal(
      loadedAfterClear.draft,
      null,
      'clearDraft() 后草稿必须被彻底物理擦除，返回 null'
    );
  }
});

test('10. 存储空间不足（QuotaExceededError）与数据库不可用异常处理测试', async () => {
  const { facts, items } = await generateMockCaseOne();

  const quotaAdapter = new SimulatedIndexedDBAdapter({
    simulatedFailure: 'QUOTA_EXCEEDED',
  });
  const quotaManager = new WorkspacePersistenceManager(quotaAdapter);

  const quotaSaveRes = await quotaManager.saveDraft(facts, items);
  assert.equal(quotaSaveRes.ok, false);
  if (!quotaSaveRes.ok) {
    assert.equal(quotaSaveRes.errorCode, 'QUOTA_EXCEEDED');
    assert.ok(quotaSaveRes.userMessage.includes('空间不足'));
  }

  const unavailableAdapter = new SimulatedIndexedDBAdapter({
    simulatedFailure: 'DB_UNAVAILABLE',
  });
  const unavailableManager = new WorkspacePersistenceManager(
    unavailableAdapter
  );

  const unavailLoadRes = await unavailableManager.loadDraft();
  assert.equal(unavailLoadRes.ok, false);
  if (!unavailLoadRes.ok) {
    assert.equal(unavailLoadRes.errorCode, 'DB_UNAVAILABLE');
    assert.ok(unavailLoadRes.userMessage.includes('IndexedDB'));
  }

  const unavailSaveRes = await unavailableManager.saveDraft(facts, items);
  assert.equal(unavailSaveRes.ok, false);
  if (!unavailSaveRes.ok) {
    assert.equal(unavailSaveRes.errorCode, 'DB_UNAVAILABLE');
  }
});

test('11. Ctrl+V 剪贴板图片提取（与普通文字粘贴兼容）及 PWA 缓存版本管理测试', async () => {
  const plainTextClipboard = {
    items: [
      {
        kind: 'string',
        type: 'text/plain',
        getAsFile: () => null,
      },
    ],
  };
  const textExtractResult = extractClipboardImageFiles(plainTextClipboard, {
    isTextInputFocused: true,
  });
  assert.equal(
    textExtractResult.shouldIntercept,
    false,
    '纯文本粘贴事件绝不能被拦截'
  );
  assert.equal(textExtractResult.files.length, 0);

  const rawScreenshotBytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4,
  ]);
  const rawClipboardFile = new File([rawScreenshotBytes], 'image.png', {
    type: 'image/png',
  });
  const imageClipboard = {
    items: [
      {
        kind: 'file',
        type: 'image/png',
        getAsFile: () => rawClipboardFile,
      },
    ],
  };
  const fixedPasteTime = new Date('2026-05-06T14:30:22');
  const imgExtractResult = extractClipboardImageFiles(imageClipboard, {
    isTextInputFocused: false,
    now: fixedPasteTime,
  });

  assert.equal(imgExtractResult.shouldIntercept, true);
  assert.equal(imgExtractResult.files.length, 1);

  const pastedFile = imgExtractResult.files[0];
  assert.equal(
    pastedFile.name,
    'clipboard_screenshot_20260506_143022.png',
    '默认 image.png 截图必须自动赋予带时间戳的规范文件名'
  );

  const uploadCheck = validateUploadedFile(pastedFile, 0);
  assert.equal(uploadCheck.valid, true);
  const pastedHash = await computeFileSha256(pastedFile);
  assert.equal(pastedHash.isHashFallback, false);
  assert.equal(typeof pastedHash.sha256Full, 'string');
  assert.equal(pastedHash.sha256Full?.length, 64);

  const rootDir = process.cwd();
  const manifestPath = path.join(rootDir, 'public/manifest.webmanifest');
  const icon192Path = path.join(rootDir, 'public/icons/icon-192.png');
  const icon512Path = path.join(rootDir, 'public/icons/icon-512.png');
  const iconSvgPath = path.join(rootDir, 'public/icons/icon.svg');

  assert.equal(fs.existsSync(manifestPath), true, 'manifest.webmanifest 必须存在');
  assert.equal(fs.existsSync(iconSvgPath), true, 'icon.svg 必须存在');
  assert.equal(fs.existsSync(icon192Path), true, 'icon-192.png 必须存在');
  assert.equal(fs.existsSync(icon512Path), true, 'icon-512.png 必须存在');

  const manifestJson = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifestJson.name, '电商售后举证资料整理器 V0.3.3');
  assert.equal(manifestJson.short_name, '售后举证整理');
  assert.equal(manifestJson.display, 'standalone');
  assert.equal(manifestJson.theme_color, '#0F2942');

  const png192Check = verifyPngBinaryHeader(
    new Uint8Array(fs.readFileSync(icon192Path))
  );
  assert.equal(png192Check.valid, true, png192Check.reason);
  assert.equal(png192Check.width, 192);
  assert.equal(png192Check.height, 192);

  const png512Check = verifyPngBinaryHeader(
    new Uint8Array(fs.readFileSync(icon512Path))
  );
  assert.equal(png512Check.valid, true, png512Check.reason);
  assert.equal(png512Check.width, 512);
  assert.equal(png512Check.height, 512);

  // 验证 PWA 缓存清理纯函数仅清理本应用前缀 evidence-organizer- 下的旧版本
  const existingCaches = [
    'evidence-organizer-v0.1.0',
    'evidence-organizer-v0.1.1',
    'evidence-organizer-v0.2.0',
    'evidence-organizer-v0.2.1',
    'evidence-organizer-v0.2.2',
    'evidence-organizer-v0.3.0',
    'evidence-organizer-v0.3.1',
    'evidence-organizer-v0.3.2',
    CURRENT_CACHE_NAME,
    'legacy-other-cache',
  ];
  const obsoleteCaches = getObsoleteCacheNames(existingCaches);
  assert.deepEqual(obsoleteCaches, [
    'evidence-organizer-v0.1.0',
    'evidence-organizer-v0.1.1',
    'evidence-organizer-v0.2.0',
    'evidence-organizer-v0.2.1',
    'evidence-organizer-v0.2.2',
    'evidence-organizer-v0.3.0',
    'evidence-organizer-v0.3.1',
    'evidence-organizer-v0.3.2',
  ]);
  assert.equal(obsoleteCaches.includes(CURRENT_CACHE_NAME), false);
  assert.equal(obsoleteCaches.includes('legacy-other-cache'), false);
});

test('12. 恢复草稿时 SHA-256 篡改/损坏检测测试：严禁静默覆盖旧哈希，必须触发 CORRUPTED_RESTORED_FILE 阻断性错误与 hasIntegrityWarning', async () => {
  const adapter = new SimulatedIndexedDBAdapter();
  const manager = new WorkspacePersistenceManager(adapter);

  const { facts, items } = await generateMockCaseOne();
  const originalFirstSha = items[0].sha256Full;
  assert.ok(originalFirstSha && originalFirstSha.length === 64);

  const saveRes = await manager.saveDraft(facts, items);
  assert.equal(saveRes.ok, true);

  const rawStored = adapter.peekRawRecord();
  assert.ok(rawStored);
  rawStored.items[0].rawFile = new File(
    [new Uint8Array([9, 9, 9, 9, 9])],
    rawStored.items[0].originalFileName,
    { type: 'image/png' }
  );

  const loadRes = await manager.loadDraft();
  assert.equal(loadRes.ok, true);
  if (loadRes.ok && loadRes.draft) {
    assert.equal(
      loadRes.hasIntegrityWarning,
      true,
      '检测到恢复文件字节大小或 SHA-256 不一致时，hasIntegrityWarning 必须为 true'
    );

    const restoredFirst: EvidenceItem = loadRes.draft.items[0];
    assert.equal(
      restoredFirst.sha256Full,
      originalFirstSha,
      '严禁将损坏后重算出的错误哈希静默覆盖掉保存前的原始 sha256Full'
    );
    assert.ok(
      restoredFirst.integrityError &&
        restoredFirst.integrityError.includes('不一致'),
      '受损凭证条目必须标记明确的 integrityError'
    );

    const validation = validateWorkspace(
      loadRes.draft.facts,
      loadRes.draft.items
    );
    assert.equal(validation.isClean, false);
    const corruptedErr = validation.errors.find(
      (e) => e.code === 'CORRUPTED_RESTORED_FILE'
    );
    assert.ok(
      corruptedErr,
      'validateWorkspace 必须针对受损恢复文件报出 CORRUPTED_RESTORED_FILE 阻断性错误'
    );
    assert.ok(corruptedErr.relatedEvidenceIds?.includes(restoredFirst.id));
  } else {
    assert.fail('loadDraft 必须返回草稿及完整性告警');
  }
});

test('13. Service Worker 缓存前缀隔离与开发路径过滤测试：严禁误删其他应用缓存、严禁缓存 Vite 开发源码路径', () => {
  const mixedCacheNames = [
    'other-app-cache-v1',
    'workbox-precache-v2',
    'my-custom-store',
    'evidence-organizer-v0.1.0',
    'evidence-organizer-v0.2.0',
    'evidence-organizer-v0.2.2',
    'evidence-organizer-v0.3.0',
    'evidence-organizer-v0.3.1',
    'evidence-organizer-v0.3.2',
    'evidence-organizer-v0.3.3',
  ];
  const toDelete = getObsoleteCacheNames(mixedCacheNames);
  assert.deepEqual(toDelete, [
    'evidence-organizer-v0.1.0',
    'evidence-organizer-v0.2.0',
    'evidence-organizer-v0.2.2',
    'evidence-organizer-v0.3.0',
    'evidence-organizer-v0.3.1',
    'evidence-organizer-v0.3.2',
  ]);
  assert.equal(
    toDelete.includes('other-app-cache-v1'),
    false,
    '严禁删除非 evidence-organizer- 前缀的同源其他应用缓存'
  );
  assert.equal(
    toDelete.includes('workbox-precache-v2'),
    false,
    '严禁删除第三方同源缓存'
  );
  assert.equal(
    toDelete.includes('evidence-organizer-v0.3.3'),
    false,
    '严禁删除当前版本缓存'
  );

  assert.equal(shouldCacheSameOriginAsset('/src/main.tsx'), false);
  assert.equal(shouldCacheSameOriginAsset('/src/App.tsx'), false);
  assert.equal(shouldCacheSameOriginAsset('/@vite/client'), false);
  assert.equal(shouldCacheSameOriginAsset('/@react-refresh'), false);
  assert.equal(
    shouldCacheSameOriginAsset('/node_modules/.vite/deps/react.js'),
    false
  );
  assert.equal(shouldCacheSameOriginAsset('/assets/index.js.map'), false);

  assert.equal(shouldCacheSameOriginAsset('/'), true);
  assert.equal(shouldCacheSameOriginAsset('/index.html'), true);
  assert.equal(shouldCacheSameOriginAsset('/manifest.webmanifest'), true);
  assert.equal(shouldCacheSameOriginAsset('/icons/icon.svg'), true);
  assert.equal(shouldCacheSameOriginAsset('/icons/icon-192.png'), true);
  assert.equal(shouldCacheSameOriginAsset('/icons/icon-512.png'), true);
  assert.equal(shouldCacheSameOriginAsset('/assets/index-D8a9b1.js'), true);
  assert.equal(shouldCacheSameOriginAsset('/assets/index-C3f2a1.css'), true);
});

test('14. 真实图片二进制头部（Magic Bytes）校验与 .svg 拦截测试', async () => {
  const validPngBytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
  ]);
  const pngRes = verifyImageMagicBytes(validPngBytes.buffer, 'evidence.png');
  assert.equal(pngRes.valid, true);
  assert.equal(pngRes.detectedFormat, 'png');

  const validJpegBytes = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  ]);
  const jpegRes = verifyImageMagicBytes(validJpegBytes.buffer, 'photo.jpg');
  assert.equal(jpegRes.valid, true);
  assert.equal(jpegRes.detectedFormat, 'jpeg');

  const validGif89aBytes = new Uint8Array([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00,
  ]);
  const gifRes = verifyImageMagicBytes(validGif89aBytes.buffer, 'anim.gif');
  assert.equal(gifRes.valid, true);
  assert.equal(gifRes.detectedFormat, 'gif');

  const validWebpBytes = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    0x56, 0x50, 0x38, 0x20,
  ]);
  const webpRes = verifyImageMagicBytes(validWebpBytes.buffer, 'screen.webp');
  assert.equal(webpRes.valid, true);
  assert.equal(webpRes.detectedFormat, 'webp');

  const validBmpBytes = new Uint8Array([
    0x42, 0x4d, 0x36, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x36, 0x00,
  ]);
  const bmpRes = verifyImageMagicBytes(validBmpBytes.buffer, 'scan.bmp');
  assert.equal(bmpRes.valid, true);
  assert.equal(bmpRes.detectedFormat, 'bmp');

  const disguisedExeBytes = new Uint8Array([
    0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00,
  ]);
  const fakePngRes = verifyImageMagicBytes(
    disguisedExeBytes.buffer,
    'fake.png'
  );
  assert.equal(fakePngRes.valid, false);
  assert.equal(fakePngRes.detectedFormat, null);
  assert.ok(fakePngRes.reason?.includes('二进制文件头'));

  const mismatchedRes = verifyImageMagicBytes(
    validJpegBytes.buffer,
    'renamed_from_jpg.png'
  );
  assert.equal(mismatchedRes.valid, false);
  assert.equal(mismatchedRes.detectedFormat, 'jpeg');
  assert.ok(mismatchedRes.reason?.includes('不匹配'));

  const svgUploadCheck = validateUploadedFile(
    { name: 'vector.svg', size: 1024, type: 'image/svg+xml' },
    0
  );
  assert.equal(
    svgUploadCheck.valid,
    false,
    '.svg 矢量图由于可能内嵌脚本且电商平台不支持，必须被拒绝上传'
  );

  const caseOne = await generateMockCaseOne();
  const caseTwo = await generateMockCaseTwo();
  for (const item of [...caseOne.items, ...caseTwo.items]) {
    assert.ok(
      item.originalFileName.endsWith('.png'),
      `内置模拟案例文件 ${item.originalFileName} 必须为真实 .png 扩展名`
    );
    assert.equal(item.rawFile.type, 'image/png');
    const buf = await item.rawFile.slice(0, 64).arrayBuffer();
    const magicCheck = verifyImageMagicBytes(buf, item.originalFileName);
    assert.equal(
      magicCheck.valid,
      true,
      `内置模拟案例文件 ${item.originalFileName} 必须 100% 通过 verifyImageMagicBytes 校验`
    );
    assert.equal(magicCheck.detectedFormat, 'png');
  }
});

test('15. Tauri 桌面环境识别、Tauri 工程配置文件与 Windows .ico 图标完整性测试', () => {
  assert.equal(isTauriDesktopEnv(null), false);
  assert.equal(
    isTauriDesktopEnv({
      location: { protocol: 'http:', hostname: 'localhost' },
    }),
    false
  );
  assert.equal(
    isTauriDesktopEnv({
      __TAURI_INTERNALS__: {},
      location: { protocol: 'http:', hostname: 'localhost' },
    }),
    true
  );
  assert.equal(
    isTauriDesktopEnv({
      __TAURI__: {},
      location: { protocol: 'http:', hostname: 'localhost' },
    }),
    true
  );
  assert.equal(
    isTauriDesktopEnv({
      location: { protocol: 'tauri:', hostname: 'localhost' },
    }),
    true
  );
  assert.equal(
    isTauriDesktopEnv({
      location: { protocol: 'http:', hostname: 'tauri.localhost' },
    }),
    true
  );

  const rootDir = process.cwd();
  const tauriConfPath = path.join(rootDir, 'src-tauri/tauri.conf.json');
  const cargoTomlPath = path.join(rootDir, 'src-tauri/Cargo.toml');
  const mainRsPath = path.join(rootDir, 'src-tauri/src/main.rs');
  const icoPath = path.join(rootDir, 'src-tauri/icons/icon.ico');
  const workflowPath = path.join(
    rootDir,
    '.github/workflows/build-windows-exe.yml'
  );
  const batPath = path.join(rootDir, 'build-windows-installer.bat');

  assert.equal(fs.existsSync(tauriConfPath), true, 'src-tauri/tauri.conf.json 必须存在');
  assert.equal(fs.existsSync(cargoTomlPath), true, 'src-tauri/Cargo.toml 必须存在');
  assert.equal(fs.existsSync(mainRsPath), true, 'src-tauri/src/main.rs 必须存在');
  assert.equal(fs.existsSync(icoPath), true, 'src-tauri/icons/icon.ico 必须存在');
  assert.equal(
    fs.existsSync(workflowPath),
    true,
    '.github/workflows/build-windows-exe.yml 必须存在'
  );
  assert.equal(
    fs.existsSync(batPath),
    true,
    'build-windows-installer.bat 必须存在'
  );

  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
  assert.equal(tauriConf.version, '0.3.3');
  assert.equal(tauriConf.productName, '电商售后举证资料整理器');
  assert.ok(
    Array.isArray(tauriConf.bundle?.targets) &&
      tauriConf.bundle.targets.includes('nsis'),
    'tauri.conf.json 必须配置 targets 包含 nsis'
  );
  assert.ok(
    tauriConf.bundle?.windows?.nsis?.languages?.includes('SimpChinese'),
    'tauri.conf.json NSIS 配置必须包含 SimpChinese 简体中文安装界面'
  );

  const mainRsContent = fs.readFileSync(mainRsPath, 'utf8');
  assert.ok(
    mainRsContent.includes('windows_subsystem = "windows"'),
    'src-tauri/src/main.rs 必须声明 windows_subsystem = "windows" 防止弹出黑框'
  );

  const icoBytes = new Uint8Array(fs.readFileSync(icoPath));
  assert.equal(icoBytes[0], 0x00);
  assert.equal(icoBytes[1], 0x00);
  assert.equal(icoBytes[2], 0x01);
  assert.equal(icoBytes[3], 0x00);
  const icoHeaderCheck = verifyIcoBinaryHeader(icoBytes);
  assert.equal(icoHeaderCheck.valid, true, icoHeaderCheck.reason);
  assert.ok(icoHeaderCheck.imageCount >= 1);

  assert.equal(
    fs.existsSync(path.join(rootDir, 'bun.lock')),
    false,
    '项目根目录下严禁存在 bun.lock'
  );

  const packageLockPath = path.join(rootDir, 'package-lock.json');
  assert.equal(
    fs.existsSync(packageLockPath),
    true,
    '项目根目录下必须存在 package-lock.json'
  );
  const rawLockText = fs.readFileSync(packageLockPath, 'utf8');
  const lockJson = JSON.parse(rawLockText);
  assert.equal(lockJson.name, 'ecommerce-aftersales-evidence-organizer');
  assert.equal(lockJson.version, '0.3.3');
  assert.ok(
    typeof lockJson.lockfileVersion === 'number' &&
      lockJson.lockfileVersion >= 2,
    'package-lock.json lockfileVersion 必须 >= 2'
  );
  assert.ok(
    rawLockText.includes('win32-x64'),
    'package-lock.json 必须包含跨平台 win32-x64 原生可选依赖条目'
  );
});

test('16. 视频文件 Magic Bytes 校验（MP4 / MOV / WebM）、跨媒体伪装拦截与 StreamingSha256 分块流式哈希一致性测试', async () => {
  // 1. 验证合法 MP4 (ftypisom)、MOV (ftypqt  与 moov 原子头)、WebM (1A 45 DF A3) 头部放行
  const mp4Bytes = createDeterministicMp4Bytes(301, 512);
  const mp4HeaderCheck = verifyMediaMagicBytes(
    mp4Bytes.slice(0, 64).buffer,
    'warehouse_pack.mp4'
  );
  assert.equal(mp4HeaderCheck.valid, true);
  assert.equal(mp4HeaderCheck.mediaType, 'video');
  assert.equal(mp4HeaderCheck.detectedFormat, 'mp4');
  assert.equal(mp4HeaderCheck.fileFormat, 'MP4');

  const movBytes = createDeterministicMovBytes(401, 512);
  const movHeaderCheck = verifyMediaMagicBytes(
    movBytes.slice(0, 64).buffer,
    'iphone_unbox.mov'
  );
  assert.equal(movHeaderCheck.valid, true);
  assert.equal(movHeaderCheck.mediaType, 'video');
  assert.equal(movHeaderCheck.detectedFormat, 'mov');
  assert.equal(movHeaderCheck.fileFormat, 'MOV');

  // QuickTime moov atom 头部 (偏移 4..7 为 'moov')
  const moovAtomBytes = new Uint8Array(64);
  moovAtomBytes.set([0x00, 0x00, 0x00, 0x20, 0x6d, 0x6f, 0x6f, 0x76], 0);
  const moovCheck = verifyMediaMagicBytes(moovAtomBytes.buffer, 'legacy_clip.mov');
  assert.equal(moovCheck.valid, true);
  assert.equal(moovCheck.mediaType, 'video');
  assert.equal(moovCheck.detectedFormat, 'mov');

  const webmBytes = createDeterministicWebmBytes(501, 512);
  const webmHeaderCheck = verifyMediaMagicBytes(
    webmBytes.slice(0, 64).buffer,
    'screen_record.webm'
  );
  assert.equal(webmHeaderCheck.valid, true);
  assert.equal(webmHeaderCheck.mediaType, 'video');
  assert.equal(webmHeaderCheck.detectedFormat, 'webm');
  assert.equal(webmHeaderCheck.fileFormat, 'WEBM');

  // 2. 验证跨媒体伪装拦截（PNG 伪装为 .mp4、MP4 伪装为 .jpg、EXE 伪装为 .mp4）
  const pngBytes = createDeterministicPngBytes({
    seedId: 901,
    headerRgb: [10, 20, 30],
    accentRgb: [40, 50, 60],
    badgeRgb: [70, 80, 90],
  });
  const pngRenamedToMp4 = verifyMediaMagicBytes(
    pngBytes.slice(0, 64).buffer,
    'disguised_image.mp4'
  );
  assert.equal(
    pngRenamedToMp4.valid,
    false,
    'PNG 头部被改名为 .mp4 时必须被 verifyMediaMagicBytes 拒绝'
  );

  const mp4RenamedToJpg = verifyMediaMagicBytes(
    mp4Bytes.slice(0, 64).buffer,
    'disguised_video.jpg'
  );
  assert.equal(
    mp4RenamedToJpg.valid,
    false,
    'MP4 头部被改名为 .jpg 时必须被 verifyMediaMagicBytes 拒绝'
  );

  const exeBytes = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
  const exeRenamedToMp4 = verifyMediaMagicBytes(exeBytes.buffer, 'trojan.mp4');
  assert.equal(exeRenamedToMp4.valid, false);

  // 3. 验证 StreamingSha256 增量分块计算与 Web Crypto API 整块计算结果 100% 一致
  const multiBlockPayload = new Uint8Array(150 * 1024); // 150 KB 跨多个 64 字节块
  for (let i = 0; i < multiBlockPayload.length; i++) {
    multiBlockPayload[i] = (i * 73 + 19) & 0xff;
  }

  const subtleDigestBuf = await globalThis.crypto.subtle.digest(
    'SHA-256',
    multiBlockPayload
  );
  const expectedHex = Array.from(new Uint8Array(subtleDigestBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  const streamingHasher = new StreamingSha256();
  // 以非对齐的随机块大小（如 1000 字节、4097 字节）分批喂入
  let pos = 0;
  const stepSizes = [13, 64, 1024, 4097, 16384];
  let stepIdx = 0;
  while (pos < multiBlockPayload.length) {
    const step = stepSizes[stepIdx % stepSizes.length];
    const end = Math.min(pos + step, multiBlockPayload.length);
    streamingHasher.update(multiBlockPayload.subarray(pos, end));
    pos = end;
    stepIdx++;
  }
  const actualStreamingHex = streamingHasher.digestHex();
  assert.equal(
    actualStreamingHex,
    expectedHex,
    'StreamingSha256 分块增量哈希必须与 crypto.subtle.digest 整块哈希 100% 相同'
  );

  // 验证 computeFileSha256 在强制低阈值（chunkThresholdBytes: 10240）走 File.slice 分块流式通道时结果也 100% 一致
  const syntheticVideoFile = new File([multiBlockPayload], 'large_test.mp4', {
    type: 'video/mp4',
  });
  const chunkedResult = await computeFileSha256(syntheticVideoFile, {
    chunkThresholdBytes: 10 * 1024,
  });
  assert.equal(chunkedResult.isHashFallback, false);
  assert.equal(chunkedResult.sha256Full, expectedHex);
  assert.equal(chunkedResult.sha256Short, expectedHex.slice(0, 8));

  // 4. 真实构造 6 MB（6 * 1024 * 1024 字节，大于默认 4 MB 阈值，不传 chunkThresholdBytes 覆盖参数）合法 MP4 视频 File 对象，实测默认流式哈希与 ZIP 导出内存边界
  const sixMbSize = 6 * 1024 * 1024;
  const sixMbMp4Bytes = createDeterministicMp4Bytes(601, sixMbSize);
  const sixMbVideoFile = new File(
    [sixMbMp4Bytes.buffer as ArrayBuffer],
    'warehouse_full_6mb_stream.mp4',
    { type: 'video/mp4' }
  );
  assert.equal(sixMbVideoFile.size, sixMbSize);

  const heapBeforeHash = process.memoryUsage().heapUsed;
  const hashStartMs = performance.now();
  // 直接调用默认参数的 computeFileSha256（不传 options，自动触发 >4MB 的 2MB 切片流式计算）
  const defaultStreamHashRes = await computeFileSha256(sixMbVideoFile);
  const hashDurationMs = performance.now() - hashStartMs;
  const heapAfterHash = process.memoryUsage().heapUsed;

  const fullDigest6Mb = await globalThis.crypto.subtle.digest(
    'SHA-256',
    sixMbMp4Bytes.buffer as ArrayBuffer
  );
  const expected6MbHex = Array.from(new Uint8Array(fullDigest6Mb))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  assert.equal(defaultStreamHashRes.isHashFallback, false);
  assert.equal(
    defaultStreamHashRes.sha256Full,
    expected6MbHex,
    '6MB 大视频在默认阈值（>4MB）下自动触发 2MB 分片流式计算的 SHA-256 必须与整块计算 100% 一致'
  );

  // 将该 6MB 视频与一张图片一起调用 buildEvidenceZipPackage 打包并解压核验
  const { facts, items: baseItems } = await generateMockCaseOne();
  const sixMbItems: EvidenceItem[] = [
    baseItems[0],
    {
      id: 'vid-6mb-item',
      evidenceCode: '002',
      title: '6MB 仓库出库全程高清录像',
      evidenceTag: '出库打包视频',
      category: '发货打包/验货凭证',
      mediaType: 'video',
      fileFormat: 'MP4',
      durationSeconds: 45,
      previewSupported: true,
      timestamp: '2026-05-01T14:20',
      description: '6MB 连续监控视频原件无损归档测试',
      rawFile: sixMbVideoFile,
      previewUrl: '',
      originalFileName: sixMbVideoFile.name,
      byteSize: sixMbVideoFile.size,
      sha256Full: defaultStreamHashRes.sha256Full,
      sha256Short: defaultStreamHashRes.sha256Short,
      isHashFallback: false,
    },
  ];

  const heapBeforeZip = process.memoryUsage().heapUsed;
  const zipStartMs = performance.now();
  const { zipBlob: sixMbZipBlob, archiveNameMap: sixMbMap } =
    await buildEvidenceZipPackage(
      facts,
      sixMbItems,
      validateWorkspace(facts, sixMbItems),
      new Date('2026-05-06T20:00:00')
    );
  const zipDurationMs = performance.now() - zipStartMs;
  const heapAfterZip = process.memoryUsage().heapUsed;

  const loadedSixMbZip = await JSZip.loadAsync(await sixMbZipBlob.arrayBuffer());
  const expectedVidEntryName = sixMbMap.get('vid-6mb-item')!;
  const extracted6MbBuf = await loadedSixMbZip
    .file(`03_证据材料/${expectedVidEntryName}`)!
    .async('arraybuffer');
  assert.equal(extracted6MbBuf.byteLength, sixMbSize);

  const recomputed6MbAfterUnzip = await computeFileSha256(
    new File([extracted6MbBuf], sixMbVideoFile.name, { type: 'video/mp4' })
  );
  assert.equal(recomputed6MbAfterUnzip.sha256Full, expected6MbHex);

  console.log(
    `[6MB Video Benchmark] size=${sixMbSize} Bytes | streamHashTime=${hashDurationMs.toFixed(2)}ms | heapBeforeHash=${(heapBeforeHash / 1024 / 1024).toFixed(2)}MB | heapAfterHash=${(heapAfterHash / 1024 / 1024).toFixed(2)}MB | zipBuildTime=${zipDurationMs.toFixed(2)}ms | heapBeforeZip=${(heapBeforeZip / 1024 / 1024).toFixed(2)}MB | heapAfterZip=${(heapAfterZip / 1024 / 1024).toFixed(2)}MB | sha256=${expected6MbHex}`
  );
});

test('17. V0.3.0 新版四项式 ZIP 目录结构、11 项证据标签重命名、120 字符安全截断与混合图片/视频无损解压测试', async () => {
  assert.equal(EVIDENCE_TAG_PRESETS.length, 11);

  const { facts } = await generateMockCaseOne();
  const imgBytes = createDeterministicPngBytes({
    seedId: 701,
    headerRgb: [20, 40, 80],
    accentRgb: [30, 120, 200],
    badgeRgb: [10, 160, 110],
  });
  const vidBytes = createDeterministicMp4Bytes(702, 4096);

  const imgFile = new File([imgBytes.buffer as ArrayBuffer], 'scale_480g.png', {
    type: 'image/png',
  });
  // 构造一个超长文件名的视频文件（超过 150 个字符）用于验证 <= 120 字符安全截断
  const veryLongVideoName =
    'warehouse_packing_continuous_hd_camera_01_' +
    'very_long_segment_'.repeat(6) +
    'final_proof.mp4';
  const vidFile = new File([vidBytes.buffer as ArrayBuffer], veryLongVideoName, {
    type: 'video/mp4',
  });

  const imgHash = await computeFileSha256(imgFile);
  const vidHash = await computeFileSha256(vidFile);

  const mixedItems: EvidenceItem[] = [
    {
      id: 'mix-img-1',
      evidenceCode: '001',
      title: '发货称重底单',
      evidenceTag: '发货称重图',
      category: '发货打包/验货凭证',
      mediaType: 'image',
      fileFormat: 'PNG',
      durationSeconds: null,
      previewSupported: true,
      timestamp: '2026-05-01T14:10',
      description: '电子秤显示发货包裹重 480g',
      rawFile: imgFile,
      previewUrl: '',
      originalFileName: imgFile.name,
      byteSize: imgFile.size,
      sha256Full: imgHash.sha256Full,
      sha256Short: imgHash.sha256Short,
      isHashFallback: false,
    },
    {
      id: 'mix-vid-2',
      evidenceCode: '002',
      title: '出库打包全程录像',
      evidenceTag: '出库打包视频',
      category: '发货打包/验货凭证',
      mediaType: 'video',
      fileFormat: 'MP4',
      durationSeconds: 18,
      previewSupported: true,
      timestamp: '2026-05-01T14:15',
      description: '', // 故意留空，测试 02_证据目录.txt 中【未填写】
      rawFile: vidFile,
      previewUrl: '',
      originalFileName: vidFile.name,
      byteSize: vidFile.size,
      sha256Full: vidHash.sha256Full,
      sha256Short: vidHash.sha256Short,
      isHashFallback: false,
    },
  ];

  const archiveMap = buildArchiveFilenameMap(mixedItems);
  const imgArchiveName = archiveMap.get('mix-img-1')!;
  const vidArchiveName = archiveMap.get('mix-vid-2')!;

  assert.equal(imgArchiveName, '001_发货称重图_scale_480g.png');
  assert.ok(
    vidArchiveName.startsWith('002_出库打包视频_'),
    '视频归档名必须以 [3位序号]_[证据类型标签]_ 开头'
  );
  assert.ok(
    vidArchiveName.endsWith('.mp4'),
    '超长视频文件名截断后必须完整保留 .mp4 扩展名'
  );
  assert.ok(
    vidArchiveName.length <= 120,
    `归档文件名总长度必须 <= 120 字符，当前为 ${vidArchiveName.length}`
  );

  const validation = validateWorkspace(facts, mixedItems);
  const { zipBlob } = await buildEvidenceZipPackage(
    facts,
    mixedItems,
    validation,
    new Date('2026-05-06T19:00:00')
  );

  const loadedZip = await JSZip.loadAsync(await zipBlob.arrayBuffer());

  // 验证四项式核心文件
  const readmeText = await loadedZip.file('00_阅读说明.txt')!.async('string');
  const factsText = await loadedZip
    .file('01_案件基本事实说明.txt')!
    .async('string');
  const catalogText = await loadedZip.file('02_证据目录.txt')!.async('string');

  assert.ok(readmeText.includes('03_证据材料'));
  assert.ok(readmeText.includes('Byte-for-Byte'));
  assert.ok(factsText.includes(facts.caseId));
  assert.ok(catalogText.includes('图片 1 张，视频 1 个'));
  assert.ok(catalogText.includes('001_发货称重图_scale_480g.png'));
  assert.ok(catalogText.includes(`03_证据材料/${vidArchiveName}`));
  assert.ok(catalogText.includes('视频时长：00:18'));
  assert.ok(
    catalogText.includes('用户填写的文字说明：【未填写】'),
    '未填写的证据说明在 02_证据目录.txt 中必须严格显示为【未填写】'
  );

  // 验证图片与视频从 03_证据材料/ 解压后字节与 SHA-256 100% 一致
  const extractedImgBuf = await loadedZip
    .file(`03_证据材料/${imgArchiveName}`)!
    .async('arraybuffer');
  const extractedVidBuf = await loadedZip
    .file(`03_证据材料/${vidArchiveName}`)!
    .async('arraybuffer');

  assert.equal(extractedImgBuf.byteLength, imgFile.size);
  assert.equal(extractedVidBuf.byteLength, vidFile.size);
  assert.deepEqual(new Uint8Array(extractedVidBuf), vidBytes);

  // 验证选择“其他”或输入自定义标签文本时，归档文件名与 02_证据目录.txt 均正确体现
  const customTagItems: EvidenceItem[] = [
    {
      ...mixedItems[0],
      id: 'custom-other-default',
      evidenceCode: '003',
      evidenceTag: '其他',
    },
    {
      ...mixedItems[0],
      id: 'custom-other-text',
      evidenceCode: '004',
      evidenceTag: '工厂质检报告',
    },
  ];
  const customMap = buildArchiveFilenameMap(customTagItems);
  assert.equal(customMap.get('custom-other-default'), '003_其他_scale_480g.png');
  assert.equal(
    customMap.get('custom-other-text'),
    '004_工厂质检报告_scale_480g.png'
  );
  const customDocs = generateArchiveDocuments(
    facts,
    customTagItems,
    validateWorkspace(facts, customTagItems),
    customMap,
    '2026/05/06 19:00:00'
  );
  assert.ok(customDocs.catalogTxtContent.includes('2. 证据类型          ：其他'));
  assert.ok(
    customDocs.catalogTxtContent.includes('2. 证据类型          ：工厂质检报告')
  );
});

test('18. V0.2.2 旧版草稿无损迁移兼容测试：自动识别 mediaType、标记 MISSING_EVIDENCE_TAG 并在补选标签后消除', async () => {
  const adapter = new SimulatedIndexedDBAdapter();
  const manager = new WorkspacePersistenceManager(adapter);

  const { facts, items } = await generateMockCaseOne();
  const origFirst = items[0];

  // 构造模拟的 V0.2.2 旧版持久化记录（不含 mediaType、fileFormat、evidenceTag 字段）
  adapter.seedRawRecord({
    id: ACTIVE_WORKSPACE_KEY,
    schemaVersion: '0.2.2',
    revision: 5,
    updatedAt: '2026-05-06T12:00:00.000Z',
    facts,
    items: [
      {
        id: origFirst.id,
        evidenceCode: 'E01',
        title: origFirst.title,
        category: origFirst.category,
        timestamp: origFirst.timestamp,
        description: origFirst.description,
        rawFile: origFirst.rawFile,
        originalFileName: origFirst.originalFileName,
        byteSize: origFirst.byteSize,
        sha256Full: origFirst.sha256Full,
        sha256Short: origFirst.sha256Short,
        isHashFallback: false,
      },
    ],
  });

  const loadRes = await manager.loadDraft();
  assert.equal(loadRes.ok, true);
  assert.ok(loadRes.ok && loadRes.draft);

  const migratedItem = loadRes.draft.items[0];
  assert.equal(migratedItem.byteSize, origFirst.byteSize);
  assert.equal(migratedItem.sha256Full, origFirst.sha256Full);
  assert.equal(migratedItem.mediaType, 'image');
  assert.equal(migratedItem.fileFormat, 'PNG');
  assert.equal(migratedItem.evidenceTag, '');
  assert.equal(migratedItem.migratedFromLegacy, true);

  // 调用 validateWorkspace 校验恢复后的工作区，必须将 MISSING_EVIDENCE_TAG 作为阻断性错误（errors 数组，severity: 'error'）报出
  const validationBeforeTag = validateWorkspace(
    loadRes.draft.facts,
    loadRes.draft.items
  );
  assert.equal(validationBeforeTag.hasBlockingErrors, true);
  const missingTagError = validationBeforeTag.errors.find(
    (issue) => issue.code === 'MISSING_EVIDENCE_TAG'
  );
  assert.ok(
    missingTagError,
    'V0.2.2 迁移草稿未补选标签前必须在 errors 数组中触发 MISSING_EVIDENCE_TAG 阻断性错误'
  );
  assert.equal(missingTagError.severity, 'error');

  // 当用户为恢复的凭证补选标签（如 "出库打包照片"）后，该错误立即消失且 validation.isClean === true
  migratedItem.evidenceTag = '出库打包照片';
  migratedItem.migratedFromLegacy = false;
  const validationAfterTag = validateWorkspace(
    loadRes.draft.facts,
    loadRes.draft.items
  );
  assert.equal(
    [...validationAfterTag.errors, ...validationAfterTag.warnings].some(
      (issue) => issue.code === 'MISSING_EVIDENCE_TAG'
    ),
    false,
    '补选证据类型标签后 MISSING_EVIDENCE_TAG 必须立即消除'
  );
  assert.equal(validationAfterTag.isClean, true);
});

test('19. “少件/数量争议”轻量举证建议提示触发逻辑与“不再提示”状态控制测试', () => {
  // 1. 验证争议类型关键词匹配
  assert.equal(isShortageOrQuantityDispute('退货调包/少件争议'), true);
  assert.equal(isShortageOrQuantityDispute('淘宝-少件争议'), true);
  assert.equal(isShortageOrQuantityDispute('拼多多-商品数量不符'), true);
  assert.equal(isShortageOrQuantityDispute('收货后仅退款争议'), false);
  assert.equal(isShortageOrQuantityDispute('恶意售后/运费争议'), false);
  assert.equal(isShortageOrQuantityDispute(''), false);

  // 2. 验证未点击“不再提示”时正常展示，点击“不再提示”（isDismissed=true）后隐藏
  assert.equal(
    shouldShowShortageEvidenceHint('退货调包/少件争议', false),
    true
  );
  assert.equal(
    shouldShowShortageEvidenceHint('退货调包/少件争议', true),
    false,
    '当用户已点击“不再提示”（isDismissed=true）后，不应再自动弹出提示卡'
  );
  assert.equal(
    shouldShowShortageEvidenceHint('恶意售后/运费争议', false),
    false
  );

  // 3. 验证提示正文与合规免责声明完整包含关键引导信息
  assert.equal(
    SHORTAGE_DISPUTE_HINT_STORAGE_KEY,
    'DISMISSED_HINT_SHORTAGE_V0_3'
  );
  assert.ok(SHORTAGE_EVIDENCE_HINT_TEXT.includes('出库打包过程照片或连续视频'));
  assert.ok(SHORTAGE_EVIDENCE_HINT_TEXT.includes('发货称重记录'));
  assert.ok(SHORTAGE_EVIDENCE_HINT_TEXT.includes('物流揽收重量记录'));
  assert.ok(
    SHORTAGE_EVIDENCE_DISCLAIMER_TEXT.includes('非平台官方强制规则') &&
      SHORTAGE_EVIDENCE_DISCLAIMER_TEXT.includes('不代表提供后必定申诉成功')
  );
});

test('20. 多批次并发上传防竞态测试：验证三批次并发上传编号唯一性（001..006）与在途容量原子预占限制', async () => {
  // 场景 A：空工作区下，同时发起 3 个并发上传批次（每批 2 个文件，共 6 个文件），故意设置不同异步耗时模拟乱序完成
  const coordinatorA = new ConcurrentUploadCoordinator();
  coordinatorA.syncWorkspaceState(0, []);

  const makeValidPngFile = (seed: number, name: string) => {
    const bytes = createDeterministicPngBytes({
      seedId: seed,
      headerRgb: [20, 60, 120],
      accentRgb: [40, 130, 210],
      badgeRgb: [15, 170, 95],
    });
    return new File([bytes.buffer as ArrayBuffer], name, { type: 'image/png' });
  };

  const batch1 = [
    makeValidPngFile(1001, 'b1_img1.png'),
    makeValidPngFile(1002, 'b1_img2.png'),
  ];
  const batch2 = [
    makeValidPngFile(1003, 'b2_img1.png'),
    makeValidPngFile(1004, 'b2_img2.png'),
  ];
  const batch3 = [
    makeValidPngFile(1005, 'b3_img1.png'),
    makeValidPngFile(1006, 'b3_img2.png'),
  ];

  const asyncWorkerWithDelay =
    (delayMs: number) =>
    async (
      rawFile: File,
      assignedCode: string,
      idx: number
    ): Promise<EvidenceItem> => {
      await new Promise((r) => setTimeout(r, delayMs));
      const hash = await computeFileSha256(rawFile);
      return {
        id: `conc-${assignedCode}-${idx}`,
        evidenceCode: assignedCode,
        title: rawFile.name.replace(/\.[^/.]+$/, ''),
        evidenceTag: '出库打包照片',
        category: '发货打包/验货凭证',
        mediaType: 'image',
        fileFormat: 'PNG',
        durationSeconds: null,
        previewSupported: true,
        timestamp: '2026-05-01T14:00',
        description: '并发批次上传测试样本',
        rawFile,
        previewUrl: '',
        originalFileName: rawFile.name,
        byteSize: rawFile.size,
        sha256Full: hash.sha256Full,
        sha256Short: hash.sha256Short,
        isHashFallback: false,
      };
    };

  // 同时发起 3 个批次（不等待前一批完成即触发下一批）
  const [res1, res2, res3] = await Promise.all([
    coordinatorA.processUploadBatch(batch1, asyncWorkerWithDelay(25)),
    coordinatorA.processUploadBatch(batch2, asyncWorkerWithDelay(5)),
    coordinatorA.processUploadBatch(batch3, asyncWorkerWithDelay(15)),
  ]);

  assert.equal(res1.rejectedMessages.length, 0);
  assert.equal(res2.rejectedMessages.length, 0);
  assert.equal(res3.rejectedMessages.length, 0);

  const allAccepted = [
    ...res1.acceptedItems,
    ...res2.acceptedItems,
    ...res3.acceptedItems,
  ];
  assert.equal(allAccepted.length, 6, '三批次并发上传共 6 份合法文件应全部成功');

  const assignedCodes = allAccepted.map((item) => item.evidenceCode);
  assert.deepEqual(
    assignedCodes,
    ['001', '002', '003', '004', '005', '006'],
    '三批次并发上传分配的编号必须严格为 001..006，绝不能出现两个 001'
  );
  assert.equal(new Set(assignedCodes).size, 6, '所有编号必须 100% 唯一');

  const { facts } = await generateMockCaseOne();
  const validationA = validateWorkspace(facts, allAccepted);
  assert.equal(
    validationA.errors.some((e) => e.code === 'DUPLICATE_EVIDENCE_CODE'),
    false,
    '并发上传后的凭证列表严禁出现 DUPLICATE_EVIDENCE_CODE 错误'
  );
  assert.equal(validationA.isClean, true);

  // 场景 B：当工作区已占用 470MB（剩余额度 30MB）时，并发触发 3 个各含 15MB 合法 MP4 视频的上传批次
  const coordinatorB = new ConcurrentUploadCoordinator();
  const initialCommittedBytes = 470 * 1024 * 1024;
  coordinatorB.syncWorkspaceState(initialCommittedBytes, ['001', '002', '003']);

  const fifteenMbBytes = createDeterministicMp4Bytes(2001, 15 * 1024 * 1024);
  const vid15MbA = new File(
    [fifteenMbBytes.buffer as ArrayBuffer],
    'clip_a_15mb.mp4',
    { type: 'video/mp4' }
  );
  const vid15MbB = new File(
    [fifteenMbBytes.buffer as ArrayBuffer],
    'clip_b_15mb.mp4',
    { type: 'video/mp4' }
  );
  const vid15MbC = new File(
    [fifteenMbBytes.buffer as ArrayBuffer],
    'clip_c_15mb.mp4',
    { type: 'video/mp4' }
  );

  const fastVideoWorker = async (
    rawFile: File,
    assignedCode: string
  ): Promise<{ code: string; size: number }> => {
    await new Promise((r) => setTimeout(r, 10));
    return { code: assignedCode, size: rawFile.size };
  };

  const [capRes1, capRes2, capRes3] = await Promise.all([
    coordinatorB.processUploadBatch([vid15MbA], fastVideoWorker),
    coordinatorB.processUploadBatch([vid15MbB], fastVideoWorker),
    coordinatorB.processUploadBatch([vid15MbC], fastVideoWorker),
  ]);

  assert.equal(
    capRes1.acceptedItems.length,
    1,
    '第 1 批 15MB（累计 485MB <= 500MB）应放行'
  );
  assert.equal(
    capRes2.acceptedItems.length,
    1,
    '第 2 批 15MB（累计 500MB <= 500MB）应放行'
  );
  assert.equal(
    capRes3.acceptedItems.length,
    0,
    '第 3 批 15MB（累计 515MB > 500MB）必须在并发入口被在途容量预扣减机制精准拦截'
  );
  assert.equal(capRes3.rejectedMessages.length, 1);
  assert.ok(
    capRes3.rejectedMessages[0].includes('500 MB'),
    '拦截原因必须明确提示超出 500 MB 工作区累计上限'
  );
  assert.equal(
    coordinatorB.getCommittedBytes(),
    MAX_TOTAL_WORKSPACE_BYTES,
    '并发完成后已提交总容量必须严格等于 500 MB，绝不超限'
  );
  assert.equal(
    coordinatorB.getReservedInFlightBytes(),
    0,
    '所有批次完成后在途预占字节必须归零'
  );
});

test('21. 阻断性错误硬拦截测试：验证 MISSING_EVIDENCE_TAG、CORRUPTED_RESTORED_FILE 等存在时严禁绕过导出', async () => {
  const { facts, items } = await generateMockCaseOne();

  // 1. 存在 MISSING_EVIDENCE_TAG 阻断性错误时，evaluateExportGate 必须硬阻断导出
  const itemsWithMissingTag: EvidenceItem[] = items.map((item, idx) =>
    idx === 0 ? { ...item, evidenceTag: '' } : item
  );
  const valMissingTag = validateWorkspace(facts, itemsWithMissingTag);
  assert.equal(valMissingTag.hasBlockingErrors, true);
  assert.ok(
    valMissingTag.errors.some((e) => e.code === 'MISSING_EVIDENCE_TAG'),
    '未选择证据类型标签必须在 errors 中触发 MISSING_EVIDENCE_TAG'
  );

  const gateMissingTag = evaluateExportGate(
    valMissingTag,
    itemsWithMissingTag.length
  );
  assert.equal(gateMissingTag.canExportDirectly, false);
  assert.equal(
    gateMissingTag.canExportAfterWarningConfirm,
    false,
    '存在 MISSING_EVIDENCE_TAG 时严禁允许通过确认弹窗继续导出'
  );
  assert.equal(gateMissingTag.isStrictlyBlocked, true);
  assert.ok(gateMissingTag.blockReason?.includes('阻断性错误'));

  // 2. 存在 CORRUPTED_RESTORED_FILE 阻断性错误时，evaluateExportGate 必须硬阻断导出
  const itemsWithCorrupted: EvidenceItem[] = items.map((item, idx) =>
    idx === 1
      ? {
          ...item,
          integrityError:
            '本地暂存恢复校验失败：文件二进制内容或 SHA-256 指纹与保存前不一致',
        }
      : item
  );
  const valCorrupted = validateWorkspace(facts, itemsWithCorrupted);
  assert.equal(valCorrupted.hasBlockingErrors, true);
  assert.ok(
    valCorrupted.errors.some((e) => e.code === 'CORRUPTED_RESTORED_FILE')
  );

  const gateCorrupted = evaluateExportGate(
    valCorrupted,
    itemsWithCorrupted.length
  );
  assert.equal(gateCorrupted.canExportDirectly, false);
  assert.equal(
    gateCorrupted.canExportAfterWarningConfirm,
    false,
    '存在 CORRUPTED_RESTORED_FILE 时严禁允许通过确认弹窗继续导出'
  );
  assert.equal(gateCorrupted.isStrictlyBlocked, true);

  // 3. 仅存在完整性提醒（如未填写 description -> MISSING_EVIDENCE_DESCRIPTION，且 errors.length === 0）时，允许用户确认后导出
  const itemsWithWarningOnly: EvidenceItem[] = items.map((item, idx) =>
    idx === 0 ? { ...item, description: '' } : item
  );
  const valWarningOnly = validateWorkspace(facts, itemsWithWarningOnly);
  assert.equal(valWarningOnly.hasBlockingErrors, false);
  assert.equal(valWarningOnly.errors.length, 0);
  assert.ok(valWarningOnly.warnings.length > 0);

  const gateWarningOnly = evaluateExportGate(
    valWarningOnly,
    itemsWithWarningOnly.length
  );
  assert.equal(gateWarningOnly.isStrictlyBlocked, false);
  assert.equal(gateWarningOnly.canExportDirectly, false);
  assert.equal(
    gateWarningOnly.canExportAfterWarningConfirm,
    true,
    '0 个阻断错误、仅存在完整性提醒时，应允许用户确认后继续导出'
  );
  assert.equal(gateWarningOnly.blockReason, null);

  // 4. 全部校验通过（0 错误、0 警告）时，可直接导出
  const valClean = validateWorkspace(facts, items);
  const gateClean = evaluateExportGate(valClean, items.length);
  assert.equal(gateClean.canExportDirectly, true);
  assert.equal(gateClean.canExportAfterWarningConfirm, false);
  assert.equal(gateClean.isStrictlyBlocked, false);
});

/**
 * 从磁盘上的 ZIP 文件中解析 Central Directory 与 Local File Header，
 * 定位指定条目并按 2MB 分片流式读取解压前（STORE 模式即原始字节）数据计算 SHA-256
 */
function verifyZipFileStoredEntryStreaming(
  zipFilePath: string,
  expectedEntryPath: string
): {
  allEntryNames: string[];
  extractedByteLength: number;
  extractedSha256Hex: string;
} {
  const fd = fs.openSync(zipFilePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const fileSize = stat.size;
    const tailReadSize = Math.min(fileSize, 65557);
    const tailBuf = Buffer.alloc(tailReadSize);
    fs.readSync(fd, tailBuf, 0, tailReadSize, fileSize - tailReadSize);

    // 从尾部反向查找 End of Central Directory 签名 0x06054b50 (PK\x05\x06)
    let eocdPos = -1;
    for (let i = tailReadSize - 22; i >= 0; i--) {
      if (tailBuf.readUInt32LE(i) === 0x06054b50) {
        eocdPos = i;
        break;
      }
    }
    assert.ok(eocdPos >= 0, 'ZIP 文件尾部必须存在有效的 EOCD (PK\\x05\\x06) 签名');

    const totalEntries = tailBuf.readUInt16LE(eocdPos + 10);
    const cdSize = tailBuf.readUInt32LE(eocdPos + 12);
    const cdOffset = tailBuf.readUInt32LE(eocdPos + 16);

    const cdBuf = Buffer.alloc(cdSize);
    fs.readSync(fd, cdBuf, 0, cdSize, cdOffset);

    const allEntryNames: string[] = [];
    let targetLocalHeaderOffset = -1;
    let targetUncompressedSize = -1;
    let targetCompressionMethod = -1;

    let ptr = 0;
    for (let idx = 0; idx < totalEntries; idx++) {
      const sig = cdBuf.readUInt32LE(ptr);
      assert.equal(sig, 0x02014b50, 'Central Directory 条目签名必须为 PK\\x01\\x02');
      const compressionMethod = cdBuf.readUInt16LE(ptr + 10);
      const compressedSize = cdBuf.readUInt32LE(ptr + 20);
      const uncompressedSize = cdBuf.readUInt32LE(ptr + 24);
      const fileNameLen = cdBuf.readUInt16LE(ptr + 28);
      const extraLen = cdBuf.readUInt16LE(ptr + 30);
      const commentLen = cdBuf.readUInt16LE(ptr + 32);
      const localHeaderOffset = cdBuf.readUInt32LE(ptr + 42);

      const entryName = cdBuf
        .subarray(ptr + 46, ptr + 46 + fileNameLen)
        .toString('utf8');
      allEntryNames.push(entryName);

      if (entryName === expectedEntryPath) {
        targetLocalHeaderOffset = localHeaderOffset;
        targetUncompressedSize = uncompressedSize;
        targetCompressionMethod = compressionMethod;
        assert.equal(
          compressedSize,
          uncompressedSize,
          '视频条目采用 STORE 模式时 compressedSize 必须等于 uncompressedSize'
        );
      }

      ptr += 46 + fileNameLen + extraLen + commentLen;
    }

    assert.ok(
      targetLocalHeaderOffset >= 0,
      `Central Directory 中必须包含目标条目 ${expectedEntryPath}`
    );
    assert.equal(
      targetCompressionMethod,
      0,
      `视频条目 ${expectedEntryPath} 压缩方式必须为 0 (STORE)`
    );

    const localHeaderBuf = Buffer.alloc(30);
    fs.readSync(fd, localHeaderBuf, 0, 30, targetLocalHeaderOffset);
    assert.equal(
      localHeaderBuf.readUInt32LE(0),
      0x04034b50,
      'Local File Header 签名必须为 PK\\x03\\x04'
    );
    const localNameLen = localHeaderBuf.readUInt16LE(26);
    const localExtraLen = localHeaderBuf.readUInt16LE(28);
    const dataStartOffset =
      targetLocalHeaderOffset + 30 + localNameLen + localExtraLen;

    const hasher = new StreamingSha256();
    const sliceBuf = Buffer.alloc(2 * 1024 * 1024);
    let remaining = targetUncompressedSize;
    let readOffset = dataStartOffset;
    let totalRead = 0;

    while (remaining > 0) {
      const toRead = Math.min(sliceBuf.length, remaining);
      const bytesRead = fs.readSync(fd, sliceBuf, 0, toRead, readOffset);
      assert.ok(bytesRead > 0, '从 ZIP 读取 STORE 条目数据流不应提前结束');
      hasher.update(
        new Uint8Array(sliceBuf.buffer, sliceBuf.byteOffset, bytesRead)
      );
      remaining -= bytesRead;
      readOffset += bytesRead;
      totalRead += bytesRead;
    }

    return {
      allEntryNames,
      extractedByteLength: totalRead,
      extractedSha256Hex: hasher.digestHex(),
    };
  } finally {
    fs.closeSync(fd);
  }
}

test('22. IndexedDB 元数据与二进制分离存储测试及 100MB / 200MB / 500MB 分级流式 ZIP 导出实测', async () => {
  // 子测试 A：验证添加 1 份视频凭证后，连续 5 次修改案件事实/证据标签/证据说明，大视频二进制仅在首次添加时写入 1 次（blobWriteCount === 1）
  const adapter = new SimulatedIndexedDBAdapter();
  const manager = new WorkspacePersistenceManager(adapter);
  const { facts: initialFacts } = await generateMockCaseOne();

  const oneMbVideoBytes = createDeterministicMp4Bytes(2201, 1024 * 1024);
  const oneMbVideoFile = new File(
    [oneMbVideoBytes.buffer as ArrayBuffer],
    'packing_1mb.mp4',
    { type: 'video/mp4' }
  );
  const oneMbHash = await computeFileSha256(oneMbVideoFile);

  let currentFacts = { ...initialFacts };
  let currentItems: EvidenceItem[] = [
    {
      id: 'sep-video-1',
      evidenceCode: '001',
      title: '初始视频标题',
      evidenceTag: '其他',
      category: '其他凭证',
      mediaType: 'video',
      fileFormat: 'MP4',
      durationSeconds: 12,
      previewSupported: true,
      timestamp: '2026-05-01T10:00',
      description: '初始文字说明',
      rawFile: oneMbVideoFile,
      previewUrl: 'blob:http://localhost:3000/mock-video-1',
      originalFileName: oneMbVideoFile.name,
      byteSize: oneMbVideoFile.size,
      sha256Full: oneMbHash.sha256Full,
      sha256Short: oneMbHash.sha256Short,
      isHashFallback: false,
    },
  ];

  // 第 1 次保存（首次添加视频）
  const firstSave = await manager.saveDraft(currentFacts, currentItems);
  assert.equal(firstSave.ok, true);
  assert.equal(manager.getBlobWriteCount(), 1);
  assert.equal(adapter.getBlobWriteCount(), 1);
  assert.equal(adapter.getMetadataWriteCount(), 1);
  assert.equal(
    adapter.peekRawRecord()?.items[0].rawFile,
    undefined,
    'workspace_drafts 元数据表中的条目绝不应重复内嵌大体积 rawFile'
  );
  assert.ok(
    adapter.peekBlobRecord('sep-video-1')?.rawFile,
    'evidence_blobs 独立二进制表中必须存在 sep-video-1 的 rawFile'
  );

  // 连续 5 次修改元数据（案件编号、证据标签、证据说明、标题、诉求说明）
  const metadataEdits: Array<() => void> = [
    () => {
      currentFacts = { ...currentFacts, caseId: 'CASE-20260506-EDIT-1' };
    },
    () => {
      currentItems = currentItems.map((it) => ({
        ...it,
        evidenceTag: '出库打包视频',
      }));
    },
    () => {
      currentItems = currentItems.map((it) => ({
        ...it,
        description: '修改后的详细视频举证说明（第 3 次编辑）',
      }));
    },
    () => {
      currentItems = currentItems.map((it) => ({
        ...it,
        title: '修改后的高清出库打包视频标题（第 4 次编辑）',
      }));
    },
    () => {
      currentFacts = {
        ...currentFacts,
        claimDemand: '请求平台核实打包视频并驳回仅退款（第 5 次编辑）',
      };
    },
  ];

  for (const applyEdit of metadataEdits) {
    applyEdit();
    const editSaveRes = await manager.saveDraft(currentFacts, currentItems);
    assert.equal(editSaveRes.ok, true);
  }

  assert.equal(
    adapter.getMetadataWriteCount(),
    6,
    '1 次初始保存 + 5 次元数据编辑应共触发 6 次轻量元数据写入'
  );
  assert.equal(
    manager.getBlobWriteCount(),
    1,
    '连续 5 次修改元数据期间，大视频二进制写入次数必须严格保持为 1（0 次重复写入）'
  );
  assert.equal(adapter.getBlobWriteCount(), 1);

  const restoredAfterEdits = await manager.loadDraft();
  assert.equal(restoredAfterEdits.ok, true);
  assert.ok(restoredAfterEdits.ok && restoredAfterEdits.draft);
  assert.equal(
    restoredAfterEdits.draft.facts.caseId,
    'CASE-20260506-EDIT-1'
  );
  assert.equal(
    restoredAfterEdits.draft.items[0].evidenceTag,
    '出库打包视频'
  );
  assert.equal(
    restoredAfterEdits.draft.items[0].byteSize,
    oneMbVideoFile.size
  );
  assert.equal(
    restoredAfterEdits.draft.items[0].sha256Full,
    oneMbHash.sha256Full
  );

  // 子测试 B：100MB / 200MB / 500MB 分级流式 ZIP 导出实测与 SHA-256 100% 校验
  const tiersMb = [100, 200, 500];
  for (const tierMb of tiersMb) {
    const tierBytes = tierMb * 1024 * 1024;
    const videoPayload = createDeterministicMp4Bytes(3000 + tierMb, tierBytes);
    const videoFile = new File(
      [videoPayload.buffer as ArrayBuffer],
      `benchmark_${tierMb}mb_video.mp4`,
      { type: 'video/mp4' }
    );
    assert.equal(videoFile.size, tierBytes);

    const hashStart = performance.now();
    const expectedHash = await computeFileSha256(videoFile);
    const hashMs = performance.now() - hashStart;
    assert.equal(expectedHash.isHashFallback, false);
    assert.equal(expectedHash.sha256Full?.length, 64);

    const tierItems: EvidenceItem[] = [
      {
        id: `bench-${tierMb}mb`,
        evidenceCode: '001',
        title: `${tierMb}MB 实测视频原件`,
        evidenceTag: '出库打包视频',
        category: '发货打包/验货凭证',
        mediaType: 'video',
        fileFormat: 'MP4',
        durationSeconds: 120,
        previewSupported: true,
        timestamp: '2026-05-01T15:00',
        description: `${tierMb}MB 分级流式 ZIP 导出实测`,
        rawFile: videoFile,
        previewUrl: '',
        originalFileName: videoFile.name,
        byteSize: videoFile.size,
        sha256Full: expectedHash.sha256Full,
        sha256Short: expectedHash.sha256Short,
        isHashFallback: false,
      },
    ];

    const tierValidation = validateWorkspace(initialFacts, tierItems);
    assert.equal(tierValidation.isClean, true);

    const tmpZipPath = path.join(
      '/tmp',
      `aftersales_stream_bench_${tierMb}mb_${Date.now()}.zip`
    );
    const outFd = fs.openSync(tmpZipPath, 'w');

    const memBefore = process.memoryUsage();
    let peakRssDuringStream = memBefore.rss;
    let peakHeapDuringStream = memBefore.heapUsed;
    const streamStart = performance.now();

    try {
      const streamRes = await streamEvidenceZipToWritable(
        initialFacts,
        tierItems,
        tierValidation,
        {
          write: (chunk: Uint8Array) => {
            fs.writeSync(outFd, chunk);
            const curMem = process.memoryUsage();
            if (curMem.rss > peakRssDuringStream) {
              peakRssDuringStream = curMem.rss;
            }
            if (curMem.heapUsed > peakHeapDuringStream) {
              peakHeapDuringStream = curMem.heapUsed;
            }
          },
          close: () => {
            try {
              fs.closeSync(outFd);
            } catch {
              // already closed
            }
          },
        },
        new Date('2026-05-06T21:00:00')
      );

      const streamDurationMs = performance.now() - streamStart;
      const memAfter = process.memoryUsage();

      assert.ok(
        streamRes.totalBytesWritten > tierBytes,
        `${tierMb}MB 流式导出 ZIP 总字节数必须大于原始视频字节数`
      );

      const expectedArchiveFileName = streamRes.archiveNameMap.get(
        `bench-${tierMb}mb`
      )!;
      const expectedZipEntryPath = `03_证据材料/${expectedArchiveFileName}`;

      // 从磁盘上的真实 ZIP 文件解析 Central Directory + Local File Header 并流式校验视频条目的字节长度与 SHA-256
      const verified = verifyZipFileStoredEntryStreaming(
        tmpZipPath,
        expectedZipEntryPath
      );

      assert.ok(verified.allEntryNames.includes('00_阅读说明.txt'));
      assert.ok(verified.allEntryNames.includes('01_案件基本事实说明.txt'));
      assert.ok(verified.allEntryNames.includes('02_证据目录.txt'));
      assert.equal(
        verified.extractedByteLength,
        tierBytes,
        `${tierMb}MB 视频从流式导出的 ZIP 中提取出的字节数必须与原文件 100% 一致`
      );
      assert.equal(
        verified.extractedSha256Hex,
        expectedHash.sha256Full,
        `${tierMb}MB 视频从流式导出的 ZIP 中提取出的 SHA-256 必须与原文件 100% 一致`
      );

      console.log(
        `[Graded Streaming ZIP Benchmark - ${tierMb}MB] mode=streamEvidenceZipToWritable | inputBytes=${tierBytes} | zipBytes=${streamRes.totalBytesWritten} | chunkCount=${streamRes.chunkCount} | hashTimeMs=${hashMs.toFixed(1)} | zipStreamTimeMs=${streamDurationMs.toFixed(1)} | rssBeforeMB=${(memBefore.rss / 1024 / 1024).toFixed(1)} | rssAfterMB=${(memAfter.rss / 1024 / 1024).toFixed(1)} | peakRssMB=${(peakRssDuringStream / 1024 / 1024).toFixed(1)} | heapBeforeMB=${(memBefore.heapUsed / 1024 / 1024).toFixed(1)} | heapAfterMB=${(memAfter.heapUsed / 1024 / 1024).toFixed(1)} | peakHeapMB=${(peakHeapDuringStream / 1024 / 1024).toFixed(1)} | sha256Match=true (${verified.extractedSha256Hex.slice(0, 16)}...)`
      );
    } finally {
      try {
        fs.unlinkSync(tmpZipPath);
      } catch {
        // ignore cleanup error
      }
    }

    // 对比验证普通浏览器内存 Blob 回退模式（buildEvidenceZipPackage）：
    // P1-02 新安全边界：<= 200MiB（100MiB、200MiB）放行构建；> 200MiB（如 500MiB）必须在入口第一行被硬拦截抛出 BLOB_FALLBACK_EXCEEDED_MESSAGE
    if (tierBytes <= BLOB_FALLBACK_MAX_BYTES) {
      const fbMemBefore = process.memoryUsage();
      const fbStart = performance.now();
      const fbRes = await buildEvidenceZipPackage(
        initialFacts,
        tierItems,
        tierValidation,
        new Date('2026-05-06T21:00:00')
      );
      const fbDurationMs = performance.now() - fbStart;
      const fbMemAfter = process.memoryUsage();
      assert.ok(fbRes.zipBlob.size > tierBytes);
      console.log(
        `[Graded Fallback Blob ZIP Benchmark - ${tierMb}MB] mode=buildEvidenceZipPackage | inputBytes=${tierBytes} | zipBlobBytes=${fbRes.zipBlob.size} | zipBuildTimeMs=${fbDurationMs.toFixed(1)} | rssBeforeMB=${(fbMemBefore.rss / 1024 / 1024).toFixed(1)} | rssAfterMB=${(fbMemAfter.rss / 1024 / 1024).toFixed(1)} | heapBeforeMB=${(fbMemBefore.heapUsed / 1024 / 1024).toFixed(1)} | heapAfterMB=${(fbMemAfter.heapUsed / 1024 / 1024).toFixed(1)} | status=PASS (<=200MiB allowed)`
      );
    } else {
      await assert.rejects(
        async () => {
          await buildEvidenceZipPackage(
            initialFacts,
            tierItems,
            tierValidation,
            new Date('2026-05-06T21:00:00')
          );
        },
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.equal(err.message, BLOB_FALLBACK_EXCEEDED_MESSAGE);
          assert.ok(err.message.includes('200MiB'));
          return true;
        },
        `${tierMb}MB 超出 200MiB 回退上限时，buildEvidenceZipPackage 必须在入口立即阻断`
      );
      console.log(
        `[Graded Fallback Blob ZIP Hard Guard - ${tierMb}MB] mode=buildEvidenceZipPackage | inputBytes=${tierBytes} | maxAllowedBytes=${BLOB_FALLBACK_MAX_BYTES} | status=BLOCKED_AS_EXPECTED (P1-02 >200MiB hard limit)`
      );
    }
  }
});

test('23. P1-01 & P1-02 流式导出失败禁回退、writable.abort() 清理与回退模式 200MiB 硬上限拦截测试', async () => {
  const { facts, items } = await generateMockCaseOne();
  const validation = validateWorkspace(facts, items);
  assert.equal(validation.isClean, true);
  assert.equal(BLOB_FALLBACK_MAX_BYTES, 200 * 1024 * 1024);
  assert.equal(RECOMMENDED_BLOB_FALLBACK_MAX_BYTES, 200 * 1024 * 1024);

  // 分支 1：showSaveFilePicker 不存在（undefined）且原始证据总大小 <= 200MiB -> 允许走内存回退导出（验证常规样本与 200MiB 精确边界值）
  const fallbackSmallRes = await exportEvidenceZipToDisk(
    facts,
    items,
    validation,
    new Date('2026-05-06T21:30:00'),
    { showSaveFilePicker: undefined }
  );
  assert.equal(fallbackSmallRes.cancelled, false);
  assert.equal(fallbackSmallRes.exportMode, 'fallback-blob');
  assert.equal(fallbackSmallRes.mode, 'fallback-blob-download');
  assert.ok(fallbackSmallRes.totalBytesWritten > 0);

  // 分支 2：showSaveFilePicker 不存在（undefined）且原始证据总大小 > 200MiB（验证 200MiB + 1B 与 500MiB）
  // 必须在读取任何文件字节之前立即抛出 BLOB_FALLBACK_EXCEEDED_MESSAGE
  for (const overBytes of [
    BLOB_FALLBACK_MAX_BYTES + 1, // 209,715,201 Bytes (200MiB + 1B)
    500 * 1024 * 1024, // 524,288,000 Bytes (500MiB)
  ]) {
    let sliceReadCount = 0;
    let arrayBufferReadCount = 0;
    const guardFile = {
      name: `huge_${overBytes}.mp4`,
      size: overBytes,
      type: 'video/mp4',
      slice: () => {
        sliceReadCount += 1;
        throw new Error('严禁在超过 200MiB 回退上限时调用 rawFile.slice 读取文件');
      },
      arrayBuffer: async () => {
        arrayBufferReadCount += 1;
        throw new Error(
          '严禁在超过 200MiB 回退上限时调用 rawFile.arrayBuffer 读取文件'
        );
      },
    } as unknown as File;

    const overLimitItems: EvidenceItem[] = [
      {
        ...items[0],
        id: `over-${overBytes}`,
        mediaType: 'video',
        fileFormat: 'MP4',
        rawFile: guardFile,
        byteSize: overBytes,
      },
    ];
    assert.equal(computeTotalRawEvidenceBytes(overLimitItems), overBytes);

    // 拦截点 1：直接调用 buildEvidenceZipPackage
    await assert.rejects(
      async () => {
        await buildEvidenceZipPackage(facts, overLimitItems, validation);
      },
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, BLOB_FALLBACK_EXCEEDED_MESSAGE);
        assert.ok(err.message.includes('200MiB'));
        return true;
      }
    );
    assert.equal(
      sliceReadCount,
      0,
      `buildEvidenceZipPackage 在 ${overBytes} Bytes 时必须在读取任何切片前硬拦截`
    );
    assert.equal(arrayBufferReadCount, 0);

    // 拦截点 2：通过 exportEvidenceZipToDisk（无 showSaveFilePicker）调用
    await assert.rejects(
      async () => {
        await exportEvidenceZipToDisk(
          facts,
          overLimitItems,
          validation,
          new Date(),
          { showSaveFilePicker: undefined }
        );
      },
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, BLOB_FALLBACK_EXCEEDED_MESSAGE);
        return true;
      }
    );
    assert.equal(sliceReadCount, 0);
    assert.equal(arrayBufferReadCount, 0);
  }

  // 分支 3：showSaveFilePicker 存在，但用户点击取消（抛出 AbortError）-> 返回 cancelled: true，绝不触发回退或报错
  const abortPickerWindow = {
    showSaveFilePicker: async () => {
      const abortErr = new Error('The user aborted a request.');
      abortErr.name = 'AbortError';
      throw abortErr;
    },
  };
  const cancelRes = await exportEvidenceZipToDisk(
    facts,
    items,
    validation,
    new Date('2026-05-06T21:35:00'),
    abortPickerWindow
  );
  assert.equal(cancelRes.cancelled, true);
  assert.equal(cancelRes.exportMode, 'cancelled');
  assert.equal(cancelRes.totalBytesWritten, 0);

  // 分支 4：showSaveFilePicker 存在，流式写入中途 writable.write() 抛错 -> 必须调用 writable.abort() 清理半成品文件，并直接向上抛出异常，严禁回退调用 buildEvidenceZipPackage
  let writeCallCount = 0;
  let abortCallCount = 0;
  let closeCallCount = 0;
  const writeFailPickerWindow = {
    showSaveFilePicker: async () => ({
      createWritable: async () => ({
        write: async () => {
          writeCallCount += 1;
          if (writeCallCount >= 2) {
            throw new Error('ENOSPC: 磁盘空间不足，流式写入中断');
          }
        },
        close: async () => {
          closeCallCount += 1;
        },
        abort: async () => {
          abortCallCount += 1;
        },
      }),
    }),
  };

  await assert.rejects(
    async () => {
      await exportEvidenceZipToDisk(
        facts,
        items,
        validation,
        new Date('2026-05-06T21:40:00'),
        writeFailPickerWindow
      );
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(
        err.message.includes('流式导出写入磁盘失败'),
        `错误消息应包含“流式导出写入磁盘失败”，实际为：${err.message}`
      );
      assert.ok(err.message.includes('ENOSPC: 磁盘空间不足'));
      return true;
    }
  );
  assert.equal(
    abortCallCount,
    1,
    'writable.write() 失败时必须调用 1 次 writable.abort() 清理磁盘上的半成品文件'
  );
  assert.equal(closeCallCount, 0, '写入失败时不应完成正常 close()');

  // 分支 5：showSaveFilePicker 存在，流式写入完成但 writable.close() 抛错 -> 直接向上抛出异常，严禁回退内存 Blob
  let closeFailAbortCalls = 0;
  const closeFailPickerWindow = {
    showSaveFilePicker: async () => ({
      createWritable: async () => ({
        write: async () => {
          // write succeeds
        },
        close: async () => {
          throw new Error('EIO: 关闭文件流句柄时发生磁盘硬件 I/O 错误');
        },
        abort: async () => {
          closeFailAbortCalls += 1;
        },
      }),
    }),
  };

  await assert.rejects(
    async () => {
      await exportEvidenceZipToDisk(
        facts,
        items,
        validation,
        new Date('2026-05-06T21:45:00'),
        closeFailPickerWindow
      );
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes('流式导出写入磁盘失败'));
      assert.ok(err.message.includes('EIO: 关闭文件流句柄时发生磁盘硬件 I/O 错误'));
      return true;
    }
  );
  assert.equal(closeFailAbortCalls, 1);

  // 分支 6：showSaveFilePicker 自身抛出非 AbortError（如 SecurityError）或 createWritable() 抛出权限错误 -> 直接抛出异常，严禁回退内存 Blob
  const securityErrorPickerWindow = {
    showSaveFilePicker: async () => {
      const secErr = new Error('SecurityError: 文件选择器被系统安全策略拦截');
      secErr.name = 'SecurityError';
      throw secErr;
    },
  };
  await assert.rejects(
    async () => {
      await exportEvidenceZipToDisk(
        facts,
        items,
        validation,
        new Date(),
        securityErrorPickerWindow
      );
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes('流式导出写入磁盘失败'));
      assert.ok(err.message.includes('SecurityError'));
      return true;
    }
  );

  const createWritableErrorPickerWindow = {
    showSaveFilePicker: async () => ({
      createWritable: async () => {
        const permErr = new Error('NotAllowedError: 目标路径无写入权限');
        permErr.name = 'NotAllowedError';
        throw permErr;
      },
    }),
  };
  await assert.rejects(
    async () => {
      await exportEvidenceZipToDisk(
        facts,
        items,
        validation,
        new Date(),
        createWritableErrorPickerWindow
      );
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes('流式导出写入磁盘失败'));
      assert.ok(err.message.includes('NotAllowedError'));
      return true;
    }
  );

  // 补充验证向下兼容函数 saveZipBlobToUserDisk 同样遵循非 AbortError 严禁静默回退
  await assert.rejects(
    async () => {
      await saveZipBlobToUserDisk(
        new Blob([new Uint8Array([1, 2, 3])]),
        'test.zip',
        createWritableErrorPickerWindow
      );
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes('流式导出写入磁盘失败'));
      return true;
    }
  );
});

test('24. P1-03 上传中途清空/切换工作区竞态与 uploadGeneration 取消机制测试', async () => {
  const makeTestPngFile = (seed: number, name: string) => {
    const bytes = createDeterministicPngBytes({
      seedId: seed,
      headerRgb: [30, 80, 140],
      accentRgb: [60, 140, 220],
      badgeRgb: [20, 160, 100],
    });
    return new File([bytes.buffer as ArrayBuffer], name, { type: 'image/png' });
  };

  // 额外验证：computeFileSha256 在大文件（> 4MB）分块读取期间收到 AbortSignal 时立即中止并抛出 AbortError
  const sixMbVideoBytes = createDeterministicMp4Bytes(2400, 6 * 1024 * 1024);
  let sliceCallsDuringHash = 0;
  const abortControllerForHash = new AbortController();
  const instrumentedSixMbFile = {
    name: 'abortable_6mb.mp4',
    size: sixMbVideoBytes.byteLength,
    type: 'video/mp4',
    slice: (start: number, end: number) => {
      sliceCallsDuringHash += 1;
      if (sliceCallsDuringHash === 1) {
        // 第 1 个 2MB 分片读取时触发 abort，后续第 2、第 3 个分片绝不应继续读取
        abortControllerForHash.abort();
      }
      return new Blob([(sixMbVideoBytes.buffer as ArrayBuffer).slice(start, end)]);
    },
    arrayBuffer: async () => sixMbVideoBytes.buffer as ArrayBuffer,
  } as unknown as File;

  await assert.rejects(
    async () => {
      await computeFileSha256(instrumentedSixMbFile, {
        signal: abortControllerForHash.signal,
      });
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.name, 'AbortError');
      return true;
    }
  );
  assert.equal(
    sliceCallsDuringHash,
    1,
    '触发 AbortSignal 后 computeFileSha256 必须在第 1 个分片后立即中断，不再读取剩余分片'
  );

  // 子测试 A & B：发起慢速上传批次 -> 在途期间调用 invalidatePendingUploads()（模拟点击“清空工作区”）-> 立即发起新批次上传
  // 验证：
  // 1) 旧批次返回结果为空且 invalidated === true，已创建的临时 previewUrl 被自动 revokeObjectURL；
  // 2) 清空后立即上传的新批次编号严格从 001 开始（001, 002），绝不会变成 003；
  // 3) 旧批次延迟完成或失败后，绝不污染新代次的 committedBytes、reservedInFlightBytes 与编号游标。
  const coordinatorAB = new ConcurrentUploadCoordinator();
  const revokedUrls: string[] = [];
  const origRevoke = URL.revokeObjectURL;
  URL.revokeObjectURL = (url: string) => {
    revokedUrls.push(url);
    try {
      origRevoke.call(URL, url);
    } catch {
      // ignore
    }
  };

  try {
    const staleBatchFiles = [
      makeTestPngFile(2401, 'stale_1.png'),
      makeTestPngFile(2402, 'stale_2.png'),
    ];
    const freshBatchFiles = [
      makeTestPngFile(2403, 'fresh_1.png'),
      makeTestPngFile(2404, 'fresh_2.png'),
    ];

    const initialGen = coordinatorAB.getUploadGeneration();

    // 启动慢速旧批次（每个文件耗时 45ms，模拟大视频哈希计算中）
    const stalePromise = coordinatorAB.processUploadBatch<EvidenceItem>(
      staleBatchFiles,
      async (rawFile, assignedCode, idx) => {
        await new Promise((r) => setTimeout(r, 45));
        const hash = await computeFileSha256(rawFile);
        return {
          id: `stale-${assignedCode}-${idx}`,
          evidenceCode: assignedCode,
          title: rawFile.name,
          evidenceTag: '出库打包照片',
          category: '发货打包/验货凭证',
          mediaType: 'image',
          fileFormat: 'PNG',
          durationSeconds: null,
          previewSupported: true,
          timestamp: '2026-05-01T10:00',
          description: '旧代次在途上传凭证',
          rawFile,
          previewUrl: `blob:http://localhost:3000/stale-preview-${assignedCode}`,
          originalFileName: rawFile.name,
          byteSize: rawFile.size,
          sha256Full: hash.sha256Full,
          sha256Short: hash.sha256Short,
          isHashFallback: false,
        };
      }
    );

    // 此时旧批次已同步预占了容量与 001、002 编号
    assert.equal(
      coordinatorAB.getInFlightReservedBytes(),
      staleBatchFiles[0].size + staleBatchFiles[1].size
    );

    // 等待 10ms（旧批次仍在第一个文件的异步等待中），模拟用户点击“清空工作区”
    await new Promise((r) => setTimeout(r, 10));
    const genAfterClear = coordinatorAB.invalidatePendingUploads([]);
    assert.equal(genAfterClear, initialGen + 1);
    assert.equal(
      coordinatorAB.getInFlightReservedBytes(),
      0,
      'invalidatePendingUploads 后在途预占容量必须立即归零'
    );
    assert.equal(coordinatorAB.getCommittedBytes(), 0);
    assert.deepEqual(coordinatorAB.getAllocatedCodesSnapshot(), []);

    // 清空后立即发起新批次上传（甚至在旧批次异步 Promise 完成前发起）
    const freshPromise = coordinatorAB.processUploadBatch<EvidenceItem>(
      freshBatchFiles,
      async (rawFile, assignedCode, idx, signal) => {
        await new Promise((r) => setTimeout(r, 10));
        const hash = await computeFileSha256(rawFile, { signal });
        return {
          id: `fresh-${assignedCode}-${idx}`,
          evidenceCode: assignedCode,
          title: rawFile.name,
          evidenceTag: '退货开箱照片',
          category: '商品实物对比图',
          mediaType: 'image',
          fileFormat: 'PNG',
          durationSeconds: null,
          previewSupported: true,
          timestamp: '2026-05-01T12:00',
          description: '清空后新上传凭证',
          rawFile,
          previewUrl: `blob:http://localhost:3000/fresh-preview-${assignedCode}`,
          originalFileName: rawFile.name,
          byteSize: rawFile.size,
          sha256Full: hash.sha256Full,
          sha256Short: hash.sha256Short,
          isHashFallback: false,
        };
      }
    );

    const [staleRes, freshRes] = await Promise.all([
      stalePromise,
      freshPromise,
    ]);

    // 验证子测试 A：旧批次被彻底作废，返回空数组，且已创建的临时 previewUrl 被自动释放
    assert.equal(staleRes.invalidated, true, '旧批次必须标记为 invalidated: true');
    assert.equal(
      staleRes.acceptedItems.length,
      0,
      '被清空作废的旧批次严禁返回任何 acceptedItems'
    );
    assert.ok(
      revokedUrls.includes('blob:http://localhost:3000/stale-preview-001'),
      '旧批次异步完成时创建的临时 ObjectURL 必须被立即 revokeObjectURL 释放'
    );
    assert.equal(
      revokedUrls.some((u) => u.includes('fresh-preview')),
      false,
      '新批次的有效 ObjectURL 绝不能被误释放'
    );

    // 验证子测试 B：新批次编号从 001 开始（001, 002），容量账本 100% 精确等于新批次文件总大小
    assert.equal(freshRes.invalidated, false);
    assert.equal(freshRes.acceptedItems.length, 2);
    assert.deepEqual(
      freshRes.acceptedItems.map((it) => it.evidenceCode),
      ['001', '002'],
      '清空工作区后新上传的文件编号必须重新从 001 开始（001, 002），绝不能顺延为 003'
    );
    const expectedFreshBytes =
      freshBatchFiles[0].size + freshBatchFiles[1].size;
    assert.equal(
      coordinatorAB.getCommittedBytes(),
      expectedFreshBytes,
      '旧批次完成后绝不能累加或篡改新代次的 committedBytes'
    );
    assert.equal(
      coordinatorAB.getInFlightReservedBytes(),
      0,
      '所有批次结束后 reservedInFlightBytes 必须精确归零，不产生负数或残留'
    );
    assert.deepEqual(coordinatorAB.getAllocatedCodesSnapshot(), ['001', '002']);
  } finally {
    URL.revokeObjectURL = origRevoke;
  }

  // 子测试 C：多批次交错上传 + 中途作废 + 失败回退下的容量账本（reservedInFlightBytes / committedBytes）与编号池严密性验证
  const coordinatorC = new ConcurrentUploadCoordinator();
  const fileC1 = makeTestPngFile(2411, 'c1.png');
  const fileC2 = makeTestPngFile(2412, 'c2.png');
  const fileC3 = makeTestPngFile(2413, 'c3.png');

  // 批次 1 在途时抛出异常，但在它抛错前已被 invalidatePendingUploads 作废
  const failingStaleBatch = coordinatorC.processUploadBatch(
    [fileC1, fileC2],
    async () => {
      await new Promise((r) => setTimeout(r, 30));
      throw new Error('模拟旧批次在途读取失败');
    }
  );

  // 立即作废并启动新批次
  coordinatorC.invalidatePendingUploads([]);
  const validNewBatch = coordinatorC.processUploadBatch(
    [fileC3],
    async (f, code) => {
      await new Promise((r) => setTimeout(r, 5));
      return {
        id: 'c3-id',
        evidenceCode: code,
        byteSize: f.size,
      };
    }
  );

  const [failStaleRes, validNewRes] = await Promise.all([
    failingStaleBatch,
    validNewBatch,
  ]);
  assert.equal(failStaleRes.invalidated, true);
  assert.equal(failStaleRes.acceptedItems.length, 0);
  assert.equal(validNewRes.invalidated, false);
  assert.equal(validNewRes.acceptedItems.length, 1);
  assert.equal(validNewRes.acceptedItems[0].evidenceCode, '001');
  assert.equal(
    coordinatorC.getInFlightReservedBytes(),
    0,
    '旧批次在 catch 分支结束时严禁扣减新代次的 reservedInFlightBytes'
  );
  assert.equal(coordinatorC.getCommittedBytes(), fileC3.size);

  // 子测试 D：上传进行中触发“加载内置案例一”与“一键重新编号”，验证旧上传结果不会混入新工作区
  const coordinatorD = new ConcurrentUploadCoordinator();
  const inFlightBeforeCaseLoad = coordinatorD.processUploadBatch(
    [makeTestPngFile(2421, 'ghost_before_case1.png')],
    async (f, code) => {
      await new Promise((r) => setTimeout(r, 35));
      return {
        id: 'ghost-1',
        evidenceCode: code,
        byteSize: f.size,
      };
    }
  );

  // 模拟用户在上传完成前点击“加载案例一”
  const caseOne = await generateMockCaseOne();
  coordinatorD.invalidatePendingUploads(caseOne.items);

  const ghostRes = await inFlightBeforeCaseLoad;
  assert.equal(
    ghostRes.invalidated,
    true,
    '切换内置案例一期间的在途上传必须被标记为 invalidated: true'
  );
  assert.equal(
    ghostRes.acceptedItems.length,
    0,
    '切换内置案例一后，旧上传凭证绝不能混入案例一的凭证列表中'
  );
  const expectedCaseOneBytes = caseOne.items.reduce(
    (s, it) => s + it.byteSize,
    0
  );
  assert.equal(coordinatorD.getCommittedBytes(), expectedCaseOneBytes);
  assert.deepEqual(coordinatorD.getAllocatedCodesSnapshot(), [
    '001',
    '002',
    '003',
  ]);

  // 紧接着在案例一基础上发起新上传，应从 004 开始分配；若中途触发“一键重新编号”，在途上传同样被安全作废
  const inFlightBeforeRenumber = coordinatorD.processUploadBatch(
    [makeTestPngFile(2422, 'ghost_before_renumber.png')],
    async (f, code) => {
      assert.equal(code, '004', '在案例一（001..003）之上发起上传应分配 004');
      await new Promise((r) => setTimeout(r, 25));
      return {
        id: 'ghost-2',
        evidenceCode: code,
        byteSize: f.size,
      };
    }
  );
  const renumberedCaseOne = renumberEvidenceItems(caseOne.items.slice(0, 2));
  coordinatorD.invalidatePendingUploads(renumberedCaseOne);
  const ghostRenumberRes = await inFlightBeforeRenumber;
  assert.equal(ghostRenumberRes.invalidated, true);
  assert.equal(ghostRenumberRes.acceptedItems.length, 0);
  assert.deepEqual(coordinatorD.getAllocatedCodesSnapshot(), ['001', '002']);
});

test('25. B-01 精确区分 AbortError 来源测试（picker AbortError = 正常取消；createWritable / write / close 阶段 AbortError = 真实失败并调用 abort，严禁回退 Blob）', async () => {
  const { facts, items } = await generateMockCaseOne();
  const validation = validateWorkspace(facts, items);

  const makeAbortError = (msg: string): Error => {
    const err = new Error(msg);
    err.name = 'AbortError';
    return err;
  };

  // 子场景 1：showSaveFilePicker() 自身抛出 AbortError -> 返回 { cancelled: true, exportMode: 'cancelled' }，不抛错，不触发 Blob 回退
  let pickerCancelCreateWritableCalled = false;
  const pickerAbortWindow = {
    showSaveFilePicker: async () => {
      throw makeAbortError('The user aborted a request.');
    },
  };
  const cancelRes = await exportEvidenceZipToDisk(
    facts,
    items,
    validation,
    new Date(),
    pickerAbortWindow
  );
  assert.equal(cancelRes.cancelled, true, 'showSaveFilePicker 抛出 AbortError 必须判定为用户取消');
  assert.equal(cancelRes.exportMode, 'cancelled');
  assert.equal(cancelRes.totalBytesWritten, 0);
  assert.equal(pickerCancelCreateWritableCalled, false);

  // 子场景 2：createWritable() 抛出 AbortError -> 判定为真实导出失败（assert.rejects 抛出包含“流式导出写入磁盘失败”的 Error），绝不返回 cancelled: true，绝不触发 Blob 回退
  const createWritableAbortWindow = {
    showSaveFilePicker: async () => ({
      createWritable: async () => {
        throw makeAbortError('AbortError during createWritable()');
      },
    }),
  };
  await assert.rejects(
    async () => {
      await exportEvidenceZipToDisk(
        facts,
        items,
        validation,
        new Date(),
        createWritableAbortWindow
      );
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(
        err.message.includes('流式导出写入磁盘失败'),
        `createWritable 抛出 AbortError 必须包含“流式导出写入磁盘失败”，实际为：${err.message}`
      );
      assert.ok(err.message.includes('AbortError during createWritable()'));
      return true;
    }
  );

  // 子场景 3：writable.write() 抛出 AbortError -> 判定为真实导出失败（assert.rejects），验证 writable.abort() 被调用 1 次，绝不返回 cancelled: true，绝不触发 Blob 回退
  let writeStageAbortCallCount = 0;
  let writeStageCallCount = 0;
  const writeAbortWindow = {
    showSaveFilePicker: async () => ({
      createWritable: async () => ({
        write: async () => {
          writeStageCallCount += 1;
          throw makeAbortError('AbortError during writable.write()');
        },
        close: async () => {},
        abort: async () => {
          writeStageAbortCallCount += 1;
        },
      }),
    }),
  };
  await assert.rejects(
    async () => {
      await exportEvidenceZipToDisk(
        facts,
        items,
        validation,
        new Date(),
        writeAbortWindow
      );
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes('流式导出写入磁盘失败'));
      assert.ok(err.message.includes('AbortError during writable.write()'));
      return true;
    }
  );
  assert.equal(writeStageCallCount, 1);
  assert.equal(
    writeStageAbortCallCount,
    1,
    'writable.write() 抛出 AbortError 时必须调用 writable.abort() 1 次'
  );

  // 子场景 4：writable.close() 抛出 AbortError -> 判定为真实导出失败（assert.rejects），验证 writable.abort() 被调用 1 次，绝不返回 cancelled: true，绝不触发 Blob 回退
  let closeStageAbortCallCount = 0;
  let closeStageWriteCount = 0;
  const closeAbortWindow = {
    showSaveFilePicker: async () => ({
      createWritable: async () => ({
        write: async () => {
          closeStageWriteCount += 1;
        },
        close: async () => {
          throw makeAbortError('AbortError during writable.close()');
        },
        abort: async () => {
          closeStageAbortCallCount += 1;
        },
      }),
    }),
  };
  await assert.rejects(
    async () => {
      await exportEvidenceZipToDisk(
        facts,
        items,
        validation,
        new Date(),
        closeAbortWindow
      );
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes('流式导出写入磁盘失败'));
      assert.ok(err.message.includes('AbortError during writable.close()'));
      return true;
    }
  );
  assert.ok(closeStageWriteCount > 0);
  assert.equal(
    closeStageAbortCallCount,
    1,
    'writable.close() 抛出 AbortError 时必须调用 writable.abort() 1 次'
  );

  // 子场景 5：验证 saveZipBlobToUserDisk 在 createWritable / write / close 抛出 AbortError 时同样作为真实失败抛出异常并调用 abort()，绝不触发 <a download> 回退
  const sampleBlob = new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], {
    type: 'application/zip',
  });

  // 5a: saveZipBlobToUserDisk picker AbortError -> 正常返回 cancelled: true
  const legacyPickerCancel = await saveZipBlobToUserDisk(
    sampleBlob,
    'sample.zip',
    pickerAbortWindow
  );
  assert.equal(legacyPickerCancel.cancelled, true);

  // 5b: saveZipBlobToUserDisk createWritable AbortError -> 真实失败抛错
  await assert.rejects(
    async () => {
      await saveZipBlobToUserDisk(
        sampleBlob,
        'sample.zip',
        createWritableAbortWindow
      );
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes('流式导出写入磁盘失败'));
      return true;
    }
  );

  // 5c: saveZipBlobToUserDisk write AbortError -> 真实失败抛错且调用 abort() 1 次
  let legacyWriteAbortCount = 0;
  await assert.rejects(
    async () => {
      await saveZipBlobToUserDisk(sampleBlob, 'sample.zip', {
        showSaveFilePicker: async () => ({
          createWritable: async () => ({
            write: async () => {
              throw makeAbortError('Legacy write AbortError');
            },
            close: async () => {},
            abort: async () => {
              legacyWriteAbortCount += 1;
            },
          }),
        }),
      });
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes('流式导出写入磁盘失败'));
      assert.ok(err.message.includes('Legacy write AbortError'));
      return true;
    }
  );
  assert.equal(legacyWriteAbortCount, 1);

  // 5d: saveZipBlobToUserDisk close AbortError -> 真实失败抛错且调用 abort() 1 次
  let legacyCloseAbortCount = 0;
  await assert.rejects(
    async () => {
      await saveZipBlobToUserDisk(sampleBlob, 'sample.zip', {
        showSaveFilePicker: async () => ({
          createWritable: async () => ({
            write: async () => {},
            close: async () => {
              throw makeAbortError('Legacy close AbortError');
            },
            abort: async () => {
              legacyCloseAbortCount += 1;
            },
          }),
        }),
      });
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes('流式导出写入磁盘失败'));
      assert.ok(err.message.includes('Legacy close AbortError'));
      return true;
    }
  );
  assert.equal(legacyCloseAbortCount, 1);
});

test('26. B-02 手动修改证据编号（evidenceCode）与在途上传冲突回归测试', async () => {
  const makeTestPngFile = (seed: number, name: string) => {
    const bytes = createDeterministicPngBytes({
      seedId: seed,
      headerRgb: [40, 90, 150],
      accentRgb: [70, 150, 230],
      badgeRgb: [30, 170, 110],
    });
    return new File([bytes.buffer as ArrayBuffer], name, { type: 'image/png' });
  };

  const revokedUrls: string[] = [];
  const origRevoke = URL.revokeObjectURL;
  URL.revokeObjectURL = (url: string) => {
    revokedUrls.push(url);
    try {
      origRevoke.call(URL, url);
    } catch {
      // ignore
    }
  };

  try {
    // 1. 当前工作区已有 1 份凭证，编号为 '001'（字节大小 size1），同步协调器状态 coordinator.syncWorkspaceState(size1, ['001'])
    const existingFile = makeTestPngFile(2601, 'existing_item.png');
    const size1 = existingFile.size;
    const coordinator = new ConcurrentUploadCoordinator();
    coordinator.syncWorkspaceState(size1, ['001']);
    assert.equal(coordinator.getCommittedBytes(), size1);
    assert.equal(coordinator.getInFlightReservedBytes(), 0);
    assert.deepEqual(coordinator.getAllocatedCodesSnapshot(), ['001']);

    // 2. 启动一个慢速上传任务（上传文件 slowFile），协调器在入口同步为其预分配了编号 '002' 并预占了 reservedInFlightBytes
    const slowFile = makeTestPngFile(2602, 'slow_inflight.png');
    let slowAssignedCode = '';
    const slowUploadPromise = coordinator.processUploadBatch<EvidenceItem>(
      [slowFile],
      async (rawFile, assignedCode) => {
        slowAssignedCode = assignedCode;
        await new Promise((r) => setTimeout(r, 45));
        const hash = await computeFileSha256(rawFile);
        return {
          id: 'slow-item-id',
          evidenceCode: assignedCode,
          title: rawFile.name,
          evidenceTag: '出库打包照片',
          category: '发货打包/验货凭证',
          mediaType: 'image',
          fileFormat: 'PNG',
          durationSeconds: null,
          previewSupported: true,
          timestamp: '2026-05-02T10:00',
          description: '慢速在途上传',
          rawFile,
          previewUrl: 'blob:http://localhost:3000/slow-inflight-002',
          originalFileName: rawFile.name,
          byteSize: rawFile.size,
          sha256Full: hash.sha256Full,
          sha256Short: hash.sha256Short,
          isHashFallback: false,
        };
      }
    );

    assert.equal(
      coordinator.getInFlightReservedBytes(),
      slowFile.size,
      '慢速上传任务启动后必须同步预占 reservedInFlightBytes'
    );
    assert.ok(
      coordinator.getAllocatedCodesSnapshot().includes('002'),
      '慢速上传任务启动后必须在编号池中预分配 002'
    );

    // 3. 在该慢速上传任务完成前，用户手动将已有的凭证 '001' 修改为 '002'，触发 coordinator.invalidatePendingUploads([{ evidenceCode: '002', byteSize: size1 }])
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(slowAssignedCode, '002');
    coordinator.invalidatePendingUploads([
      { evidenceCode: '002', byteSize: size1 },
    ]);

    // 4. 让旧慢速上传任务结束，断言：
    const slowResult = await slowUploadPromise;
    assert.equal(
      slowResult.invalidated,
      true,
      '手动修改编号使代次推进后，旧慢速在途任务必须返回 invalidated === true'
    );
    assert.equal(
      slowResult.acceptedItems.length,
      0,
      '旧慢速在途任务 acceptedItems.length 必须为 0（未能提交原先预分配的 002）'
    );
    assert.ok(
      revokedUrls.includes('blob:http://localhost:3000/slow-inflight-002'),
      '旧任务生成的临时 previewUrl 必须被自动 URL.revokeObjectURL 释放'
    );
    assert.equal(
      coordinator.getCommittedBytes(),
      size1,
      '用户手动修改后的工作区 committedBytes 必须严格等于 size1'
    );
    assert.equal(
      coordinator.getInFlightReservedBytes(),
      0,
      '旧任务结束后 reservedInFlightBytes 必须为 0'
    );
    assert.deepEqual(
      coordinator.getAllocatedCodesSnapshot(),
      ['002'],
      '用户手动修改后的 002 必须完好保留在编号池中'
    );

    // 5. 随后发起一次新的上传任务（上传 newFile），断言分配到的编号为 '003'，与现有 '002' 零冲突
    const newFile = makeTestPngFile(2603, 'new_after_code_edit.png');
    const newUploadResult = await coordinator.processUploadBatch<EvidenceItem>(
      [newFile],
      async (rawFile, assignedCode) => {
        const hash = await computeFileSha256(rawFile);
        return {
          id: 'new-item-id',
          evidenceCode: assignedCode,
          title: rawFile.name,
          evidenceTag: '退货开箱照片',
          category: '商品实物对比图',
          mediaType: 'image',
          fileFormat: 'PNG',
          durationSeconds: null,
          previewSupported: true,
          timestamp: '2026-05-02T11:00',
          description: '手动改号后新上传凭证',
          rawFile,
          previewUrl: 'blob:http://localhost:3000/new-after-edit-003',
          originalFileName: rawFile.name,
          byteSize: rawFile.size,
          sha256Full: hash.sha256Full,
          sha256Short: hash.sha256Short,
          isHashFallback: false,
        };
      }
    );

    assert.equal(newUploadResult.invalidated, false);
    assert.equal(newUploadResult.acceptedItems.length, 1);
    assert.equal(
      newUploadResult.acceptedItems[0].evidenceCode,
      '003',
      '新上传任务必须从当前最新编号池（已有 002）继续分配 003，与 002 零冲突'
    );
    assert.deepEqual(coordinator.getAllocatedCodesSnapshot(), ['002', '003']);
    assert.equal(
      coordinator.getCommittedBytes(),
      size1 + newFile.size,
      '最终工作区 committedBytes 必须精确等于 size1 + newFile.size'
    );
    assert.equal(coordinator.getInFlightReservedBytes(), 0);
  } finally {
    URL.revokeObjectURL = origRevoke;
  }
});



