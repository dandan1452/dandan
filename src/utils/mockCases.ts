import {
  CaseBasicFacts,
  EvidenceCategory,
  EvidenceItem,
  EvidenceTagPreset,
} from '../types/evidence';
import { computeFileSha256 } from './cryptoAndZip';

interface SyntheticPngSpec {
  seedId: number;
  headerRgb: [number, number, number];
  accentRgb: [number, number, number];
  badgeRgb: [number, number, number];
}

// 预计算标准 CRC32 查找表（纯 TypeScript 实现，浏览器与 Node.js 100% 通用）
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function computeAdler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function makePngChunkBytes(typeAscii: string, data: Uint8Array): Uint8Array {
  const len = data.length;
  const out = new Uint8Array(4 + 4 + len + 4);
  const view = new DataView(out.buffer);
  view.setUint32(0, len, false);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = typeAscii.charCodeAt(i);
  }
  out.set(data, 8);
  const crc = computeCrc32(out.subarray(4, 8 + len));
  view.setUint32(8 + len, crc, false);
  return out;
}

/**
 * 构建确定性的真实合法 PNG 二进制字节流（含 89 50 4E 47 0D 0A 1A 0A Magic Bytes + IHDR + IDAT + IEND）
 */
export function createDeterministicPngBytes(spec: SyntheticPngSpec): Uint8Array {
  const width = 96;
  const height = 64;
  const stride = width * 4 + 1; // 每行 1 字节 Filter(0) + width * 4 字节 RGBA
  const rawScanlines = new Uint8Array(stride * height);

  const [hr, hg, hb] = spec.headerRgb;
  const [ar, ag, ab] = spec.accentRgb;
  const [br, bg, bb] = spec.badgeRgb;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * stride;
    rawScanlines[rowOffset] = 0; // Filter type 0 (None)
    for (let x = 0; x < width; x++) {
      const px = rowOffset + 1 + x * 4;
      let r = 248;
      let g = 250;
      let b = 252;

      if (y < 14) {
        r = hr;
        g = hg;
        b = hb;
        if (x >= 68 && x <= 90 && y >= 3 && y <= 10) {
          r = br;
          g = bg;
          b = bb;
        }
      } else if (x === 0 || x === width - 1 || y === height - 1) {
        r = 203;
        g = 213;
        b = 225;
      } else if (
        (y >= 22 && y <= 26 && x >= 10 && x <= 82) ||
        (y >= 32 && y <= 36 && x >= 10 && x <= 74)
      ) {
        r = ar;
        g = ag;
        b = ab;
      } else if (y >= 44 && y <= 52 && x >= 10 && x <= 60 + (spec.seedId % 20)) {
        r = br;
        g = bg;
        b = bb;
      } else if (y === 58 && x === 10 + (spec.seedId % 40)) {
        r = spec.seedId & 0xff;
        g = (spec.seedId >> 8) & 0xff;
        b = (spec.seedId >> 16) & 0xff;
      }

      rawScanlines[px] = r;
      rawScanlines[px + 1] = g;
      rawScanlines[px + 2] = b;
      rawScanlines[px + 3] = 255;
    }
  }

  const rawLen = rawScanlines.length;
  const zlibStream = new Uint8Array(2 + 5 + rawLen + 4);
  zlibStream[0] = 0x78; // CMF
  zlibStream[1] = 0x01; // FLG
  zlibStream[2] = 0x01; // BFINAL=1, BTYPE=00 (uncompressed)
  zlibStream[3] = rawLen & 0xff;
  zlibStream[4] = (rawLen >> 8) & 0xff;
  const nlen = ~rawLen & 0xffff;
  zlibStream[5] = nlen & 0xff;
  zlibStream[6] = (nlen >> 8) & 0xff;
  zlibStream.set(rawScanlines, 7);
  const adler = computeAdler32(rawScanlines);
  const adlerView = new DataView(
    zlibStream.buffer,
    zlibStream.byteOffset + 7 + rawLen,
    4
  );
  adlerView.setUint32(0, adler, false);

  const signature = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);

  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdrData[8] = 8; // bit depth 8
  ihdrData[9] = 6; // color type 6 (RGBA)
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;

  const ihdrChunk = makePngChunkBytes('IHDR', ihdrData);
  const idatChunk = makePngChunkBytes('IDAT', zlibStream);
  const iendChunk = makePngChunkBytes('IEND', new Uint8Array(0));

  const totalLength =
    signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length;
  const pngBytes = new Uint8Array(totalLength);
  let offset = 0;
  pngBytes.set(signature, offset);
  offset += signature.length;
  pngBytes.set(ihdrChunk, offset);
  offset += ihdrChunk.length;
  pngBytes.set(idatChunk, offset);
  offset += idatChunk.length;
  pngBytes.set(iendChunk, offset);

  return pngBytes;
}

