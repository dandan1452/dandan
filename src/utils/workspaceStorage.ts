import { CaseBasicFacts, EvidenceItem, MediaType } from '../types/evidence';
import { computeFileSha256 } from './cryptoAndZip';

export const DB_NAME = 'EcommerceEvidenceOrganizerDB';
export const DB_VERSION = 2;
export const STORE_NAME = 'workspace_drafts';
export const BLOB_STORE_NAME = 'evidence_blobs';
export const ACTIVE_WORKSPACE_KEY = 'ACTIVE_WORKSPACE_V0_2';
export const WORKSPACE_SCHEMA_VERSION = '0.3.3';

/**
 * 写入 IndexedDB workspace_drafts 的单条凭证元数据结构：
 * V0.3.1 实现元数据与大体积二进制（File / Blob）分离存储：
 * - workspace_drafts 仅保存轻量元数据（严格剔除临时 blob: previewUrl 与大体积 rawFile）
 * - evidence_blobs 独立存储 { id, byteSize, sha256Full, rawFile }，仅在凭证新增或底层文件指纹变化时写入
 * - 保留可选 rawFile?: File | Blob 以向下兼容 V0.2.x / V0.3.0 旧版内嵌结构迁移与单元测试注入
 */
export type PersistedEvidenceItem = Omit<
  EvidenceItem,
  'previewUrl' | 'rawFile' | 'integrityError'
> & {
  rawFile?: File | Blob;
};

/**
 * IndexedDB evidence_blobs 独立二进制对象存储记录结构
 */
export interface PersistedEvidenceBlobRecord {
  id: string;
  byteSize: number;
  sha256Full: string | null;
  rawFile: File | Blob;
}

/**
 * IndexedDB workspace_drafts 对象存储记录结构
 */
export interface PersistedWorkspaceRecord {
  id: typeof ACTIVE_WORKSPACE_KEY;
  schemaVersion: string;
  revision: number;
  updatedAt: string;
  facts: CaseBasicFacts;
  items: PersistedEvidenceItem[];
}

export type PersistenceErrorCode = 'QUOTA_EXCEEDED' | 'DB_UNAVAILABLE';

export type SaveDraftResult =
  | {
      ok: true;
      revision: number;
      savedAt: string;
      superseded: boolean;
      blobWriteCount: number;
    }
  | {
      ok: false;
      errorCode: PersistenceErrorCode;
      userMessage: string;
    };

export type LoadDraftResult =
  | {
      ok: true;
      hasIntegrityWarning: boolean;
      draft: {
        revision: number;
        savedAt: string;
        facts: CaseBasicFacts;
        items: EvidenceItem[];
      } | null;
    }
  | {
      ok: false;
      errorCode: PersistenceErrorCode;
      userMessage: string;
    };

export type ClearDraftResult =
  | {
      ok: true;
      revision: number;
    }
  | {
      ok: false;
      errorCode: PersistenceErrorCode;
      userMessage: string;
    };

/**
 * 可注入的底层存储适配器接口（支持元数据与二进制 Blob 分离存储）
 */
export interface WorkspaceStorageAdapter {
  getRecord(id: string): Promise<PersistedWorkspaceRecord | null>;
  putRecord(record: PersistedWorkspaceRecord): Promise<void>;
  deleteRecord(id: string): Promise<void>;
  getBlobRecord?(id: string): Promise<PersistedEvidenceBlobRecord | null>;
  putBlobRecord?(record: PersistedEvidenceBlobRecord): Promise<void>;
  deleteBlobRecord?(id: string): Promise<void>;
  clearAllBlobRecords?(): Promise<void>;
}

/**
 * 根据文件名和 MIME 推断媒体类型与大写格式名（用于 V0.2.x 旧版草稿自动迁移）
 */
