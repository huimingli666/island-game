/**
 * WebCrypto AES-GCM 加密器：
 * - 密钥为不可导出 CryptoKey（extractable: false），可通过 KeyValueStore<CryptoKey> 存入独立键位；
 * - 每次加密随机生成 12 字节 IV；
 * - 密文载荷为 JSON 字符串，便于写入 A/B 槽位。
 */

import {
  base64ToBytes,
  bytesToBase64,
  toArrayBuffer,
  utf8Decode,
  utf8Encode,
} from './encoding';
import { StorageError, type KeyValueStore } from './IndexedDbStorage';

const AES_GCM_IV_BYTES = 12;
const AES_KEY_LENGTH_BITS = 256;
const ENVELOPE_VERSION = 1;

export class CipherError extends StorageError {
  constructor(message: string) {
    super(message);
    this.name = 'CipherError';
  }
}

export interface RandomSource {
  getRandomValues(array: Uint8Array): Uint8Array;
}

export interface AesGcmCipherOptions {
  subtle?: SubtleCrypto;
  randomSource?: RandomSource;
}

export interface AesGcmEnvelope {
  version: 1;
  algorithm: 'AES-GCM';
  iv: string;
  data: string;
}

function resolveCrypto(options: AesGcmCipherOptions): {
  subtle: SubtleCrypto;
  randomSource: RandomSource;
} {
  const cryptoApi = globalThis.crypto;
  const subtle = options.subtle ?? cryptoApi?.subtle;
  const randomSource = options.randomSource ?? cryptoApi;
  if (!subtle || !randomSource) {
    throw new CipherError('WebCrypto is not available in this environment');
  }
  return { subtle, randomSource };
}

function parseEnvelope(payload: string): AesGcmEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new CipherError('Cipher payload is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new CipherError('Cipher payload must be an object');
  }
  const record = parsed as Record<string, unknown>;
  if (
    record.version !== ENVELOPE_VERSION ||
    record.algorithm !== 'AES-GCM' ||
    typeof record.iv !== 'string' ||
    typeof record.data !== 'string'
  ) {
    throw new CipherError('Unsupported cipher envelope');
  }
  return {
    version: ENVELOPE_VERSION,
    algorithm: 'AES-GCM',
    iv: record.iv,
    data: record.data,
  };
}

export class AesGcmCipher {
  private readonly cryptoKey: CryptoKey;
  private readonly subtle: SubtleCrypto;
  private readonly randomSource: RandomSource;

  private constructor(
    key: CryptoKey,
    subtle: SubtleCrypto,
    randomSource: RandomSource,
  ) {
    this.cryptoKey = key;
    this.subtle = subtle;
    this.randomSource = randomSource;
  }

  /** 生成新的不可导出 AES-GCM 256 位密钥。 */
  static async generate(options: AesGcmCipherOptions = {}): Promise<AesGcmCipher> {
    const { subtle, randomSource } = resolveCrypto(options);
    const key = await subtle.generateKey(
      { name: 'AES-GCM', length: AES_KEY_LENGTH_BITS },
      false,
      ['encrypt', 'decrypt'],
    );
    return new AesGcmCipher(key, subtle, randomSource);
  }

  /** 使用已有 CryptoKey 构造（通常来自 IndexedDB 持久化的不可导出密钥）。 */
  static fromKey(key: CryptoKey, options: AesGcmCipherOptions = {}): AesGcmCipher {
    const { subtle, randomSource } = resolveCrypto(options);
    return new AesGcmCipher(key, subtle, randomSource);
  }

  /** 从独立键位读取不可导出密钥；不存在时生成并写入。 */
  static async loadOrCreate(
    keyStore: KeyValueStore<CryptoKey>,
    keyId: string,
    options: AesGcmCipherOptions = {},
  ): Promise<AesGcmCipher> {
    if (typeof keyId !== 'string' || keyId.length === 0) {
      throw new CipherError('AesGcmCipher.loadOrCreate: keyId must be a non-empty string');
    }
    const existing = await keyStore.get(keyId);
    if (existing) {
      return AesGcmCipher.fromKey(existing, options);
    }
    const cipher = await AesGcmCipher.generate(options);
    await keyStore.set(keyId, cipher.key);
    return cipher;
  }

  get key(): CryptoKey {
    return this.cryptoKey;
  }

  async encrypt(plaintext: string): Promise<string> {
    if (typeof plaintext !== 'string') {
      throw new CipherError('AesGcmCipher.encrypt: plaintext must be a string');
    }
    const iv = this.randomSource.getRandomValues(new Uint8Array(AES_GCM_IV_BYTES));
    const encrypted = await this.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      this.cryptoKey,
      toArrayBuffer(utf8Encode(plaintext)),
    );
    const envelope: AesGcmEnvelope = {
      version: ENVELOPE_VERSION,
      algorithm: 'AES-GCM',
      iv: bytesToBase64(iv),
      data: bytesToBase64(new Uint8Array(encrypted)),
    };
    return JSON.stringify(envelope);
  }

  async decrypt(payload: string): Promise<string> {
    const envelope = parseEnvelope(payload);
    let iv: Uint8Array;
    let data: Uint8Array;
    try {
      iv = base64ToBytes(envelope.iv);
      data = base64ToBytes(envelope.data);
    } catch {
      throw new CipherError('Cipher payload contains invalid base64');
    }
    if (iv.length !== AES_GCM_IV_BYTES) {
      throw new CipherError(`AES-GCM IV must be ${AES_GCM_IV_BYTES} bytes`);
    }
    let decrypted: ArrayBuffer;
    try {
      decrypted = await this.subtle.decrypt(
        { name: 'AES-GCM', iv: toArrayBuffer(iv) },
        this.cryptoKey,
        toArrayBuffer(data),
      );
    } catch {
      throw new CipherError('AES-GCM decryption failed');
    }
    return utf8Decode(new Uint8Array(decrypted));
  }
}