/**
 * V0.3.0 新增：构建确定性的合法 MP4 (ISO Base Media ftypisom) 二进制字节流
 */
export function createDeterministicMp4Bytes(
  seedId = 301,
  payloadLength = 256
): Uint8Array {
  const totalLen = Math.max(64, payloadLength);
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  // Box 1: ftyp (24 bytes): [0..3]=24, [4..7]='ftyp', [8..11]='isom', [12..15]=0x200, [16..19]='isom', [20..23]='mp42'
  view.setUint32(0, 24, false);
  const ftypHeader = 'ftypisom\x00\x00\x02\x00isommp42';
  for (let i = 0; i < ftypHeader.length; i++) {
    out[4 + i] = ftypHeader.charCodeAt(i);
  }
  // Box 2: mdat (remaining bytes)
  const mdatSize = totalLen - 24;
  view.setUint32(24, mdatSize, false);
  out[28] = 'm'.charCodeAt(0);
  out[29] = 'd'.charCodeAt(0);
  out[30] = 'a'.charCodeAt(0);
  out[31] = 't'.charCodeAt(0);
  for (let i = 32; i < totalLen; i++) {
    out[i] = (seedId + i * 31) & 0xff;
  }
  return out;
}

/**
 * V0.3.0 新增：构建确定性的合法 QuickTime MOV (ftypqt  ) 二进制字节流
 */
export function createDeterministicMovBytes(
  seedId = 401,
  payloadLength = 256
): Uint8Array {
  const totalLen = Math.max(64, payloadLength);
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, 20, false);
  const movHeader = 'ftypqt  \x20\x05\x03\x00qt  ';
  for (let i = 0; i < movHeader.length; i++) {
    out[4 + i] = movHeader.charCodeAt(i);
  }
  const mdatSize = totalLen - 20;
  view.setUint32(20, mdatSize, false);
  out[24] = 'm'.charCodeAt(0);
  out[25] = 'd'.charCodeAt(0);
  out[26] = 'a'.charCodeAt(0);
  out[27] = 't'.charCodeAt(0);
  for (let i = 28; i < totalLen; i++) {
    out[i] = (seedId + i * 17) & 0xff;
  }
  return out;
}

/**
 * V0.3.0 新增：构建确定性的合法 WebM (EBML 1A 45 DF A3) 二进制字节流
 */
export function createDeterministicWebmBytes(
  seedId = 501,
  payloadLength = 256
): Uint8Array {
  const totalLen = Math.max(64, payloadLength);
  const out = new Uint8Array(totalLen);
  // EBML Magic Header: 1A 45 DF A3
  out[0] = 0x1a;
  out[1] = 0x45;
  out[2] = 0xdf;
  out[3] = 0xa3;
  // DocType 'webm'
  const ebmlMeta = [0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d];
  out.set(ebmlMeta, 4);
  for (let i = 16; i < totalLen; i++) {
    out[i] = (seedId + i * 23) & 0xff;
  }
  return out;
}

/**
 * 根据确定性 PNG 字节流生成原始 File 对象并计算其精确字节数与 SHA-256 指纹
 */
async function buildEvidenceItemFromPngBytes(params: {
  id: string;
  evidenceCode: string;
  title: string;
  evidenceTag: EvidenceTagPreset;
  category: EvidenceCategory;
  timestamp: string;
  description: string;
  fileName: string;
  bytes: Uint8Array;
}): Promise<EvidenceItem> {
  const exactBuffer = params.bytes.buffer.slice(
    params.bytes.byteOffset,
    params.bytes.byteOffset + params.bytes.byteLength
  ) as ArrayBuffer;

  const rawFile = new File([exactBuffer], params.fileName, {
    type: 'image/png',
    lastModified: 1746518400000,
  });

  const { sha256Full, sha256Short, isHashFallback } =
    await computeFileSha256(rawFile);

  let previewUrl = '';
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    try {
      previewUrl = URL.createObjectURL(rawFile);
    } catch {
      previewUrl = '';
    }
  }

  return {
    id: params.id,
    evidenceCode: params.evidenceCode,
    title: params.title,
    evidenceTag: params.evidenceTag,
    category: params.category,
    mediaType: 'image',
    fileFormat: 'PNG',
    durationSeconds: null,
    previewSupported: true,
    migratedFromLegacy: false,
    timestamp: params.timestamp,
    description: params.description,
    rawFile,
    previewUrl,
    originalFileName: params.fileName,
    byteSize: rawFile.size,
    sha256Full,
    sha256Short,
    isHashFallback,
  };
}