export function inferMediaTypeAndFormat(
  fileName: string,
  mimeType?: string
): { mediaType: MediaType; fileFormat: string } {
  const cleanName = (fileName || '').trim().toLowerCase();
  const cleanMime = (mimeType || '').trim().toLowerCase();

  if (cleanName.endsWith('.mp4') || cleanMime === 'video/mp4') {
    return { mediaType: 'video', fileFormat: 'MP4' };
  }
  if (cleanName.endsWith('.mov') || cleanMime === 'video/quicktime') {
    return { mediaType: 'video', fileFormat: 'MOV' };
  }
  if (cleanName.endsWith('.webm') || cleanMime === 'video/webm') {
    return { mediaType: 'video', fileFormat: 'WEBM' };
  }
  if (
    cleanName.endsWith('.jpg') ||
    cleanName.endsWith('.jpeg') ||
    cleanMime === 'image/jpeg'
  ) {
    return { mediaType: 'image', fileFormat: 'JPG' };
  }
  if (cleanName.endsWith('.webp') || cleanMime === 'image/webp') {
    return { mediaType: 'image', fileFormat: 'WEBP' };
  }
  if (cleanName.endsWith('.gif') || cleanMime === 'image/gif') {
    return { mediaType: 'image', fileFormat: 'GIF' };
  }
  if (cleanName.endsWith('.bmp') || cleanMime === 'image/bmp') {
    return { mediaType: 'image', fileFormat: 'BMP' };
  }
  return { mediaType: 'image', fileFormat: 'PNG' };
}

/**
 * 将底层异常归类为标准化 PersistenceErrorCode 与用户可读中文提示
 */
function classifyStorageError(err: unknown): {
  errorCode: PersistenceErrorCode;
  userMessage: string;
} {
  const errName =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name)
      : '';
  const errMsg = err instanceof Error ? err.message : String(err ?? '');

  if (
    errName === 'QuotaExceededError' ||
    errMsg.includes('QuotaExceededError') ||
    errMsg.includes('quota')
  ) {
    return {
      errorCode: 'QUOTA_EXCEEDED',
      userMessage:
        '浏览器本地存储空间不足（QuotaExceededError），自动暂存已暂停。您仍可在当前页面内存中继续整理并正常导出 ZIP 资料包。',
    };
  }

  return {
    errorCode: 'DB_UNAVAILABLE',
    userMessage:
      '当前浏览器环境不支持或已禁用 IndexedDB 本地存储（如部分无痕/隐私模式），自动暂存不可用，整理完成后请及时导出 ZIP 归档。',
  };
}

/**
 * 浏览器原生 IndexedDB 存储适配器（V0.3.1 包含 workspace_drafts 元数据表与 evidence_blobs 二进制表）
 * 严格遵循事务完整性铁律：所有写入与删除必须等待 transaction.oncomplete 触发才算真正落盘成功
 */
