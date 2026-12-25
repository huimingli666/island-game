import { describe, expect, it } from 'vitest';
import { AesGcmCipher, CipherError } from './AesGcmCipher';
import { createMemoryKeyValueStore } from './IndexedDbStorage';
import { base64ToBytes, bytesToBase64 } from './encoding';

interface EnvelopeShape {
  version: number;
  algorithm: string;
  iv: string;
  data: string;
}

function parseEnvelope(payload: string): EnvelopeShape {
  return JSON.parse(payload) as EnvelopeShape;
}

function tamperFirstCipherByte(envelope: EnvelopeShape): string {
  const bytes = base64ToBytes(envelope.data);
  bytes[0] = (bytes[0] ?? 0) ^ 0xff;
  return JSON.stringify({ ...envelope, data: bytesToBase64(bytes) });
}

describe('AesGcmCipher', () => {
  it('generates a non-extractable AES-GCM 256 key', async () => {
    const cipher = await AesGcmCipher.generate();
    expect(cipher.key.extractable).toBe(false);
    expect(cipher.key.algorithm.name).toBe('AES-GCM');
    expect((cipher.key.algorithm as AesKeyAlgorithm).length).toBe(256);
    expect(cipher.key.usages).toEqual(['encrypt', 'decrypt']);
  });

  it('encrypts and decrypts Unicode text with a fresh 12-byte IV each time', async () => {
    const cipher = await AesGcmCipher.generate();
    const plaintext = JSON.stringify({ title: '光之积木岛', stars: 3, note: '✨' });
    const first = await cipher.encrypt(plaintext);
    const second = await cipher.encrypt(plaintext);
    expect(first).not.toBe(second);

    const envelope = parseEnvelope(first);
    expect(envelope.version).toBe(1);
    expect(envelope.algorithm).toBe('AES-GCM');
    expect(base64ToBytes(envelope.iv)).toHaveLength(12);
    expect(await cipher.decrypt(first)).toBe(plaintext);
    expect(await cipher.decrypt(second)).toBe(plaintext);
  });

  it('uses an injected random source and can be reconstructed from its key', async () => {
    const fixedRandom = {
      getRandomValues(array: Uint8Array): Uint8Array {
        array.fill(7);
        return array;
      },
    };
    const cipher = await AesGcmCipher.generate({ randomSource: fixedRandom });
    const first = await cipher.encrypt('fixed iv');
    const second = await cipher.encrypt('fixed iv');
    expect(first).toBe(second);

    const reconstructed = AesGcmCipher.fromKey(cipher.key, { randomSource: fixedRandom });
    expect(await reconstructed.decrypt(first)).toBe('fixed iv');
    expect(await reconstructed.encrypt('fixed iv')).toBe(first);
  });

  it('rejects tampered ciphertext, malformed envelopes and wrong keys', async () => {
    const cipher = await AesGcmCipher.generate();
    const other = await AesGcmCipher.generate();
    const payload = await cipher.encrypt('hello');
    const envelope = parseEnvelope(payload);

    await expect(cipher.decrypt(tamperFirstCipherByte(envelope))).rejects.toBeInstanceOf(
      CipherError,
    );
    await expect(other.decrypt(payload)).rejects.toBeInstanceOf(CipherError);
    await expect(cipher.decrypt('not json')).rejects.toBeInstanceOf(CipherError);
    await expect(cipher.decrypt('[]')).rejects.toBeInstanceOf(CipherError);
    await expect(cipher.decrypt('null')).rejects.toBeInstanceOf(CipherError);
    await expect(
      cipher.decrypt(JSON.stringify({ ...envelope, version: 2 })),
    ).rejects.toBeInstanceOf(CipherError);
    await expect(
      cipher.decrypt(JSON.stringify({ ...envelope, algorithm: 'AES-CBC' })),
    ).rejects.toBeInstanceOf(CipherError);
    await expect(cipher.decrypt(JSON.stringify({ ...envelope, iv: '!!!' }))).rejects.toBeInstanceOf(
      CipherError,
    );
    const shortIv = bytesToBase64(new Uint8Array(8));
    await expect(
      cipher.decrypt(JSON.stringify({ ...envelope, iv: shortIv })),
    ).rejects.toThrow(/12 bytes/);
  });

  it('validates that plaintext is a string', async () => {
    const cipher = await AesGcmCipher.generate();
    await expect(cipher.encrypt(123 as unknown as string)).rejects.toBeInstanceOf(CipherError);
  });

  it('loadOrCreate stores the non-extractable CryptoKey in a dedicated key slot', async () => {
    const keyStore = createMemoryKeyValueStore<CryptoKey>();
    const first = await AesGcmCipher.loadOrCreate(keyStore, 'island.save.key');
    expect(first.key.extractable).toBe(false);
    const stored = await keyStore.get('island.save.key');
    expect(stored).not.toBeNull();
    expect(stored?.extractable).toBe(false);

    const payload = await first.encrypt('persisted');
    const second = await AesGcmCipher.loadOrCreate(keyStore, 'island.save.key');
    expect(await second.decrypt(payload)).toBe('persisted');
    await expect(AesGcmCipher.loadOrCreate(keyStore, '')).rejects.toBeInstanceOf(CipherError);
  });
});
