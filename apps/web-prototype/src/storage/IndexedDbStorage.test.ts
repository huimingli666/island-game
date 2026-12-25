import { describe, expect, it } from 'vitest';
import {
  IndexedDbStorage,
  SAVE_STORAGE_KEYS,
  SlotCorruptionError,
  StorageError,
  createIndexedDbStore,
  createMemoryKeyValueStore,
  slotKey,
} from './IndexedDbStorage';

describe('IndexedDbStorage', () => {
  it('writes and reads A/B slots with SHA-256 checksums and active slot index', async () => {
    const store = createMemoryKeyValueStore<string>();
    const storage = new IndexedDbStorage({ store });
    expect(await storage.readSlot('A')).toBeNull();
    expect(await storage.readSlot('B')).toBeNull();
    expect(await storage.readActiveSlot()).toBeNull();

    await storage.writeSlot('A', 'cipher-A');
    await storage.writeSlot('B', 'cipher-B');
    expect(await storage.readSlot('A')).toBe('cipher-A');
    expect(await storage.readSlot('B')).toBe('cipher-B');

    const rawA = await store.get(SAVE_STORAGE_KEYS.slotA);
    expect(rawA).not.toBeNull();
    const record = JSON.parse(rawA as string) as {
      version: number;
      payload: string;
      sha256: string;
    };
    expect(record.version).toBe(1);
    expect(record.payload).toBe('cipher-A');
    expect(record.sha256).toMatch(/^[0-9a-f]{64}$/);

    await storage.writeActiveSlot('B');
    expect(await storage.readActiveSlot()).toBe('B');
    await storage.writeActiveSlot('A');
    expect(await storage.readActiveSlot()).toBe('A');
  });

  it('detects corrupted slot JSON, malformed records and checksum mismatches', async () => {
    const store = createMemoryKeyValueStore<string>();
    const storage = new IndexedDbStorage({ store });
    await storage.writeSlot('A', 'payload');
    const raw = JSON.parse((await store.get(slotKey('A'))) as string) as Record<string, unknown>;

    await store.set(slotKey('A'), JSON.stringify({ ...raw, payload: 'tampered' }));
    await expect(storage.readSlot('A')).rejects.toBeInstanceOf(SlotCorruptionError);
    await expect(storage.readSlot('A')).rejects.toMatchObject({ slot: 'A' });

    await store.set(slotKey('A'), '{bad json');
    await expect(storage.readSlot('A')).rejects.toMatchObject({
      name: 'SlotCorruptionError',
      slot: 'A',
    });

    await store.set(slotKey('A'), '[]');
    await expect(storage.readSlot('A')).rejects.toBeInstanceOf(SlotCorruptionError);

    await store.set(slotKey('A'), JSON.stringify({ version: 2, payload: 'x', sha256: 'y' }));
    await expect(storage.readSlot('A')).rejects.toBeInstanceOf(SlotCorruptionError);

    await store.set(slotKey('A'), JSON.stringify({ version: 1, payload: 1, sha256: 'y' }));
    await expect(storage.readSlot('A')).rejects.toBeInstanceOf(SlotCorruptionError);
  });

  it('treats malformed active slot metadata as null and validates write arguments', async () => {
    const store = createMemoryKeyValueStore<string>({
      [SAVE_STORAGE_KEYS.activeSlot]: 'C',
    });
    const storage = new IndexedDbStorage({ store });
    expect(await storage.readActiveSlot()).toBeNull();
    await expect(storage.writeActiveSlot('C' as unknown as 'A')).rejects.toBeInstanceOf(
      TypeError,
    );
    await expect(storage.writeSlot('A', 42 as unknown as string)).rejects.toBeInstanceOf(
      TypeError,
    );
  });

  it('supports memory stores with initial values and deletion', async () => {
    const store = createMemoryKeyValueStore<number>({ a: 1 });
    expect(await store.get('a')).toBe(1);
    expect(await store.get('missing')).toBeNull();
    await store.set('b', 2);
    expect(await store.get('b')).toBe(2);
    await store.delete('a');
    expect(await store.get('a')).toBeNull();
  });

  it('throws a StorageError when IndexedDB is unavailable', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      expect(() => createIndexedDbStore()).toThrow(StorageError);
      expect(() => new IndexedDbStorage()).toThrow(/IndexedDB is not available/);
    } finally {
      if (descriptor) {
        Object.defineProperty(globalThis, 'indexedDB', descriptor);
      } else {
        Reflect.deleteProperty(globalThis, 'indexedDB');
      }
    }
  });
});