export class NativeIndexedDBAdapter implements WorkspaceStorageAdapter {
  private openDatabase(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (
        typeof globalThis === 'undefined' ||
        !('indexedDB' in globalThis) ||
        !globalThis.indexedDB
      ) {
        reject(new Error('IndexedDB is unavailable in current environment'));
        return;
      }

      let request: IDBOpenDBRequest;
      try {
        request = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        reject(err);
        return;
      }

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(BLOB_STORE_NAME)) {
          db.createObjectStore(BLOB_STORE_NAME, { keyPath: 'id' });
        }
      };

      request.onsuccess = () => {
        resolve(request.result);
      };

      request.onerror = () => {
        reject(request.error || new Error('Failed to open IndexedDB'));
      };

      request.onblocked = () => {
        reject(new Error('IndexedDB open request is blocked'));
      };
    });
  }

  async getRecord(id: string): Promise<PersistedWorkspaceRecord | null> {
    const db = await this.openDatabase();
    return new Promise((resolve, reject) => {
      let resultRecord: PersistedWorkspaceRecord | null = null;
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(id);

        req.onsuccess = () => {
          resultRecord = (req.result as PersistedWorkspaceRecord) ?? null;
        };

        tx.oncomplete = () => {
          db.close();
          resolve(resultRecord);
        };

        tx.onerror = () => {
          const txErr =
            tx.error ||
            req.error ||
            new Error('IndexedDB read transaction failed');
          db.close();
          reject(txErr);
        };

        tx.onabort = () => {
          const txErr =
            tx.error || new Error('IndexedDB read transaction aborted');
          db.close();
          reject(txErr);
        };
      } catch (err) {
        db.close();
        reject(err);
      }
    });
  }

  async putRecord(record: PersistedWorkspaceRecord): Promise<void> {
    const db = await this.openDatabase();
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);

        const getReq = store.get(record.id);
        getReq.onsuccess = () => {
          const existing = getReq.result as
            | PersistedWorkspaceRecord
            | undefined;
          if (!existing || record.revision >= existing.revision) {
            store.put(record);
          }
        };

        tx.oncomplete = () => {
          db.close();
          resolve();
        };

        tx.onerror = () => {
          const txErr =
            tx.error || new Error('IndexedDB write transaction failed');
          db.close();
          reject(txErr);
        };

        tx.onabort = () => {
          const txErr =
            tx.error || new Error('IndexedDB write transaction aborted');
          db.close();
          reject(txErr);
        };
      } catch (err) {
        db.close();
        reject(err);
      }
    });
  }

  async deleteRecord(id: string): Promise<void> {
    const db = await this.openDatabase();
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.delete(id);

        tx.oncomplete = () => {
          db.close();
          resolve();
        };

        tx.onerror = () => {
          const txErr =
            tx.error || new Error('IndexedDB delete transaction failed');
          db.close();
          reject(txErr);
        };

        tx.onabort = () => {
          const txErr =
            tx.error || new Error('IndexedDB delete transaction aborted');
          db.close();
          reject(txErr);
        };
      } catch (err) {
        db.close();
        reject(err);
      }
    });
  }

  async getBlobRecord(
    id: string
  ): Promise<PersistedEvidenceBlobRecord | null> {
    const db = await this.openDatabase();
    return new Promise((resolve, reject) => {
      let resultBlob: PersistedEvidenceBlobRecord | null = null;
      try {
        const tx = db.transaction(BLOB_STORE_NAME, 'readonly');
        const store = tx.objectStore(BLOB_STORE_NAME);
        const req = store.get(id);

        req.onsuccess = () => {
          resultBlob = (req.result as PersistedEvidenceBlobRecord) ?? null;
        };

        tx.oncomplete = () => {
          db.close();
          resolve(resultBlob);
        };

        tx.onerror = () => {
          const txErr =
            tx.error ||
            req.error ||
            new Error('IndexedDB blob read transaction failed');
          db.close();
          reject(txErr);
        };

        tx.onabort = () => {
          const txErr =
            tx.error || new Error('IndexedDB blob read transaction aborted');
          db.close();
          reject(txErr);
        };
      } catch (err) {
        db.close();
        reject(err);
      }
    });
  }

  async putBlobRecord(record: PersistedEvidenceBlobRecord): Promise<void> {
    const db = await this.openDatabase();
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(BLOB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(BLOB_STORE_NAME);
        store.put(record);

        tx.oncomplete = () => {
          db.close();
          resolve();
        };

        tx.onerror = () => {
          const txErr =
            tx.error || new Error('IndexedDB blob write transaction failed');
          db.close();
          reject(txErr);
        };

        tx.onabort = () => {
          const txErr =
            tx.error || new Error('IndexedDB blob write transaction aborted');
          db.close();
          reject(txErr);
        };
      } catch (err) {
        db.close();
        reject(err);
      }
    });
  }

  async deleteBlobRecord(id: string): Promise<void> {
    const db = await this.openDatabase();
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(BLOB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(BLOB_STORE_NAME);
        store.delete(id);

        tx.oncomplete = () => {
          db.close();
          resolve();
        };

        tx.onerror = () => {
          const txErr =
            tx.error || new Error('IndexedDB blob delete transaction failed');
          db.close();
          reject(txErr);
        };

        tx.onabort = () => {
          const txErr =
            tx.error || new Error('IndexedDB blob delete transaction aborted');
          db.close();
          reject(txErr);
        };
      } catch (err) {
        db.close();
        reject(err);
      }
    });
  }

  async clearAllBlobRecords(): Promise<void> {
    const db = await this.openDatabase();
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(BLOB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(BLOB_STORE_NAME);
        store.clear();

        tx.oncomplete = () => {
          db.close();
          resolve();
        };

        tx.onerror = () => {
          const txErr =
            tx.error || new Error('IndexedDB blob clear transaction failed');
          db.close();
          reject(txErr);
        };

        tx.onabort = () => {
          const txErr =
            tx.error || new Error('IndexedDB blob clear transaction aborted');
          db.close();
          reject(txErr);
        };
      } catch (err) {
        db.close();
        reject(err);
      }
    });
  }
}

