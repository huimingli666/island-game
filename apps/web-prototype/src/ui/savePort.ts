/**
 * 存档端口（T14）：与 apps/web-prototype/src/storage/SaveManager 结构兼容。
 * SaveManager 实例可直接作为 SavePort 注入 GameUiRoot / ParentalGateModal；
 * 单测可用内存假实现，不依赖 IndexedDB / WebCrypto。
 */
export interface SavePort {
  /** 加密写入存档（DiarySummaryModal 确认 / 护眼入夜收尾时调用）；SaveManager 提供。 */
  save?(data: unknown): Promise<unknown>;
  /** 导出恢复码（家长门导出按钮）。 */
  exportRecoveryCode(data?: unknown): Promise<string>;
  /** 校验并导入恢复码（家长门导入按钮）。 */
  importRecoveryCode(code: string): Promise<unknown>;
  /** 可选：读取当前存档（如主控需要 hydrate）。 */
  load?<T = unknown>(): Promise<T | null>;
}
