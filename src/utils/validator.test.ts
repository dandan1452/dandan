import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import {
  validateWorkspace,
  validateUploadedFile,
  verifyImageMagicBytes,
  renumberEvidenceItems,
  sortEvidenceByTimestampAsc,
  formatStrictField,
  formatDisplayTimestamp,
  parseTimestampMs,
  MAX_SINGLE_FILE_BYTES,
  MAX_TOTAL_WORKSPACE_BYTES,
} from './validator';
import {
  buildArchiveFilenameMap,
  buildEvidenceZipPackage,
  generateArchiveDocuments,
  computeFileSha256,
} from './cryptoAndZip';
import {
  generateMockCaseOne,
  generateMockCaseTwo,
  createEmptyCaseFacts,
} from './mockCases';
import {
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
import { EvidenceItem } from '../types/evidence';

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

  // 验证根目录三份索引与元数据文件存在
  const mdEntry = loadedZip.file('00_举证事实时间线与证据索引.md');
  const txtEntry = loadedZip.file('00_举证事实时间线与证据索引.txt');
  const jsonEntry = loadedZip.file('01_结构化归档元数据.json');
  assert.ok(mdEntry, 'ZIP 内必须包含 00_举证事实时间线与证据索引.md');
  assert.ok(txtEntry, 'ZIP 内必须包含 00_举证事实时间线与证据索引.txt');
  assert.ok(jsonEntry, 'ZIP 内必须包含 01_结构化归档元数据.json');

  // 逐一解压 证据原件/ 下的每个文件，比对 byteLength 与重新计算的 SHA-256 与原始 File 100% 一致
  for (const item of items) {
    const expectedArchiveName = archiveNameMap.get(item.id)!;
    const fileEntry = loadedZip.file(`证据原件/${expectedArchiveName}`);
    assert.ok(fileEntry, `ZIP 内应存在归档文件 证据原件/${expectedArchiveName}`);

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

  // 解析解压出的 00_*.md、00_*.txt 与 01_结构化归档元数据.json 并校验内容与结构合法性
  const mdRawText = await mdEntry.async('string');
  const txtRawText = await txtEntry.async('string');
  const jsonRawText = await jsonEntry.async('string');
  assert.ok(mdRawText.includes(facts.caseId), '00_*.md 应包含案件编号');
  assert.ok(txtRawText.includes(facts.caseId), '00_*.txt 应包含案件编号');
  assert.ok(txtRawText.includes('\r\n'), '00_*.txt 应使用 Windows 兼容 CRLF 换行');

  const parsedJson = JSON.parse(jsonRawText);
  assert.equal(parsedJson.schemaVersion, 'V0.1.1-LOCAL-OFFLINE');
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

  // 构造两份文件名相同 (same.png) 且字节数相同 (6 Bytes) 的文件，并强制模拟 SHA-256 不可用
  const file1 = new File([payloadA], 'same.png', { type: 'image/png' });
  const file2 = new File([payloadB], 'same.png', { type: 'image/png' });

  const hash1 = await computeFileSha256(file1, { forceUnavailable: true });
  const hash2 = await computeFileSha256(file2, { forceUnavailable: true });

  // 验证严禁生成 FALLBACK_size_name 伪哈希，必须为 null
  assert.equal(hash1.sha256Full, null);
  assert.equal(hash1.sha256Short, null);
  assert.equal(hash1.isHashFallback, true);
  assert.equal(hash2.sha256Full, null);
  assert.equal(hash2.isHashFallback, true);

  const degradedItems: EvidenceItem[] = [
    {
      id: 'deg-1',
      evidenceCode: 'E01',
      title: '凭证一',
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
      evidenceCode: 'E02',
      title: '凭证二',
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

  // 验证绝不因文件名和大小相同而误报 DUPLICATE_FILE_HASH
  assert.equal(
    validation.errors.some((e) => e.code === 'DUPLICATE_FILE_HASH'),
    false,
    'SHA-256 不可用时严禁使用文件名或大小误判 DUPLICATE_FILE_HASH'
  );

  // 验证准确报出 HASH_CHECK_UNAVAILABLE 警告，且 isClean 为 false
  assert.equal(validation.isClean, false);
  const hashWarn = validation.warnings.find(
    (w) => w.code === 'HASH_CHECK_UNAVAILABLE'
  );
  assert.ok(hashWarn, '必须报出 HASH_CHECK_UNAVAILABLE 警告');
  assert.ok(
    hashWarn.message.includes('重复文件校验不完整'),
    '警告文案必须提示重复文件校验不完整'
  );

  // 调用 buildEvidenceZipPackage 并验证 Markdown、TXT、JSON 中均标注【SHA-256 不可用】与 UNAVAILABLE
  const { zipBlob } = await buildEvidenceZipPackage(
    facts,
    degradedItems,
    validation,
    new Date('2026-05-06T16:00:00')
  );
  const loadedZip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
  const mdText = await loadedZip
    .file('00_举证事实时间线与证据索引.md')!
    .async('string');
  const txtText = await loadedZip
    .file('00_举证事实时间线与证据索引.txt')!
    .async('string');
  const jsonText = await loadedZip
    .file('01_结构化归档元数据.json')!
    .async('string');
  const jsonObj = JSON.parse(jsonText);

  assert.ok(mdText.includes('【SHA-256 不可用】'), 'Markdown 必须标注【SHA-256 不可用】');
  assert.ok(txtText.includes('【SHA-256 不可用】'), 'TXT 必须标注【SHA-256 不可用】');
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
  // 将第 1 张凭证的时间篡改为非空但无效的字符串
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

  // 验证格式化输出包含（【无效时间格式】）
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

  // 场景 A：多份凭证的证据编号仅大小写不同（e01, E01, e01）、标题仅大小写不同（Chat, chat, CHAT）、原始文件名仅大小写不同（Photo.JPG, photo.jpg, PHOTO.JPG）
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

  // 场景 B：两份或多份凭证因为特殊字符清洗（sanitizeFilenameSegment）后落入相同编号前缀、且原始文件名仅大小写不同（如 a.png 与 A.PNG）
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
    'E03:dup2',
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

  // 1. 验证 buildArchiveFilenameMap 生成的所有归档文件名，在全部转为 .toLowerCase() 后放入 Set 的数量严格等于凭证总数量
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

  // 2. 验证 validateWorkspace 准确报出大小写不敏感的 DUPLICATE_EVIDENCE_CODE 错误
  const validation = validateWorkspace(facts, allItems);
  const dupCodeErr = validation.errors.find(
    (e) => e.code === 'DUPLICATE_EVIDENCE_CODE'
  );
  assert.ok(dupCodeErr, 'e01 与 E01 必须触发大小写不敏感的重复编号错误');

  // 3. 真实调用 buildEvidenceZipPackage 并验证解压出的 证据原件/ 文件数量与原始字节完全一致
  const { zipBlob } = await buildEvidenceZipPackage(
    facts,
    allItems,
    validation,
    new Date('2026-05-06T18:00:00')
  );
  const loadedZip = await JSZip.loadAsync(await zipBlob.arrayBuffer());

  const extractedEvidenceFiles = Object.keys(loadedZip.files).filter(
    (path) => path.startsWith('证据原件/') && !loadedZip.files[path].dir
  );
  assert.equal(
    extractedEvidenceFiles.length,
    allItems.length,
    '解压后 证据原件/ 目录下的文件数量必须严格等于凭证总数量'
  );

  for (const item of allItems) {
    const archiveFileName = archiveMap.get(item.id)!;
    const zipEntry = loadedZip.file(`证据原件/${archiveFileName}`);
    assert.ok(zipEntry, `ZIP 包中必须存在 证据原件/${archiveFileName}`);

    const extractedBytes = new Uint8Array(await zipEntry.async('arraybuffer'));
    const originalBytes = new Uint8Array(await item.rawFile.arrayBuffer());
    assert.deepEqual(
      extractedBytes,
      originalBytes,
      `凭证 ${item.id} (${archiveFileName}) 解压后的二进制字节必须与原始字节 100% 一致`
    );
  }
});

test('6. 非法文件类型与超大文件上传校验测试：拒绝 .exe/.pdf/0字节/超20MB/超150MB，放行合法图片', () => {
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

  const overSingleLimit = validateUploadedFile(
    {
      name: 'huge.jpg',
      size: MAX_SINGLE_FILE_BYTES + 1,
      type: 'image/jpeg',
    },
    0
  );
  assert.equal(overSingleLimit.valid, false);
  assert.ok(overSingleLimit.reason?.includes('20 MB'));

  const overTotalLimit = validateUploadedFile(
    {
      name: 'extra.png',
      size: 5 * 1024 * 1024,
      type: 'image/png',
    },
    MAX_TOTAL_WORKSPACE_BYTES - 2 * 1024 * 1024
  );
  assert.equal(overTotalLimit.valid, false);
  assert.ok(overTotalLimit.reason?.includes('150 MB'));

  assert.equal(
    validateUploadedFile(
      { name: 'evidence_01.png', size: 45120, type: 'image/png' },
      0
    ).valid,
    true
  );
  assert.equal(
    validateUploadedFile(
      { name: 'photo_02.JPG', size: 120400, type: 'image/jpeg' },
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
    ['E01', 'E02', 'E03', 'E04']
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
  assert.equal(rawStoredRecord.schemaVersion, '0.2.2');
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
  assert.equal(manifestJson.name, '电商售后举证资料整理器 V0.2.2');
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

  // 验证 PWA 缓存清理纯函数仅清理本应用前缀 evidence-organizer- 下的旧版本，绝不误删非前缀缓存
  const existingCaches = [
    'evidence-organizer-v0.1.0',
    'evidence-organizer-v0.1.1',
    'evidence-organizer-v0.2.0',
    'evidence-organizer-v0.2.1',
    CURRENT_CACHE_NAME,
    'legacy-other-cache',
  ];
  const obsoleteCaches = getObsoleteCacheNames(existingCaches);
  assert.deepEqual(obsoleteCaches, [
    'evidence-organizer-v0.1.0',
    'evidence-organizer-v0.1.1',
    'evidence-organizer-v0.2.0',
    'evidence-organizer-v0.2.1',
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

  // 篡改底层存储中第 1 张凭证的二进制内容（模拟磁盘块损坏或二进制被篡改，但持久化元数据仍记录原哈希与原大小）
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

    // 传入 validateWorkspace 校验，必须产生 CORRUPTED_RESTORED_FILE 阻断性错误且 isClean === false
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
  // 1. 验证缓存前缀隔离
  const mixedCacheNames = [
    'other-app-cache-v1',
    'workbox-precache-v2',
    'my-custom-store',
    'evidence-organizer-v0.1.0',
    'evidence-organizer-v0.2.0',
    'evidence-organizer-v0.2.1',
    'evidence-organizer-v0.2.2',
  ];
  const toDelete = getObsoleteCacheNames(mixedCacheNames);
  assert.deepEqual(toDelete, [
    'evidence-organizer-v0.1.0',
    'evidence-organizer-v0.2.0',
    'evidence-organizer-v0.2.1',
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
    toDelete.includes('evidence-organizer-v0.2.2'),
    false,
    '严禁删除当前版本缓存'
  );

  // 2. 验证 shouldCacheSameOriginAsset 过滤 Vite 开发态路径与源码映射
  assert.equal(shouldCacheSameOriginAsset('/src/main.tsx'), false);
  assert.equal(shouldCacheSameOriginAsset('/src/App.tsx'), false);
  assert.equal(shouldCacheSameOriginAsset('/@vite/client'), false);
  assert.equal(shouldCacheSameOriginAsset('/@react-refresh'), false);
  assert.equal(
    shouldCacheSameOriginAsset('/node_modules/.vite/deps/react.js'),
    false
  );
  assert.equal(shouldCacheSameOriginAsset('/assets/index.js.map'), false);

  // 3. 验证合法的离线静态资源白名单放行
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
  // 1. 验证合法 PNG / JPEG / GIF / WebP / BMP 二进制文件头放行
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

  // 2. 验证将文本或 EXE 伪装改名为 fake.png 时被 verifyImageMagicBytes 准确拒绝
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

  // 3. 验证扩展名与真实文件头不匹配（如后缀 .png 但内容是 JPEG 头部）时被准确拒绝
  const mismatchedRes = verifyImageMagicBytes(
    validJpegBytes.buffer,
    'renamed_from_jpg.png'
  );
  assert.equal(mismatchedRes.valid, false);
  assert.equal(mismatchedRes.detectedFormat, 'jpeg');
  assert.ok(mismatchedRes.reason?.includes('不匹配'));

  // 4. 验证 .svg 文件在 validateUploadedFile 中被拒绝上传
  const svgUploadCheck = validateUploadedFile(
    { name: 'vector.svg', size: 1024, type: 'image/svg+xml' },
    0
  );
  assert.equal(
    svgUploadCheck.valid,
    false,
    '.svg 矢量图由于可能内嵌脚本且电商平台不支持，必须被拒绝上传'
  );

  // 5. 验证 generateMockCaseOne() 与 generateMockCaseTwo() 生成的所有模拟凭证均为合法 .png 且 100% 通过 verifyImageMagicBytes
  const caseOne = await generateMockCaseOne();
  const caseTwo = await generateMockCaseTwo();
  for (const item of [...caseOne.items, ...caseTwo.items]) {
    assert.ok(
      item.originalFileName.endsWith('.png'),
      `内置模拟案例文件 ${item.originalFileName} 必须为真实 .png 扩展名`
    );
    assert.equal(item.rawFile.type, 'image/png');
    const buf = await item.rawFile.arrayBuffer();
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
  // 1. 验证 isTauriDesktopEnv 在普通浏览器与模拟 Tauri Window 对象下的返回值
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

  // 2. 验证 Tauri v2 + NSIS 工程文件与 GitHub Actions 构建工作流存在且内容合法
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
  assert.equal(tauriConf.version, '0.2.2');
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

  // 3. 验证 /src-tauri/icons/icon.ico 的前 4 字节为标准 ICO 头部 00 00 01 00
  const icoBytes = new Uint8Array(fs.readFileSync(icoPath));
  assert.equal(icoBytes[0], 0x00);
  assert.equal(icoBytes[1], 0x00);
  assert.equal(icoBytes[2], 0x01);
  assert.equal(icoBytes[3], 0x00);
  const icoHeaderCheck = verifyIcoBinaryHeader(icoBytes);
  assert.equal(icoHeaderCheck.valid, true, icoHeaderCheck.reason);
  assert.ok(icoHeaderCheck.imageCount >= 1);

  // 4. 验证锁文件与 GitHub Actions CI 一致性（严禁残留 bun.lock，必须存在真实的 package-lock.json 且工作流包含 npm ci 与 package-lock.json）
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
  assert.equal(lockJson.version, '0.2.2');
  assert.ok(
    typeof lockJson.lockfileVersion === 'number' &&
      lockJson.lockfileVersion >= 2,
    'package-lock.json lockfileVersion 必须 >= 2'
  );
  assert.ok(
    rawLockText.includes('win32-x64'),
    'package-lock.json 必须包含跨平台 win32-x64 原生可选依赖条目，严禁仅含 Linux 单平台绑定'
  );
  assert.ok(
    Boolean(
      lockJson.packages?.['node_modules/@rolldown/binding-win32-x64-msvc']
        ?.resolved
    ) &&
      Boolean(
        lockJson.packages?.['node_modules/@tailwindcss/oxide-win32-x64-msvc']
          ?.resolved
      ) &&
      Boolean(
        lockJson.packages?.['node_modules/lightningcss-win32-x64-msvc']
          ?.resolved
      ),
    'package-lock.json 必须包含 @rolldown/binding-win32-x64-msvc、@tailwindcss/oxide-win32-x64-msvc 与 lightningcss-win32-x64-msvc 的完整公网 resolved 地址'
  );

  const workflowContent = fs.readFileSync(workflowPath, 'utf8');
  assert.ok(
    workflowContent.includes('npm install') ||
      workflowContent.includes('npm ci'),
    '.github/workflows/build-windows-exe.yml 必须包含 npm install 或 npm ci'
  );
  assert.ok(
    workflowContent.includes('package-lock.json'),
    '.github/workflows/build-windows-exe.yml 必须包含 package-lock.json'
  );
  assert.ok(
    workflowContent.includes('cache-on-failure: true'),
    '.github/workflows/build-windows-exe.yml 必须包含 cache-on-failure: true 保护已编译的 Rust Release 产物'
  );
  assert.ok(
    workflowContent.includes('nsis_tauri_utils.dll') &&
      workflowContent.includes('nsis-3.13.zip'),
    '.github/workflows/build-windows-exe.yml 必须包含 nsis_tauri_utils.dll 与 nsis-3.13.zip 官方预取与重试机制'
  );
  assert.ok(
    workflowContent.includes('--bundles nsis') &&
      workflowContent.includes('backoffSeconds'),
    '.github/workflows/build-windows-exe.yml 必须包含 --bundles nsis 与指数退避重试逻辑'
  );
});