/**
 * 供 Node.js 单元测试使用的异步事务存储模拟器（支持 workspace_drafts 元数据表与 evidence_blobs 独立二进制表及写入计数）
 */
export class SimulatedIndexedDBAdapter implements WorkspaceStorageAdapter {
  private store = new Map<string, PersistedWorkspaceRecord>();
  private blobStore = new Map<string, PersistedEvidenceBlobRecord>();
  private delayByRevision: Record<number, number>;
  private simulatedFailure: 'NONE' | 'QUOTA_EXCEEDED' | 'DB_UNAVAILABLE';
  private blobPutCount = 0;
  private metadataPutCount = 0;

  constructor(options?: {
    delayByRevision?: Record<number, number>;
    simulatedFailure?: 'NONE' | 'QUOTA_EXCEEDED' | 'DB_UNAVAILABLE';
  }) {
    this.delayByRevision = options?.delayByRevision ?? {};
    this.simulatedFailure = options?.simulatedFailure ?? 'NONE';
  }

  setSimulatedFailure(
    mode: 'NONE' | 'QUOTA_EXCEEDED' | 'DB_UNAVAILABLE'
  ): void {
    this.simulatedFailure = mode;
  }

  getBlobWriteCount(): number {
    return this.blobPutCount;
  }

  getMetadataWriteCount(): number {
    return this.metadataPutCount;
  }

  peekRawRecord(
    id: string = ACTIVE_WORKSPACE_KEY
  ): PersistedWorkspaceRecord | null {
    return this.store.get(id) ?? null;
  }

  peekBlobRecord(id: string): PersistedEvidenceBlobRecord | null {
    return this.blobStore.get(id) ?? null;
  }

  seedRawRecord(record: PersistedWorkspaceRecord): void {
    this.store.set(record.id, structuredCloneRecord(record));
  }

  private checkFailure(): void {
    if (this.simulatedFailure === 'QUOTA_EXCEEDED') {
      const quotaErr = new Error('The quota has been exceeded.');
      quotaErr.name = 'QuotaExceededError';
      throw quotaErr;
    }
    if (this.simulatedFailure === 'DB_UNAVAILABLE') {
      throw new Error('IndexedDB is disabled or unavailable');
    }
  }

  async getRecord(id: string): Promise<PersistedWorkspaceRecord | null> {
    this.checkFailure();
    await new Promise((r) => setTimeout(r, 2));
    const rec = this.store.get(id);
    return rec ? structuredCloneRecord(rec) : null;
  }

  async putRecord(record: PersistedWorkspaceRecord): Promise<void> {
    this.checkFailure();
    const delayMs = this.delayByRevision[record.revision] ?? 5;
    await new Promise((r) => setTimeout(r, delayMs));
    this.checkFailure();
    this.metadataPutCount += 1;
    this.store.set(record.id, structuredCloneRecord(record));
  }

  async deleteRecord(id: string): Promise<void> {
    this.checkFailure();
    await new Promise((r) => setTimeout(r, 2));
    this.store.delete(id);
  }

  async getBlobRecord(
    id: string
  ): Promise<PersistedEvidenceBlobRecord | null> {
    this.checkFailure();
    await new Promise((r) => setTimeout(r, 1));
    const rec = this.blobStore.get(id);
    return rec ? { ...rec } : null;
  }

  async putBlobRecord(record: PersistedEvidenceBlobRecord): Promise<void> {
    this.checkFailure();
    await new Promise((r) => setTimeout(r, 2));
    this.checkFailure();
    this.blobPutCount += 1;
    this.blobStore.set(record.id, { ...record });
  }

  async deleteBlobRecord(id: string): Promise<void> {
    this.checkFailure();
    await new Promise((r) => setTimeout(r, 1));
    this.blobStore.delete(id);
  }

