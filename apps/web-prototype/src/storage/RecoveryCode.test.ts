import { describe, expect, it } from 'vitest';
import {
  RECOVERY_CODE_PREFIX,
  RecoveryCodeError,
  decodeRecoveryCode,
  encodeRecoveryCode,
} from './RecoveryCode';
import { bytesToBase64, utf8Encode } from './encoding';

describe('RecoveryCode', () => {
  it('round-trips JSON payloads with a SHA-256 checksum', async () => {
    const payload = JSON.stringify({ stars: 9, diary: ['认识苹果'] });
    const code = await encodeRecoveryCode(payload);
    expect(code.startsWith(`${RECOVERY_CODE_PREFIX}.`)).toBe(true);
    expect(code.split('.')).toHaveLength(3);
    expect(await decodeRecoveryCode(code)).toBe(payload);
    expect(await decodeRecoveryCode(`  ${code}  `)).toBe(payload);
  });

  it('rejects wrong format, prefix, base64 and checksum', async () => {
    const payload = JSON.stringify({ stars: 1 });
    const code = await encodeRecoveryCode(payload);
    const [prefix, encoded, checksum] = code.split('.') as [string, string, string];
    const wrongChecksum = `${checksum.slice(0, -1)}${checksum.endsWith('0') ? '1' : '0'}`;

    await expect(decodeRecoveryCode(42 as unknown as string)).rejects.toBeInstanceOf(
      RecoveryCodeError,
    );
    await expect(decodeRecoveryCode('only.two')).rejects.toThrow(/format/);
    await expect(decodeRecoveryCode(`ISLAND0.${encoded}.${checksum}`)).rejects.toThrow(
      /version/,
    );
    await expect(decodeRecoveryCode(`${prefix}..${checksum}`)).rejects.toThrow(/format/);
    await expect(decodeRecoveryCode(`${prefix}.${encoded}.`)).rejects.toThrow(/format/);
    await expect(decodeRecoveryCode(`${prefix}.!!!.${checksum}`)).rejects.toThrow(/payload/);
    await expect(decodeRecoveryCode(`${prefix}.${encoded}.${wrongChecksum}`)).rejects.toThrow(
      /checksum/,
    );
    await expect(encodeRecoveryCode(null as unknown as string)).rejects.toBeInstanceOf(
      RecoveryCodeError,
    );
    // 未使用变量保护
    expect(bytesToBase64(utf8Encode('x'))).toBe('eA==');
  });
});
