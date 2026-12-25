/**
 * T05 存档适配器（应用层）：
 * - 本地键值后端默认使用原生 IndexedDB（不依赖第三方 idb-keyval），可注入内存实现用于测试；
 * - A/B 双槽位 + 当前激活槽索引键；
 * - 每个槽位保存 { payload, sha256 }，读取时用 SHA-256 校验，损坏时抛出 SlotCorruptionError。
 *
 * 本接口与 packages/core/src/ports/IStorage.ts 的结构完全一致（应用层因 tsconfig rootDir
 * 限制无法直接跨包 import 类型，故在此声明结构等价的 StoragePort）。
 */

import { bytesToHex, toArrayBuffer, utf8Encode } from './encoding';

export type SaveSlot = 'A' | 'B';

export interface StoragePort {
  readSlot(slot: SaveSlot): Promise<string | null>;
  writeSlot(slot: SaveSlot, cipherPayload: string): Promise<void>;
  readActiveSlot(): Promise<SaveSlot | null>;
  writeActiveSlot(slot: SaveSlot): Promise<void>;
}

export interface KeyValueStore<T> {
  get(key: string): Promise<T | null>;
  set(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface IndexedDbStoreOptions {
  databaseName?: string;
  storeName?: string;
  factory?: IDBFactory;
}

export const DEFAULT_DATABASE_NAME = 'island-game-save';
export const DEFAULT_STORE_NAME = 'keyval';

export class StorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageError';
  }
}

export class SlotCorruptionError extends StorageError {
  readonly slot: SaveSlot;

  constructor(slot: SaveSlot, message: string) {
    super(message);
    this.name = 'SlotCorruptionError';
    this.slot = slot;
  }
}

export const SAVE_STORAGE_KEYS = {
  slotA: 'island.save.slot.A',
  slotB: 'island.save.slot.B',
  activeSlot: 'island.save.activeSlot',
} as const;

export function slotKey(slot: SaveSlot): string {
  return slot === 'A' ? SAVE_STORAGE_KEYS.slotA : SAVE_STORAGE_KEYS.slotB;
}

/** 内存键值后端：用于单元测试的 Mock IndexedDB。 */
export function createMemoryKeyValueStore<T>(
  initial: Readonly<Record<string, T>> = {},
): KeyValueStore<T> {
  const map = new Map<string, T>(Object.entries(initial));
  return {
    async get(key: string): Promise<T | null> {
      return map.has(key) ? (map.get(key) as T) : null;
    },
    async set(key: string, value: T): Promise<void> {
      map.set(key, value);
    },
    async delete(key: string): Promise<void> {
      map.delete(key);
    },
  };
}

/**
 * 原生 IndexedDB 键值后端（等价于 idb-keyval 的最小能力集，零第三方依赖）。
 * 支持存储字符串与结构化克隆对象（包括不可导出 CryptoKey）。
 */
export function createIndexedDbStore<T>(options: IndexedDbStoreOptions = {}): KeyValueStore<T> {
  const databaseName = options.databaseName ?? DEFAULT_DATABASE_NAME;
  const storeName = options.storeName ?? DEFAULT_STORE_NAME;
  const factory =
    options.factory ?? (typeof indexedDB !== 'undefined' ? indexedDB : undefined);
  if (!factory) {
    throw new StorageError('IndexedDB is not available in this environment');
  }

  let databasePromise: Promise<IDBDatabase> | null = null;

  const openDatabase = (): Promise<IDBDatabase> => {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try {
        request = factory.open(databaseName, 1);
      } catch (error) {
        reject(error instanceof Error ? error : new StorageError('IndexedDB open failed'));
        return;
      }
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(storeName)) {
          database.createObjectStore(storeName);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new StorageError('IndexedDB open failed'));
      request.onblocked = () => reject(new StorageError('IndexedDB open blocked'));
    });
    return databasePromise;
  };

  const readRequest = async <R>(
    operation: (store: IDBObjectStore) => IDBRequest<R>,
  ): Promise<R> => {
    const database = await openDatabase();
    return new Promise<R>((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readonly');
      const request = operation(transaction.objectStore(storeName));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new StorageError('IndexedDB read failed'));
    });
  };

  const writeRequest = async (operation: (store: IDBObjectStore) => void): Promise<void> => {
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite');
      operation(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new StorageError('IndexedDB write failed'));
      transaction.onabort = () =>
        reject(transaction.error ?? new StorageError('IndexedDB transaction aborted'));
    });
  };

  return {
    async get(key: string): Promise<T | null> {
      const result = await readRequest<T | undefined>(
        (store) => store.get(key) as IDBRequest<T | undefined>,
      );
      return result ?? null;
    },
    async set(key: string, value: T): Promise<void> {
      await writeRequest((store) => {
        store.put(value, key);
      });
    },
    async delete(key: string): Promise<void> {
      await writeRequest((store) => {
        store.delete(key);
      });
    },
  };
}