  async clearAllBlobRecords(): Promise<void> {
    this.checkFailure();
    await new Promise((r) => setTimeout(r, 1));
    this.blobStore.clear();
  }
}

/**
 * 克隆持久化记录（保持元数据纯净，若旧版或测试注入了内嵌 rawFile 则原样保留）
 */
function structuredCloneRecord(
  record: PersistedWorkspaceRecord
): PersistedWorkspaceRecord {
  return {
    id: record.id,
    schemaVersion: record.schemaVersion,
    revision: record.revision,
    updatedAt: record.updatedAt,
    facts: { ...record.facts },
    items: record.items.map((item) => {
      const clonedItem: PersistedEvidenceItem = {
        id: item.id,
        evidenceCode: item.evidenceCode,
        title: item.title,
        evidenceTag: item.evidenceTag,
        category: item.category,
        mediaType: item.mediaType,
        fileFormat: item.fileFormat,
        durationSeconds: item.durationSeconds,
        previewSupported: item.previewSupported,
        migratedFromLegacy: item.migratedFromLegacy,
        timestamp: item.timestamp,
        description: item.description,
        originalFileName: item.originalFileName,
        byteSize: item.byteSize,
        sha256Full: item.sha256Full,
        sha256Short: item.sha256Short,
        isHashFallback: item.isHashFallback,
        ...(item.rawFile !== undefined ? { rawFile: item.rawFile } : {}),
      };
      return clonedItem;
    }),
  };
}

/**
 * 将内存中的 EvidenceItem 转换为写入 workspace_drafts 的轻量元数据项（严格移除 previewUrl、integrityError 与大体积 rawFile）
 */
export function serializeEvidenceItemForStorage(
  item: EvidenceItem
): PersistedEvidenceItem {
  const {
    previewUrl: _omittedPreviewUrl,
    integrityError: _omittedIntegrityError,
    rawFile: _omittedRawFile,
    ...rest
  } = item;
  return {
    ...rest,
  };
}

function buildBlobFingerprint(
  byteSize: number,
  sha256Full: string | null
): string {
  return `${byteSize}_${sha256Full ?? 'fallback'}`;
}

export const CORRUPTED_FILE_INTEGRITY_MESSAGE =
  '本地暂存恢复校验失败：文件二进制内容或 SHA-256 指纹与保存前不一致（可能发生存储损坏），请删除并重新上传原件。';

/**
 * 带单调递增 Revision 版本锁、防竞态协调与元数据/二进制 Blob 分离存储的本地持久化管理器
 */
export class WorkspacePersistenceManager {
  private adapter: WorkspaceStorageAdapter;
  private currentRevision = 0;
  private latestTargetSnapshot: PersistedWorkspaceRecord | null = null;
  private persistedBlobFingerprints = new Map<string, string>();
  private blobWriteCount = 0;

  constructor(adapter?: WorkspaceStorageAdapter) {
    this.adapter = adapter ?? new NativeIndexedDBAdapter();
  }

  getCurrentRevision(): number {
    return this.currentRevision;
  }

  getBlobWriteCount(): number {
    return this.blobWriteCount;
  }