/**
 * 生成纯净空白初始案件基本事实（所有文本字段严格初始化为 ""，不预填任何争议类型）
 */
export function createEmptyCaseFacts(): CaseBasicFacts {
  return {
    caseId: '',
    orderId: '',
    platformAndDisputeType: '',
    disputeAmount: '',
    coreFactsDescription: '',
    claimDemand: '',
    isMockTestCase: false,
    mockCaseLabel: undefined,
  };
}

/**
 * 按钮 1：加载【案例一：完整正常纠纷（虚构测试）】
 * 包含完整的案件基本事实 + 3 张不同二进制内容、按时间升序排列、编号无冲突（001, 002, 003）、均已配置 11 项标准证据标签的真实 PNG 测试凭证
 */
export async function generateMockCaseOne(): Promise<{
  facts: CaseBasicFacts;
  items: EvidenceItem[];
}> {
  const facts: CaseBasicFacts = {
    caseId: '[虚构测试案例]案例测试-202601',
    orderId: '8901234567890123',
    platformAndDisputeType: '退货调包/少件争议',
    disputeAmount: '1299.00',
    coreFactsDescription:
      '【虚构测试案例】买家于 2026-05-01 下单购买无线降噪耳机一副（SN码末尾：8821）。我方仓库于当日 14:15 在高清监控下完成核验封箱并发出（见凭证 001）。物流显示买家于 2026-05-03 11:20 本人签收后发起退货退款。我方于 2026-05-05 16:40 在拆包监控台当面拆验退回包裹（见凭证 002、003），发现退回包裹重量仅 65g（发货重量 480g），且盒内仅有一条非本店销售的旧数据线，属于典型退货少件/调包情形。',
    claimDemand:
      '请求平台核实发货封箱监控与退货拆包称重底单，驳回买家不合理退款申请，维护商家正常经营权益。',
    isMockTestCase: true,
    mockCaseLabel: '案例一：完整正常纠纷（虚构测试）',
  };

  const bytes1 = createDeterministicPngBytes({
    seedId: 101,
    headerRgb: [15, 23, 42],
    accentRgb: [30, 58, 138],
    badgeRgb: [2, 132, 199],
  });

  const bytes2 = createDeterministicPngBytes({
    seedId: 102,
    headerRgb: [30, 41, 59],
    accentRgb: [13, 148, 136],
    badgeRgb: [5, 150, 105],
  });

  const bytes3 = createDeterministicPngBytes({
    seedId: 103,
    headerRgb: [49, 46, 129],
    accentRgb: [79, 70, 229],
    badgeRgb: [37, 99, 235],
  });

  const item1 = await buildEvidenceItemFromPngBytes({
    id: 'mock-c1-item-1',
    evidenceCode: '001',
    title: '发货前打包监控与出库称重截图',
    evidenceTag: '出库打包照片',
    category: '发货打包/验货凭证',
    timestamp: '2026-05-01T14:15',
    description:
      '红框处清晰显示 2026-05-01 14:15 仓库打包员将全新塑封耳机（SN尾号8821）装入定制纸箱，电子秤实时读数为 480g。',
    fileName: 'warehouse_pack_480g_01.png',
    bytes: bytes1,
  });

  const item2 = await buildEvidenceItemFromPngBytes({
    id: 'mock-c1-item-2',
    evidenceCode: '002',
    title: '去程签收底单与退货揽收重量对比记录',
    evidenceTag: '物流揽收记录',
    category: '物流与签收底单',
    timestamp: '2026-05-03T11:20',
    description:
      '证明去程包裹于 05-03 11:20 正常签收（重 0.48kg），而买家退回包裹揽收称重仅 0.07kg，发货与退货重量存在明显差异。',
    fileName: 'logistics_weight_diff_02.png',
    bytes: bytes2,
  });

  const item3 = await buildEvidenceItemFromPngBytes({
    id: 'mock-c1-item-3',
    evidenceCode: '003',
    title: '退货拆包验货监控与内件实物对比图',
    evidenceTag: '退货开箱照片',
    category: '商品实物对比图',
    timestamp: '2026-05-05T16:40',
    description:
      '2026-05-05 16:40 售后监控台一镜到底拆包画面，证明退回包裹复秤仅 65g 且内部仅为旧数据线，无原商品。',
    fileName: 'return_unboxing_proof_03.png',
    bytes: bytes3,
  });

  return {
    facts,
    items: [item1, item2, item3],
  };
}

