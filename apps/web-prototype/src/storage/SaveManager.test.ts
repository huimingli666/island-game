import { afterEach, describe, expect, it, vi } from 'vitest';
import { AesGcmCipher } from './AesGcmCipher';
import {
  IndexedDbStorage,
  SAVE_STORAGE_KEYS,
  createMemoryKeyValueStore,
  slotKey,
  type KeyValueStore,
} from './IndexedDbStorage';
import { SaveManager } from './SaveManager';
import { encodeRecoveryCode } from './RecoveryCode';

interface Harness {
  store: KeyValueStore<string>;
  storage: IndexedDbStorage;
  cipher: AesGcmCipher;
  manager: SaveManager;
}

async function createHarness(
  options: {
    store?: KeyValueStore<string>;
    cipher?: AesGcmCipher;
    persist?: () => Promise<boolean>;
  } = {},
): Promise<Harness> {
  const store = options.store ?? createMemoryKeyValueStore<string>();
  const storage = new IndexedDbStorage({ store });
  const cipher = options.cipher ?? (await AesGcmCipher.generate());
  const manager = new SaveManager({
    storage,
    cipher,
    requestPersistentStorage: options.persist,
  });
  return { store, storage, cipher, manager };
}

async function saveVersion(harness: Harness, version: number): Promise<void> {
  await harness.manager.save({ version, stars: version * 2 });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('SaveManager', () => {
  it('saves and loads data, alternating A/B slots and switching active index', async () => {
    const harness = await createHarness();
    const { manager, storage } = harness;
    expect(await manager.load()).toBeNull();

    expect(await manager.save({ day: 1, stars: 3, name: '波比' })).toEqual({
      slot: 'A',
      verified: true,
    });
    expect(await storage.readActiveSlot()).toBe('A');
    expect(await manager.load()).toEqual({ day: 1, stars: 3, name: '波比' });

    expect(await manager.save({ day: 2, stars: 5 })).toEqual({
      slot: 'B',
      verified: true,
    });
    expect(await storage.readActiveSlot()).toBe('B');
    expect(await manager.load()).toEqual({ day: 2, stars: 5 });

    expect(await manager.save({ day: 3, stars: 8 })).toEqual({
      slot: 'A',
      verified: true,
    });
    expect(await storage.readActiveSlot()).toBe('A');
    expect(await manager.load()).toEqual({ day: 3, stars: 8 });
  });

  it('requests persistent storage during initialize without throwing', async () => {
    const harness = await createHarness({ persist: async () => true });
    expect(await harness.manager.initialize()).toBe(true);

    const denied = await createHarness({ persist: async () => false });
    expect(await denied.manager.initialize()).toBe(false);

    const failing = await createHarness({
      persist: async () => {
        throw new Error('denied');
      },
    });
    expect(await failing.manager.initialize()).toBe(false);
  });

  it('falls back to navigator.storage.persist() by default', async () => {
    const harness = await createHarness();
    vi.stubGlobal('navigator', { storage: { persist: async () => true } });
    expect(await harness.manager.initialize()).toBe(true);

    vi.stubGlobal('navigator', {
      storage: {
        persist: async () => {
          throw new Error('quota');
        },
      },
    });
    expect(await harness.manager.initialize()).toBe(false);

    vi.stubGlobal('navigator', {});
    expect(await harness.manager.initialize()).toBe(false);
  });

  it('falls back to slot B when active slot A is corrupted and repairs the active index', async () => {
    const harness = await createHarness();
    await saveVersion(harness, 1); // A
    await saveVersion(harness, 2); // B
    await saveVersion(harness, 3); // A (active)
    expect(await harness.storage.readActiveSlot()).toBe('A');

    await harness.store.set(slotKey('A'), '{corrupted');
    const fresh = new SaveManager({
      storage: harness.storage,
      cipher: harness.cipher,
    });
    expect(await fresh.load()).toEqual({ version: 2, stars: 4 });
    expect(await harness.storage.readActiveSlot()).toBe('B');

    // 恢复后可继续写入：active 为 B，所以写入备用槽 A
    expect(await fresh.save({ version: 4, stars: 8 })).toEqual({
      slot: 'A',
      verified: true,
    });
    expect(await fresh.load()).toEqual({ version: 4, stars: 8 });
  });

  it('falls back when the active payload cannot be decrypted or parsed as JSON', async () => {
    const harness = await createHarness();
    await saveVersion(harness, 1); // A
    await saveVersion(harness, 2); // B
    await saveVersion(harness, 3); // A active

    const notJson = await harness.cipher.encrypt('not-json');
    await harness.storage.writeSlot('A', notJson);
    const fresh = new SaveManager({ storage: harness.storage, cipher: harness.cipher });
    expect(await fresh.load()).toEqual({ version: 2, stars: 4 });
    expect(await harness.storage.readActiveSlot()).toBe('B');
  });

  it('recovers when the active slot index is missing or malformed', async () => {
    const harness = await createHarness();
    await saveVersion(harness, 1); // A active
    await harness.store.delete(SAVE_STORAGE_KEYS.activeSlot);
    const fresh = new SaveManager({ storage: harness.storage, cipher: harness.cipher });
    expect(await fresh.load()).toEqual({ version: 1, stars: 2 });
    expect(await harness.storage.readActiveSlot()).toBe('A');

    await harness.store.set(SAVE_STORAGE_KEYS.activeSlot, 'Z');
    expect(await harness.storage.readActiveSlot()).toBeNull();
    expect(await fresh.load()).toEqual({ version: 1, stars: 2 });
  });

  it('throws a load_failed error when all available slots are corrupted', async () => {
    const both = await createHarness();
    await saveVersion(both, 1); // A
    await saveVersion(both, 2); // B
    await both.store.set(slotKey('A'), '{bad');
    await both.store.set(slotKey('B'), '{bad');
    await expect(both.manager.load()).rejects.toMatchObject({
      name: 'SaveManagerError',
      code: 'load_failed',
    });

    const onlyActive = await createHarness();
    await saveVersion(onlyActive, 1); // A, B empty
    await onlyActive.store.set(slotKey('A'), '{bad');
    await expect(onlyActive.manager.load()).rejects.toMatchObject({
      code: 'load_failed',
    });
  });

  it('preserves the previous complete slot when writing or verifying the standby slot fails', async () => {
    const harness = await createHarness();
    await saveVersion(harness, 1); // active A

    const writeSpy = vi
      .spyOn(harness.storage, 'writeSlot')
      .mockRejectedValueOnce(new Error('disk full'));
    await expect(harness.manager.save({ version: 2, stars: 4 })).rejects.toMatchObject({
      name: 'SaveManagerError',
      code: 'write_failed',
    });
    writeSpy.mockRestore();
    expect(await harness.storage.readActiveSlot()).toBe('A');
    expect(await harness.manager.load()).toEqual({ version: 1, stars: 2 });

    const readBackSpy = vi
      .spyOn(harness.storage, 'readSlot')
      .mockResolvedValueOnce('mismatched-ciphertext');
    await expect(harness.manager.save({ version: 2, stars: 4 })).rejects.toMatchObject({
      code: 'write_failed',
    });
    readBackSpy.mockRestore();
    expect(await harness.storage.readActiveSlot()).toBe('A');
    expect(await harness.manager.load()).toEqual({ version: 1, stars: 2 });
  });

  it('preserves the previous active slot when encryption, decryption verification or index switch fails', async () => {
    const harness = await createHarness();
    await saveVersion(harness, 1); // active A

    const encryptSpy = vi
      .spyOn(harness.cipher, 'encrypt')
      .mockRejectedValueOnce(new Error('crypto failure'));
    await expect(harness.manager.save({ version: 2, stars: 4 })).rejects.toMatchObject({
      code: 'write_failed',
    });
    encryptSpy.mockRestore();
    expect(await harness.manager.load()).toEqual({ version: 1, stars: 2 });

    const decryptSpy = vi
      .spyOn(harness.cipher, 'decrypt')
      .mockRejectedValueOnce(new Error('decrypt failure'));
    await expect(harness.manager.save({ version: 2, stars: 4 })).rejects.toMatchObject({
      code: 'write_failed',
    });
    decryptSpy.mockRestore();
    expect(await harness.storage.readActiveSlot()).toBe('A');
    expect(await harness.manager.load()).toEqual({ version: 1, stars: 2 });

    const activeSpy = vi
      .spyOn(harness.storage, 'writeActiveSlot')
      .mockRejectedValueOnce(new Error('index write failure'));
    await expect(harness.manager.save({ version: 2, stars: 4 })).rejects.toMatchObject({
      code: 'write_failed',
    });
    activeSpy.mockRestore();
    expect(await harness.storage.readActiveSlot()).toBe('A');
    expect(await harness.manager.load()).toEqual({ version: 1, stars: 2 });

    const activeReadSpy = vi
      .spyOn(harness.storage, 'readActiveSlot')
      .mockRejectedValueOnce(new Error('index read failure'));
    await expect(harness.manager.save({ version: 2, stars: 4 })).rejects.toMatchObject({
      code: 'write_failed',
    });
    activeReadSpy.mockRestore();
    expect(await harness.manager.load()).toEqual({ version: 1, stars: 2 });
  });

  it('logs decryption failure but still preserves the previous slot', async () => {
    const harness = await createHarness();
    await saveVersion(harness, 1); // active A
    const decryptSpy = vi
      .spyOn(harness.cipher, 'decrypt')
      .mockResolvedValueOnce('{"version":999,"stars":0}');
    await expect(harness.manager.save({ version: 2, stars: 4 })).rejects.toMatchObject({
      code: 'write_failed',
    });
    decryptSpy.mockRestore();
    expect(await harness.storage.readActiveSlot()).toBe('A');
    expect(await harness.manager.load()).toEqual({ version: 1, stars: 2 });
  });

  it('rejects non-object or non-serializable save data', async () => {
    const harness = await createHarness();
    const circular: { self?: unknown } = {};
    circular.self = circular;
    for (const bad of [null, undefined, 42, 'text', [], circular, () => 1]) {
      await expect(harness.manager.save(bad)).rejects.toMatchObject({
        name: 'SaveManagerError',
        code: 'invalid_data',
      });
    }
    expect(await harness.storage.readActiveSlot()).toBeNull();
  });

  it('exports and imports recovery codes across devices with fresh keys', async () => {
    const source = await createHarness();
    const data = { version: 7, stars: 9, diary: ['认识苹果', '数一数挖机'] };
    await source.manager.save(data);
    const code = await source.manager.exportRecoveryCode();
    expect(code.startsWith('ISLAND1.')).toBe(true);

    const target = await createHarness();
    expect(target.cipher.key).not.toBe(source.cipher.key);
    expect(await target.manager.importRecoveryCode(code)).toEqual(data);
    expect(await target.manager.load()).toEqual(data);
    // 从存档载入后可直接导出，且编码确定性一致
    expect(await target.manager.exportRecoveryCode()).toBe(code);

    const explicit = await source.manager.exportRecoveryCode({ stars: 1 });
    const restored = await createHarness();
    expect(await restored.manager.importRecoveryCode(explicit)).toEqual({ stars: 1 });
  });

  it('rejects missing, invalid, tampered or non-object recovery payloads', async () => {
    const empty = await createHarness();
    await expect(empty.manager.exportRecoveryCode()).rejects.toMatchObject({
      code: 'no_save_data',
    });

    const harness = await createHarness();
    await saveVersion(harness, 1);
    const code = await harness.manager.exportRecoveryCode();
    const parts = code.split('.');
    const checksum = parts[2] ?? '';
    const tamperedChecksum = `${checksum.slice(0, -1)}${checksum.endsWith('0') ? '1' : '0'}`;
    await expect(
      harness.manager.importRecoveryCode(`${parts[0]}.${parts[1]}.${tamperedChecksum}`),
    ).rejects.toMatchObject({ code: 'recovery_failed' });

    const notJson = await encodeRecoveryCode('not json');
    await expect(harness.manager.importRecoveryCode(notJson)).rejects.toMatchObject({
      code: 'recovery_failed',
    });
    const arrayPayload = await encodeRecoveryCode('[1,2]');
    await expect(harness.manager.importRecoveryCode(arrayPayload)).rejects.toMatchObject({
      code: 'recovery_failed',
    });
    const nullPayload = await encodeRecoveryCode('null');
    await expect(harness.manager.importRecoveryCode(nullPayload)).rejects.toMatchObject({
      code: 'recovery_failed',
    });
    await expect(harness.manager.importRecoveryCode(42 as unknown as string)).rejects.toMatchObject(
      { code: 'recovery_failed' },
    );

    const circular: { self?: unknown } = {};
    circular.self = circular;
    for (const bad of [null, undefined, [], circular]) {
      await expect(harness.manager.exportRecoveryCode(bad)).rejects.toMatchObject({
        code: 'invalid_data',
      });
    }
  });

  it('propagates write failures during recovery import', async () => {
    const harness = await createHarness();
    const code = await encodeRecoveryCode(JSON.stringify({ stars: 5 }));
    const writeSpy = vi
      .spyOn(harness.storage, 'writeSlot')
      .mockRejectedValueOnce(new Error('disk full'));
    await expect(harness.manager.importRecoveryCode(code)).rejects.toMatchObject({
      code: 'write_failed',
    });
    writeSpy.mockRestore();
    expect(await harness.manager.load()).toBeNull();
  });
});