  /**
   * 保存当前工作区草稿：
   * 1. 二进制文件（rawFile）仅在新增或指纹（byteSize + sha256Full）变化时写入独立 evidence_blobs 表，
   *    用户连续编辑案件事实、证据类型标签、文字说明或调整排序时，0 次重复写入大体积视频/图片二进制！
   * 2. 防异步竞态覆盖：较慢完成的旧 revision 绝不会覆盖较新的 revision 或已清空状态。
   */
  async saveDraft(
    facts: CaseBasicFacts,
    items: EvidenceItem[]
  ): Promise<SaveDraftResult> {
    const rev = ++this.currentRevision;
    const savedAt = new Date().toISOString();
    const supportsSeparateBlobStore =
      typeof this.adapter.putBlobRecord === 'function' &&
      typeof this.adapter.getBlobRecord === 'function';

    const record: PersistedWorkspaceRecord = {
      id: ACTIVE_WORKSPACE_KEY,
      schemaVersion: WORKSPACE_SCHEMA_VERSION,
      revision: rev,
      updatedAt: savedAt,
      facts: { ...facts },
      items: items.map((item) => {
        const meta = serializeEvidenceItemForStorage(item);
        return supportsSeparateBlobStore
          ? meta
          : { ...meta, rawFile: item.rawFile };
      }),
    };

    this.latestTargetSnapshot = record;

    try {
      if (supportsSeparateBlobStore && this.adapter.putBlobRecord) {
        for (const item of items) {
          const fingerprint = buildBlobFingerprint(
            item.byteSize,
            item.sha256Full
          );
          if (this.persistedBlobFingerprints.get(item.id) !== fingerprint) {
            this.persistedBlobFingerprints.set(item.id, fingerprint);
            try {
              await this.adapter.putBlobRecord({
                id: item.id,
                byteSize: item.byteSize,
                sha256Full: item.sha256Full,
                rawFile: item.rawFile,
              });
              this.blobWriteCount += 1;
            } catch (blobErr) {
              this.persistedBlobFingerprints.delete(item.id);
              throw blobErr;
            }
          }
        }
      }

      await this.adapter.putRecord(record);

      // 若在当前事务执行期间，已经有更新的 revision 发起（或已被 clearDraft 擦除），
      // 确保底层存储不会被当前刚结束的慢速旧事务回滚覆盖！
      if (rev < this.currentRevision) {
        if (this.latestTargetSnapshot === null) {
          await this.adapter.deleteRecord(ACTIVE_WORKSPACE_KEY);
          if (this.adapter.clearAllBlobRecords) {
            await this.adapter.clearAllBlobRecords();
          }
          this.persistedBlobFingerprints.clear();
        } else if (this.latestTargetSnapshot.revision > rev) {
          await this.adapter.putRecord(this.latestTargetSnapshot);
        }
        return {
          ok: true,
          revision: rev,
          savedAt,
          superseded: true,
          blobWriteCount: this.blobWriteCount,
        };
      }

      // 仅当当前事务为最新有效 revision 时，清理已被用户删除的凭证关联二进制 Blob
      if (supportsSeparateBlobStore && this.adapter.deleteBlobRecord) {
        const activeIds = new Set(items.map((i) => i.id));
        for (const cachedId of Array.from(
          this.persistedBlobFingerprints.keys()
        )) {
          if (!activeIds.has(cachedId)) {
            this.persistedBlobFingerprints.delete(cachedId);
            await this.adapter.deleteBlobRecord(cachedId);
          }
        }
      }

      return {
        ok: true,
        revision: rev,
        savedAt,
        superseded: false,
        blobWriteCount: this.blobWriteCount,
      };
    } catch (err) {
      const { errorCode, userMessage } = classifyStorageError(err);
      return {
        ok: false,
        errorCode,
        userMessage,
      };
    }
  }