interface SlotRecord {
  version: 1;
  payload: string;
  sha256: string;
}

export interface IndexedDbStorageOptions {
  /** 默认使用原生 IndexedDB；测试可注入 createMemoryKeyValueStore()。 */
  store?: KeyValueStore<string>;
  subtle?: SubtleCrypto;
}

async function sha256Hex(text: string, subtle: SubtleCrypto): Promise<string> {
  const digest = await subtle.digest('SHA-256', toArrayBuffer(utf8Encode(text)));
  return bytesToHex(new Uint8Array(digest));
}

function parseSlotRecord(raw: string, slot: SaveSlot): SlotRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SlotCorruptionError(slot, `Slot ${slot} is not valid JSON`);
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new SlotCorruptionError(slot, `Slot ${slot} record is not an object`);
  }
  const record = parsed as Record<string, unknown>;
  if (
    record.version !== 1 ||
    typeof record.payload !== 'string' ||
    typeof record.sha256 !== 'string'
  ) {
    throw new SlotCorruptionError(slot, `Slot ${slot} record is malformed`);
  }
  return { version: 1, payload: record.payload, sha256: record.sha256 };
}

export class IndexedDbStorage implements StoragePort {
  private readonly store: KeyValueStore<string>;
  private readonly subtle: SubtleCrypto;

  constructor(options: IndexedDbStorageOptions = {}) {
    this.store = options.store ?? createIndexedDbStore<string>();
    const subtle = options.subtle ?? globalThis.crypto?.subtle;
    if (!subtle) {
      throw new StorageError('WebCrypto SubtleCrypto is not available');
    }
    this.subtle = subtle;
  }

  async readSlot(slot: SaveSlot): Promise<string | null> {
    const raw = await this.store.get(slotKey(slot));
    if (raw === null) return null;
    const record = parseSlotRecord(raw, slot);
    const checksum = await sha256Hex(record.payload, this.subtle);
    if (checksum !== record.sha256) {
      throw new SlotCorruptionError(slot, `Slot ${slot} checksum mismatch`);
    }
    return record.payload;
  }

  async writeSlot(slot: SaveSlot, cipherPayload: string): Promise<void> {
    if (typeof cipherPayload !== 'string') {
      throw new TypeError('IndexedDbStorage.writeSlot: cipherPayload must be a string');
    }
    const record: SlotRecord = {
      version: 1,
      payload: cipherPayload,
      sha256: await sha256Hex(cipherPayload, this.subtle),
    };
    await this.store.set(slotKey(slot), JSON.stringify(record));
  }

  async readActiveSlot(): Promise<SaveSlot | null> {
    const raw = await this.store.get(SAVE_STORAGE_KEYS.activeSlot);
    return raw === 'A' || raw === 'B' ? raw : null;
  }

  async writeActiveSlot(slot: SaveSlot): Promise<void> {
    if (slot !== 'A' && slot !== 'B') {
      throw new TypeError('IndexedDbStorage.writeActiveSlot: slot must be "A" or "B"');
    }
    await this.store.set(SAVE_STORAGE_KEYS.activeSlot, slot);
  }
}
