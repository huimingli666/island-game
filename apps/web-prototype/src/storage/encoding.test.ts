import { describe, expect, it } from 'vitest';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  utf8Decode,
  utf8Encode,
} from './encoding';

describe('storage encoding helpers', () => {
  it('round-trips UTF-8 text and Base64', () => {
    const text = '光之积木岛 ✨ ready';
    const bytes = utf8Encode(text);
    expect(utf8Decode(bytes)).toBe(text);
    const encoded = bytesToBase64(bytes);
    expect(encoded).toBe(btoa(String.fromCharCode(...bytes)));
    expect(utf8Decode(base64ToBytes(encoded))).toBe(text);
  });

  it('handles empty bytes and hex encoding', () => {
    expect(bytesToBase64(new Uint8Array())).toBe('');
    expect(base64ToBytes('')).toEqual(new Uint8Array());
    expect(bytesToHex(new Uint8Array([0, 1, 15, 16, 255]))).toBe('00010f10ff');
  });

  it('encodes payloads larger than a single chunk', () => {
    const large = 'a'.repeat(70000);
    const encoded = bytesToBase64(utf8Encode(large));
    expect(utf8Decode(base64ToBytes(encoded))).toBe(large);
  });
});
