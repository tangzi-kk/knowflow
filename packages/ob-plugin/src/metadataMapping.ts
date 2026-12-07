/**
 * 运行时目录映射缓存的无 Obsidian 依赖读写层。
 *
 * 把这部分从 mapping.ts 拆出后，纯规则测试不需要加载 Obsidian 运行时；
 * 真正的映射刷新仍由 mapping.ts 负责调用 lark-cli。
 */
export const MAPPING_FILE = '.feishu-sync/mapping.json';

export interface MappingEntry {
  obPath: string;
  feishuNodeToken: string;
  feishuTitle: string;
}

export interface MappingCache {
  generatedAt: string;
  spaceId: string;
  topNodes: Array<{ token: string; title: string }>;
  mappings: MappingEntry[];
}

interface MappingAppLike {
  vault: {
    adapter: {
      exists(path: string): Promise<boolean>;
      read(path: string): Promise<string>;
      write(path: string, content: string): Promise<void>;
      mkdir?(path: string): Promise<void>;
    };
  };
}

export interface MappingRename {
  oldPath: string;
  newPath: string;
  /** 远端节点已成功改名时，同时更新缓存中的标题，避免下次启动重复回写。 */
  feishuTitle?: string;
}

export async function loadMapping(app: MappingAppLike): Promise<MappingCache | null> {
  try {
    if (!(await app.vault.adapter.exists(MAPPING_FILE))) return null;
    const raw = await app.vault.adapter.read(MAPPING_FILE);
    const parsed = JSON.parse(raw) as MappingCache;
    if (!parsed || !Array.isArray(parsed.mappings)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function rebaseMappingPaths(
  app: MappingAppLike,
  renames: readonly MappingRename[],
): Promise<void> {
  if (renames.length === 0) return;
  const cache = await loadMapping(app);
  if (!cache) return;
  const ordered = [...renames].sort((left, right) => right.oldPath.length - left.oldPath.length);
  const mappings = cache.mappings.map((mapping) => {
    const rename = ordered.find((candidate) => (
      mapping.obPath === candidate.oldPath
      || mapping.obPath.startsWith(`${candidate.oldPath}/`)
    ));
    if (!rename) return mapping;
    return {
      ...mapping,
      obPath: `${rename.newPath}${mapping.obPath.slice(rename.oldPath.length)}`,
      ...(mapping.obPath === rename.oldPath && rename.feishuTitle
        ? { feishuTitle: rename.feishuTitle }
        : {}),
    };
  });
  if (app.vault.adapter.mkdir && !(await app.vault.adapter.exists('.feishu-sync'))) {
    await app.vault.adapter.mkdir('.feishu-sync');
  }
  await app.vault.adapter.write(MAPPING_FILE, JSON.stringify({
    ...cache,
    generatedAt: new Date().toISOString(),
    mappings,
  }, null, 2));
}
