import { CaseBasicFacts, EvidenceItem } from '../types/evidence';
import { computeFileSha256 } from './cryptoAndZip';

export const DB_NAME = 'EcommerceEvidenceOrganizerDB';
export const DB_VERSION = 1;
export const STORE_NAME = 'workspace_drafts';
export const ACTIVE_WORKSPACE_KEY = 'ACTIVE_WORKSPACE_V0_2';
export const WORKSPACE_SCHEMA_VERSION = '0.2.2';

/**
 * 写入 IndexedDB 的单条凭证结构（严格剔除临时 blob: previewUrl，保留原始 File | Blob 二进制对象）
 */
export type PersistedEvidenceItem = Omit<
  EvidenceItem,
  'previewUrl' | 'rawFile' | 'integrityError'
> & {
  rawFile: File | Blob;
};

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
 * 可注入的底层存储适配器接口（浏览器默认使用原生 IndexedDB，Node 测试环境可注入异步事务模拟适配器）
 */
export interface WorkspaceStorageAdapter {
  getRecord(id: string): Promise<PersistedWorkspaceRecord | null>;
  putRecord(record: PersistedWorkspaceRecord): Promise<void>;
  deleteRecord(id: string): Promise<void>;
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
 * 浏览器原生 IndexedDB 存储适配器
 * 严格遵循事务完整性铁律：putRecord 与 deleteRecord 必须等待 transaction.oncomplete 触发才算真正落盘成功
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
            tx.error || req.error || new Error('IndexedDB read transaction failed');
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

        // 在同一读写事务内先核对已存 revision，防止较慢启动的旧事务覆盖新版本记录
        const getReq = store.get(record.id);
        getReq.onsuccess = () => {
          const existing = getReq.result as PersistedWorkspaceRecord | undefined;
          if (!existing || record.revision >= existing.revision) {
            store.put(record);
          }
        };

        // 严禁仅凭 request.onsuccess 判定成功，必须等待 transaction.oncomplete 触发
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

        // 必须等待 transaction.oncomplete 触发才视为擦除完成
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
}

/**
 * 供 Node.js 单元测试使用的异步事务存储模拟器（模拟真实 IndexedDB 异步事务延迟、revision 冲突、底层损坏与异常抛出）
 */
export class SimulatedIndexedDBAdapter implements WorkspaceStorageAdapter {
  private store = new Map<string, PersistedWorkspaceRecord>();
  private delayByRevision: Record<number, number>;
  private simulatedFailure: 'NONE' | 'QUOTA_EXCEEDED' | 'DB_UNAVAILABLE';

  constructor(options?: {
    delayByRevision?: Record<number, number>;
    simulatedFailure?: 'NONE' | 'QUOTA_EXCEEDED' | 'DB_UNAVAILABLE';
  }) {
    this.delayByRevision = options?.delayByRevision ?? {};
    this.simulatedFailure = options?.simulatedFailure ?? 'NONE';
  }

  setSimulatedFailure(mode: 'NONE' | 'QUOTA_EXCEEDED' | 'DB_UNAVAILABLE'): void {
    this.simulatedFailure = mode;
  }

  peekRawRecord(
    id: string = ACTIVE_WORKSPACE_KEY
  ): PersistedWorkspaceRecord | null {
    return this.store.get(id) ?? null;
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
    this.store.set(record.id, structuredCloneRecord(record));
  }

  async deleteRecord(id: string): Promise<void> {
    this.checkFailure();
    await new Promise((r) => setTimeout(r, 2));
    this.store.delete(id);
  }
}

/**
 * 克隆持久化记录（保持 File / Blob 二进制无损）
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
        category: item.category,
        timestamp: item.timestamp,
        description: item.description,
        rawFile: item.rawFile,
        originalFileName: item.originalFileName,
        byteSize: item.byteSize,
        sha256Full: item.sha256Full,
        sha256Short: item.sha256Short,
        isHashFallback: item.isHashFallback,
      };
      return clonedItem;
    }),
  };
}

/**
 * 将内存中的 EvidenceItem 转换为可写入 IndexedDB 的 PersistedEvidenceItem（严格移除 previewUrl 与 integrityError）
 */
