/**
 * SaveManager：双槽位原子写入 + 损坏自动回退 + 恢复码导出 / 导入。
 *
 * 写入流程：序列化 → 加密 → 写备用槽 → 读回校验（密文一致 + 可解密一致）→ 切换激活槽索引。
 * 任一步失败都不会切换激活槽，上一完整槽位保持可读。
 * 读取流程：优先激活槽；读取 / 校验 / 解密失败则自动回退另一槽，并尝试修复激活槽索引。
 */

import {
  StorageError,
  type SaveSlot,
  type StoragePort,
} from './IndexedDbStorage';
import type { AesGcmCipher } from './AesGcmCipher';
import { decodeRecoveryCode, encodeRecoveryCode } from './RecoveryCode';

export type SaveManagerErrorCode =
  | 'invalid_data'
  | 'write_failed'
  | 'load_failed'
  | 'no_save_data'
  | 'recovery_failed';

export class SaveManagerError extends StorageError {
  readonly code: SaveManagerErrorCode;

  constructor(code: SaveManagerErrorCode, message: string) {
    super(message);
    this.name = 'SaveManagerError';
    this.code = code;
  }
}

export interface SaveWriteResult {
  slot: SaveSlot;
  verified: true;
}

export interface SaveManagerOptions {
  storage: StoragePort;
  cipher: AesGcmCipher;
  /** 可注入的持久化申请函数；默认尝试 navigator.storage.persist()。 */
  requestPersistentStorage?: () => Promise<boolean>;
  /** 恢复码 SHA-256 校验使用的 SubtleCrypto；默认 globalThis.crypto.subtle。 */
  subtle?: SubtleCrypto;
}

