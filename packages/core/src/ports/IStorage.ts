/**
 * 存档槽位标识：A/B 双槽位原子切换，防止强退或断电造成坏档。
 * 与路径 U 存档 Schema 完全一致。
 */
export type SaveSlot = 'A' | 'B';

/**
 * 存储端口：核心逻辑只读写“已加密的密文载荷”，
 * 不感知 IndexedDB、WebCrypto 或任何浏览器 API（由 apps 层实现）。
 */
export interface IStorage {
  /** 读取指定槽位的密文载荷；槽位为空时返回 null。 */
  readSlot(slot: SaveSlot): Promise<string | null>;
  /** 写入指定槽位的密文载荷。 */
  writeSlot(slot: SaveSlot, cipherPayload: string): Promise<void>;
  /** 读取当前激活槽位索引；尚未初始化时返回 null。 */
  readActiveSlot(): Promise<SaveSlot | null>;
  /** 在备用槽位校验成功后才更新激活槽位索引。 */
  writeActiveSlot(slot: SaveSlot): Promise<void>;
}