  /**
   * 启动时从 IndexedDB 恢复工作区草稿：
   * 1. 支持从独立 evidence_blobs 表读取大文件二进制，同时兼容 V0.2.x / V0.3.0 旧版内嵌 rawFile 自动无损迁移
   * 2. 严格对比字节大小与 SHA-256 指纹（大视频自动走 2MB 切片流式校验），严禁静默覆盖旧哈希
   */
  async loadDraft(): Promise<LoadDraftResult> {
    try {
      const record = await this.adapter.getRecord(ACTIVE_WORKSPACE_KEY);
      if (!record) {
        return {
          ok: true,
          hasIntegrityWarning: false,
          draft: null,
        };
      }

      if (record.revision > this.currentRevision) {
        this.currentRevision = record.revision;
      }

      const isLegacySchema =
        record.schemaVersion !== WORKSPACE_SCHEMA_VERSION;
      let hasIntegrityWarning = false;
      const restoredItems: EvidenceItem[] = [];

      for (const persisted of record.items) {
        let rawBlobOrFile: File | Blob | undefined = persisted.rawFile;
        if (!rawBlobOrFile && this.adapter.getBlobRecord) {
          const blobRec = await this.adapter.getBlobRecord(persisted.id);
          if (blobRec) {
            rawBlobOrFile = blobRec.rawFile;
          }
        }

        const missingBlobStoreEntry = !rawBlobOrFile;
        const safeBlobOrFile =
          rawBlobOrFile ??
          new Blob([], { type: 'application/octet-stream' });

        const rawFile =
          safeBlobOrFile instanceof File
            ? safeBlobOrFile
            : new File([safeBlobOrFile], persisted.originalFileName, {
                type: safeBlobOrFile.type || 'application/octet-stream',
                lastModified: Date.now(),
              });

        let previewUrl = '';
        if (
          typeof URL !== 'undefined' &&
          typeof URL.createObjectURL === 'function'
        ) {
          try {
            previewUrl = URL.createObjectURL(rawFile);
          } catch {
            previewUrl = '';
          }
        }

        // 严格对比字节大小与 SHA-256 指纹（严禁静默覆盖）
        const sizeMismatch =
          missingBlobStoreEntry || rawFile.size !== persisted.byteSize;
        const recomputed = await computeFileSha256(rawFile);
        const hashMismatch =
          persisted.sha256Full !== null &&
          !recomputed.isHashFallback &&
          recomputed.sha256Full !== null &&
          recomputed.sha256Full !== persisted.sha256Full;

        let integrityError: string | null = null;
        if (sizeMismatch || hashMismatch) {
          hasIntegrityWarning = true;
          integrityError = CORRUPTED_FILE_INTEGRITY_MESSAGE;
        } else {
          this.persistedBlobFingerprints.set(
            persisted.id,
            buildBlobFingerprint(persisted.byteSize, persisted.sha256Full)
          );
        }

        const inferred = inferMediaTypeAndFormat(
          persisted.originalFileName,
          rawFile.type
        );
        const mediaType = persisted.mediaType ?? inferred.mediaType;
        const fileFormat = persisted.fileFormat ?? inferred.fileFormat;
        const isMissingLegacyTag = persisted.evidenceTag === undefined;
        const evidenceTag = isMissingLegacyTag ? '' : persisted.evidenceTag;
        const migratedFromLegacy =
          Boolean(persisted.migratedFromLegacy) ||
          isMissingLegacyTag ||
          isLegacySchema;

        restoredItems.push({
          id: persisted.id,
          evidenceCode: persisted.evidenceCode,
          title: persisted.title,
          evidenceTag,
          category: persisted.category,
          mediaType,
          fileFormat,
          durationSeconds:
            persisted.durationSeconds !== undefined
              ? persisted.durationSeconds
              : null,
          previewSupported:
            persisted.previewSupported !== undefined
              ? persisted.previewSupported
              : true,
          migratedFromLegacy,
          timestamp: persisted.timestamp,
          description: persisted.description,
          rawFile,
          previewUrl,
          originalFileName: persisted.originalFileName,
          byteSize: persisted.byteSize,
          // 严禁静默用新哈希覆盖旧哈希，始终保留保存前的预期指纹以供核查
          sha256Full: persisted.sha256Full,
          sha256Short: persisted.sha256Short,
          isHashFallback: Boolean(persisted.isHashFallback),
          integrityError,
        });
      }

      return {
        ok: true,
        hasIntegrityWarning,
        draft: {
          revision: record.revision,
          savedAt: record.updatedAt,
          facts: { ...record.facts },
          items: restoredItems,
        },
      };
    } catch (err) {
      const { errorCode, userMessage } = classifyStorageError(err);
      return {
        ok: false,
        errorCode,
        userMessage,
      };
    }
  }

  /**
   * 同步擦除 IndexedDB 中的工作区元数据与全部二进制 Blob，并推进 revision 防止在途保存任务回写
   */
  async clearDraft(): Promise<ClearDraftResult> {
    const rev = ++this.currentRevision;
    this.latestTargetSnapshot = null;
    this.persistedBlobFingerprints.clear();

    try {
      await this.adapter.deleteRecord(ACTIVE_WORKSPACE_KEY);
      if (this.adapter.clearAllBlobRecords) {
        await this.adapter.clearAllBlobRecords();
      }
      return {
        ok: true,
        revision: rev,
      };
    } catch (err) {
      const { errorCode, userMessage } = classifyStorageError(err);
      return {
        ok: false,
        errorCode,
        userMessage,
      };
    }
  }
}
