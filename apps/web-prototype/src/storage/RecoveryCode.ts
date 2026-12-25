/**
 * 家长端恢复码（Base64 + SHA-256 校验和字符串）：
 * 格式：ISLAND1.<base64(UTF-8 JSON)>.<sha256 hex>
 * 用于 iOS Safari 自动清理站点存储时的离线备份 / 恢复。
 */

import {
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  toArrayBuffer,
  utf8Decode,
  utf8Encode,
} from './encoding';
import { StorageError } from './IndexedDbStorage';

export const RECOVERY_CODE_PREFIX = 'ISLAND1';

export class RecoveryCodeError extends StorageError {
  constructor(message: string) {
    super(message);
    this.name = 'RecoveryCodeError';
  }
}

function resolveSubtle(subtle?: SubtleCrypto): SubtleCrypto {
  const available = subtle ?? globalThis.crypto?.subtle;
  if (!available) {
    throw new RecoveryCodeError('WebCrypto SubtleCrypto is not available');
  }
  return available;
}

async function sha256Hex(text: string, subtle: SubtleCrypto): Promise<string> {
  const digest = await subtle.digest('SHA-256', toArrayBuffer(utf8Encode(text)));
  return bytesToHex(new Uint8Array(digest));
}

export async function encodeRecoveryCode(
  payloadJson: string,
  subtle?: SubtleCrypto,
): Promise<string> {
  if (typeof payloadJson !== 'string') {
    throw new RecoveryCodeError('Recovery payload must be a string');
  }
  const checksum = await sha256Hex(payloadJson, resolveSubtle(subtle));
  return `${RECOVERY_CODE_PREFIX}.${bytesToBase64(utf8Encode(payloadJson))}.${checksum}`;
}

export async function decodeRecoveryCode(
  code: string,
  subtle?: SubtleCrypto,
): Promise<string> {
  if (typeof code !== 'string') {
    throw new RecoveryCodeError('Recovery code must be a string');
  }
  const parts = code.trim().split('.');
  if (parts.length !== 3) {
    throw new RecoveryCodeError('Invalid recovery code format');
  }
  const [prefix, encoded, checksum] = parts;
  if (prefix !== RECOVERY_CODE_PREFIX) {
    throw new RecoveryCodeError('Unsupported recovery code version');
  }
  if (!encoded || !checksum) {
    throw new RecoveryCodeError('Invalid recovery code format');
  }
  let payload: string;
  try {
    payload = utf8Decode(base64ToBytes(encoded));
  } catch {
    throw new RecoveryCodeError('Invalid recovery code payload');
  }
  const expected = await sha256Hex(payload, resolveSubtle(subtle));
  if (expected !== checksum) {
    throw new RecoveryCodeError('Recovery code checksum mismatch');
  }
  return payload;
}