async function defaultRequestPersistentStorage(): Promise<boolean> {
  try {
    const storageManager = globalThis.navigator?.storage;
    if (!storageManager || typeof storageManager.persist !== 'function') {
      return false;
    }
    return await storageManager.persist();
  } catch {
    return false;
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class SaveManager {
  private readonly storage: StoragePort;
  private readonly cipher: AesGcmCipher;
  private readonly requestPersistentStorage: () => Promise<boolean>;
  private readonly subtle: SubtleCrypto | undefined;
  private latestData: unknown = undefined;
  private hasLatestData = false;

  constructor(options: SaveManagerOptions) {
    this.storage = options.storage;
    this.cipher = options.cipher;
    this.requestPersistentStorage =
      options.requestPersistentStorage ?? defaultRequestPersistentStorage;
    this.subtle = options.subtle;
  }

  /** 初始化时尝试申请持久化存储；失败 / 被拒绝返回 false，不抛错。 */
  async initialize(): Promise<boolean> {
    try {
      return await this.requestPersistentStorage();
    } catch {
      return false;
    }
  }

  async save(data: unknown): Promise<SaveWriteResult> {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      throw new SaveManagerError('invalid_data', 'SaveManager.save: data must be a JSON object');
    }
    let plaintext: string;
    try {
      const serialized = JSON.stringify(data);
      if (typeof serialized !== 'string') {
        throw new Error('serialized value is undefined');
      }
      plaintext = serialized;
    } catch (error) {
      throw new SaveManagerError(
        'invalid_data',
        `SaveManager.save: data is not JSON-serializable (${describeError(error)})`,
      );
    }

    let activeSlot: SaveSlot | null;
    try {
      activeSlot = await this.storage.readActiveSlot();
    } catch (error) {
      throw new SaveManagerError(
        'write_failed',
        `SaveManager.save: failed to read active slot (${describeError(error)})`,
      );
    }
    const targetSlot: SaveSlot = activeSlot === 'A' ? 'B' : 'A';

    let cipherPayload: string;
    try {
      cipherPayload = await this.cipher.encrypt(plaintext);
    } catch (error) {
      throw new SaveManagerError(
        'write_failed',
        `SaveManager.save: encryption failed (${describeError(error)})`,
      );
    }

    try {
      await this.storage.writeSlot(targetSlot, cipherPayload);
    } catch (error) {
      throw new SaveManagerError(
        'write_failed',
        `SaveManager.save: failed to write standby slot ${targetSlot} (${describeError(error)})`,
      );
    }

    let readBack: string | null;
    try {
      readBack = await this.storage.readSlot(targetSlot);
    } catch (error) {
      throw new SaveManagerError(
        'write_failed',
        `SaveManager.save: failed to verify standby slot ${targetSlot} (${describeError(error)})`,
      );
    }
    if (readBack !== cipherPayload) {
      throw new SaveManagerError(
        'write_failed',
        `SaveManager.save: standby slot ${targetSlot} read-back mismatch`,
      );
    }

    let decrypted: string;
    try {
      decrypted = await this.cipher.decrypt(readBack);
    } catch (error) {
      throw new SaveManagerError(
        'write_failed',
        `SaveManager.save: standby slot ${targetSlot} decrypt verification failed (${describeError(error)})`,
      );
    }
    if (decrypted !== plaintext) {
      throw new SaveManagerError(
        'write_failed',
        `SaveManager.save: standby slot ${targetSlot} plaintext mismatch`,
      );
    }

    try {
      await this.storage.writeActiveSlot(targetSlot);
    } catch (error) {
      throw new SaveManagerError(
        'write_failed',
        `SaveManager.save: failed to switch active slot to ${targetSlot} (${describeError(error)})`,
      );
    }

    this.latestData = data;
    this.hasLatestData = true;
    return { slot: targetSlot, verified: true };
  }

  async load<T = unknown>(): Promise<T | null> {
    let activeSlot: SaveSlot | null = null;
    try {
      activeSlot = await this.storage.readActiveSlot();
    } catch {
      activeSlot = null;
    }

    const candidates: SaveSlot[] = [];
    if (activeSlot) candidates.push(activeSlot);
    for (const slot of ['A', 'B'] as const) {
      if (!candidates.includes(slot)) candidates.push(slot);
    }

    let anyStored = false;
    let lastError: unknown = null;

    for (const slot of candidates) {
      let cipherPayload: string | null;
      try {
        cipherPayload = await this.storage.readSlot(slot);
      } catch (error) {
        anyStored = true;
        lastError = error;
        continue;
      }
      if (cipherPayload === null) continue;
      anyStored = true;
      try {
        const plaintext = await this.cipher.decrypt(cipherPayload);
        const parsed = JSON.parse(plaintext) as T;
        if (activeSlot !== slot) {
          try {
            await this.storage.writeActiveSlot(slot);
          } catch {
            // 激活槽修复失败不阻塞读取，下次仍可回退读取。
          }
        }
        this.latestData = parsed;
        this.hasLatestData = true;
        return parsed;
      } catch (error) {
        lastError = error;
      }
    }

    if (anyStored) {
      throw new SaveManagerError(
        'load_failed',
        `SaveManager.load: all save slots are corrupted (${describeError(lastError)})`,
      );
    }
    return null;
  }

  /** 导出当前存档（或显式传入的数据）为恢复码。 */
  async exportRecoveryCode(data?: unknown): Promise<string> {
    let target: unknown;
    if (arguments.length >= 1) {
      target = data;
    } else if (this.hasLatestData) {
      target = this.latestData;
    } else {
      const loaded = await this.load();
      if (loaded === null) {
        throw new SaveManagerError(
          'no_save_data',
          'SaveManager.exportRecoveryCode: no save data available',
        );
      }
      target = loaded;
    }
    if (target === null || typeof target !== 'object' || Array.isArray(target)) {
      throw new SaveManagerError(
        'invalid_data',
        'SaveManager.exportRecoveryCode: data must be a JSON object',
      );
    }
    let plaintext: string;
    try {
      const serialized = JSON.stringify(target);
      if (typeof serialized !== 'string') throw new Error('serialized value is undefined');
      plaintext = serialized;
    } catch (error) {
      throw new SaveManagerError(
        'invalid_data',
        `SaveManager.exportRecoveryCode: data is not JSON-serializable (${describeError(error)})`,
      );
    }
    try {
      return await encodeRecoveryCode(plaintext, this.subtle);
    } catch (error) {
      throw new SaveManagerError(
        'recovery_failed',
        `SaveManager.exportRecoveryCode: failed to encode recovery code (${describeError(error)})`,
      );
    }
  }

  /** 校验恢复码、解析存档并写入当前设备。 */
  async importRecoveryCode(code: string): Promise<unknown> {
    let plaintext: string;
    try {
      plaintext = await decodeRecoveryCode(code, this.subtle);
    } catch (error) {
      throw new SaveManagerError(
        'recovery_failed',
        `SaveManager.importRecoveryCode: invalid recovery code (${describeError(error)})`,
      );
    }
    let data: unknown;
    try {
      data = JSON.parse(plaintext);
    } catch (error) {
      throw new SaveManagerError(
        'recovery_failed',
        `SaveManager.importRecoveryCode: payload is not valid JSON (${describeError(error)})`,
      );
    }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      throw new SaveManagerError(
        'recovery_failed',
        'SaveManager.importRecoveryCode: recovery payload must be a JSON object',
      );
    }
    await this.save(data);
    return data;
  }
}