export function serializeEvidenceItemForStorage(
  item: EvidenceItem
): PersistedEvidenceItem {
  const {
    previewUrl: _omittedPreviewUrl,
    integrityError: _omittedIntegrityError,
    ...rest
  } = item;
  return {
    ...rest,
    rawFile: item.rawFile,
  };
}

export const CORRUPTED_FILE_INTEGRITY_MESSAGE =
  '本地暂存恢复校验失败：文件二进制内容或 SHA-256 指纹与保存前不一致（可能发生存储损坏），请删除并重新上传原图。';

/**
 * 带单调递增 Revision 版本锁与防竞态协调的本地持久化管理器
 */
export class WorkspacePersistenceManager {
  private adapter: WorkspaceStorageAdapter;
  private currentRevision = 0;
  private latestTargetSnapshot: PersistedWorkspaceRecord | null = null;

  constructor(adapter?: WorkspaceStorageAdapter) {
    this.adapter = adapter ?? new NativeIndexedDBAdapter();
  }

  getCurrentRevision(): number {
    return this.currentRevision;
  }

  /**
   * 保存当前工作区草稿（防异步竞态覆盖：较慢完成的旧 revision 绝不会覆盖较新的 revision 或已清空状态）
   */
  async saveDraft(
    facts: CaseBasicFacts,
    items: EvidenceItem[]
  ): Promise<SaveDraftResult> {
    const rev = ++this.currentRevision;
    const savedAt = new Date().toISOString();

    const record: PersistedWorkspaceRecord = {
      id: ACTIVE_WORKSPACE_KEY,
      schemaVersion: WORKSPACE_SCHEMA_VERSION,
      revision: rev,
      updatedAt: savedAt,
      facts: { ...facts },
      items: items.map(serializeEvidenceItemForStorage),
    };

    this.latestTargetSnapshot = record;

    try {
      await this.adapter.putRecord(record);

      // 若在当前事务执行期间，已经有更新的 revision 发起（或已被 clearDraft 擦除），
      // 确保底层存储不会被当前刚结束的慢速旧事务回滚覆盖！
      if (rev < this.currentRevision) {
        if (this.latestTargetSnapshot === null) {
          await this.adapter.deleteRecord(ACTIVE_WORKSPACE_KEY);
        } else if (this.latestTargetSnapshot.revision > rev) {
          await this.adapter.putRecord(this.latestTargetSnapshot);
        }
        return {
          ok: true,
          revision: rev,
          savedAt,
          superseded: true,
        };
      }

      return {
        ok: true,
        revision: rev,
        savedAt,
        superseded: false,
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
   * 修复 1：启动时从 IndexedDB 恢复工作区草稿，并严格对比字节大小与 SHA-256 指纹
   * 一旦发现字节大小不一致或 SHA-256 指纹不匹配，严禁静默覆盖旧哈希，标记 integrityError 并置 hasIntegrityWarning = true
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

      let hasIntegrityWarning = false;
      const restoredItems: EvidenceItem[] = [];

      for (const persisted of record.items) {
        const rawBlobOrFile = persisted.rawFile;
        const rawFile =
          rawBlobOrFile instanceof File
            ? rawBlobOrFile
            : new File([rawBlobOrFile], persisted.originalFileName, {
                type: rawBlobOrFile.type || 'application/octet-stream',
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
        const sizeMismatch = rawFile.size !== persisted.byteSize;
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
        }

        restoredItems.push({
          id: persisted.id,
          evidenceCode: persisted.evidenceCode,
          title: persisted.title,
          category: persisted.category,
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
   * 同步擦除 IndexedDB 中的工作区草稿，并推进 revision 防止在途保存任务回写
   */
  async clearDraft(): Promise<ClearDraftResult> {
    const rev = ++this.currentRevision;
    this.latestTargetSnapshot = null;

    try {
      await this.adapter.deleteRecord(ACTIVE_WORKSPACE_KEY);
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
