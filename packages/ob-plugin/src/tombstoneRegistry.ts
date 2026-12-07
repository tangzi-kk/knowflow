/**
 * 废号绝不回收（Tombstone Locking）。
 *
 * 被删除或废弃文档的长编码永久锁定为墓碑，绝不复用分配给新文档，
 * 确保历史死链与双轨对齐零撞码。
 * 墓碑元数据持久化保存在 `.feishu-sync/tombstones.json` 中。
 */

export const TOMBSTONE_FILE = '.feishu-sync/tombstones.json';

export interface TombstoneRecord {
  code: string;
  shortCode?: string;
  documentId?: string;
  originalPath: string;
  deletedAt: string;
}

interface VaultAdapterLike {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  write(path: string, content: string): Promise<void>;
  mkdir?(path: string): Promise<void>;
}

export async function loadTombstones(adapter?: VaultAdapterLike | null): Promise<TombstoneRecord[]> {
  if (!adapter) return [];
  try {
    if (await adapter.exists(TOMBSTONE_FILE)) {
      const raw = await adapter.read(TOMBSTONE_FILE);
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed as TombstoneRecord[];
    }
  } catch (error) {
    console.warn('[KnowFlow] Failed to read tombstones file:', error);
  }
  return [];
}

export async function loadTombstoneCodes(adapter?: VaultAdapterLike | null): Promise<Set<string>> {
  const records = await loadTombstones(adapter);
  const set = new Set<string>();
  for (const r of records) {
    if (r.code) set.add(r.code);
    if (r.shortCode) set.add(r.shortCode);
  }
  return set;
}

export async function findTombstoneByDocumentId(
  adapter: VaultAdapterLike | null | undefined,
  documentId: string,
): Promise<TombstoneRecord | null> {
  if (!adapter || !documentId) return null;
  const records = await loadTombstones(adapter);
  return records.find((r) => r.documentId === documentId) ?? null;
}

export async function recordTombstone(
  adapter: VaultAdapterLike,
  record: TombstoneRecord,
): Promise<void> {
  await recordTombstones(adapter, [record]);
}

export async function recordTombstones(
  adapter: VaultAdapterLike,
  newRecords: TombstoneRecord[],
): Promise<void> {
  if (newRecords.length === 0) return;
  const current = await loadTombstones(adapter);
  const byCode = new Map<string, TombstoneRecord>();
  for (const item of current) {
    if (item.code) byCode.set(item.code, item);
  }
  for (const item of newRecords) {
    if (item.code) byCode.set(item.code, item);
  }
  const merged = [...byCode.values()];
  if (adapter.mkdir && !(await adapter.exists('.feishu-sync'))) {
    await adapter.mkdir('.feishu-sync');
  }
  await adapter.write(TOMBSTONE_FILE, JSON.stringify(merged, null, 2));
}