/**
 * 按钮 2：加载【案例二：含重复凭证与缺失项（虚构测试）】
 * 故意制造典型异常，且全部使用真实合法的 PNG 二进制文件
 */
export async function generateMockCaseTwo(): Promise<{
  facts: CaseBasicFacts;
  items: EvidenceItem[];
}> {
  const facts: CaseBasicFacts = {
    caseId: '[虚构测试-异常样本]案例测试-202602',
    orderId: '7766554433221100',
    platformAndDisputeType: '收货后仅退款争议',
    disputeAmount: '368.00',
    coreFactsDescription:
      '【虚构测试-异常样本】本测试案例专门用于检验确定性防错引擎的拦截能力：包含“第1项与第3项证据编号同为001”、“第2项与第4项凭证二进制文件完全重复（相同SHA-256）”、“第3项缺失发生时间与具体说明（验证【未填写】铁律）”以及“第1项时间晚于第2项（时间线倒置）”。',
    claimDemand:
      '用于测试整理器的高危错误（红色）与完整性提醒（橙色）实时校验及防覆盖导出逻辑。',
    isMockTestCase: true,
    mockCaseLabel: '案例二：含重复凭证与缺失项（虚构测试-异常样本）',
  };

  const bytesA = createDeterministicPngBytes({
    seedId: 201,
    headerRgb: [124, 45, 18],
    accentRgb: [234, 88, 12],
    badgeRgb: [217, 119, 6],
  });

  // 第 2 张图与第 4 张图共用的完全相同 PNG 二进制流（100% 相同字节与 SHA-256）
  const sharedDuplicateBytes = createDeterministicPngBytes({
    seedId: 202,
    headerRgb: [136, 19, 55],
    accentRgb: [225, 29, 72],
    badgeRgb: [190, 18, 60],
  });

  const bytesC = createDeterministicPngBytes({
    seedId: 203,
    headerRgb: [120, 53, 15],
    accentRgb: [217, 119, 6],
    badgeRgb: [180, 83, 9],
  });

  const item1 = await buildEvidenceItemFromPngBytes({
    id: 'mock-c2-item-1',
    evidenceCode: '001', // 与第 3 项重复
    title: '买家旺旺承认已收到货聊天记录',
    evidenceTag: '聊天记录截图',
    category: '聊天沟通记录',
    timestamp: '2026-05-04T18:30', // 晚于第 2 项（2026-05-02T09:15），触发时间线倒置
    description:
      '红框处显示买家于 05-04 18:30 明确回复“东西前天就已经从丰巢柜拿回家了”。',
    fileName: 'buyer_chat_admit_01.png',
    bytes: bytesA,
  });

  const item2 = await buildEvidenceItemFromPngBytes({
    id: 'mock-c2-item-2',
    evidenceCode: '002',
    title: '物流派件入柜及取件码签收底单',
    evidenceTag: '物流揽收记录',
    category: '物流与签收底单',
    timestamp: '2026-05-02T09:15',
    description:
      '红框处显示快递员已于 2026-05-02 09:15 投递至丰巢柜，且后续显示已取件。',
    fileName: 'fengchao_delivery_pod_02.png',
    bytes: sharedDuplicateBytes,
  });

  const item3 = await buildEvidenceItemFromPngBytes({
    id: 'mock-c2-item-3',
    evidenceCode: '001', // 故意与第 1 项重复设为 001
    title: '订单详情与交易快照凭证',
    evidenceTag: '平台页面截图',
    category: '订单与交易快照',
    timestamp: '', // 故意留空，触发缺失时间告警
    description: '', // 故意留空，触发缺失具体说明告警，并在预览区显示【未填写】
    fileName: 'order_snapshot_missing_desc_03.png',
    bytes: bytesC,
  });

  const item4 = await buildEvidenceItemFromPngBytes({
    id: 'mock-c2-item-4',
    evidenceCode: '004',
    title: '二次误传的丰巢签收底单副本',
    evidenceTag: '物流揽收记录',
    category: '物流与签收底单',
    timestamp: '2026-05-04T20:00',
    description:
      '运营人员整理时误将第 2 张丰巢底单改名后再次上传，用于验证 SHA-256 重复文件告警。',
    fileName: 'fengchao_delivery_copy_dup_04.png',
    bytes: sharedDuplicateBytes, // 与 item2 完全相同的字节流
  });

  return {
    facts,
    items: [item1, item2, item3, item4],
  };
}
