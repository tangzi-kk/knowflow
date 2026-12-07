/**
 * 目录映射推导。依据 `01_OB↔飞书对比报告.md` + `00_同步方案设计_v2.md` §七。
 *
 * OB 25 个根目录 → 飞书 5 个顶级节点的映射规则：
 *   0️⃣输入 / S → 飞书"输入"
 *   2️⃣输出 / X → 飞书"输出"
 *   1️⃣🗃知识池 / Z / L / J / Q → 飞书"知识池"
 *   🪧导引 → 飞书"导引"
 *   3️⃣附件文件 → 飞书"附件"（特殊，非文档）
 *
 * 推导结果缓存到 `.feishu-sync/mapping.json`，不硬编码。
 */
import { Notice, TFolder, type App } from 'obsidian';
import { listWikiChildren } from './lark/cli.js';

export const MAPPING_FILE = '.feishu-sync/mapping.json';

/** 单条映射：OB 路径 → 飞书节点。 */
export interface DirMapping {
  /** OB 相对路径，如 "0️⃣输入/💡碎片输入（闪念）"。 */
  obPath: string;
  /** 飞书 node_token。 */
  feishuNodeToken: string;
  /** 飞书节点标题。 */
  feishuTitle: string;
}

/** 映射缓存。 */
export interface MappingCache {
  /** 生成时间。 */
  generatedAt: string;
  /** space_id。 */
  spaceId: string;
  /** 顶级节点。 */
  topNodes: Array<{ token: string; title: string }>;
  /** 详细映射。 */
  mappings: DirMapping[];
}

export interface MappingRename {
  oldPath: string;
  newPath: string;
  feishuTitle?: string;
}

/** OB 根目录 emoji → 飞书顶级节点标题（依据 01 对比报告）。 */
const ROOT_DIR_TO_FEISHU: Record<string, string> = {
  '0️⃣输入': '输入',
  '2️⃣输出': '输出',
  '1️⃣🗃知识池': '知识池',
  '1️⃣📚知识池': '知识池',
  '3️⃣附件文件': '附件',
  '🪧导引': '导引',
  '🧭导引': '导引',
  // 仅兼容旧 Vault 名称，不参与新目录创建或重命名。
  '1️⃣输出': '输出',
  '2️⃣🗃知识池': '知识池',
};

/**
 * 推导并缓存目录映射。
 * 1. 拉飞书顶级节点列表
 * 2. 按 emoji 规则匹配 OB 根目录 → 飞书顶级
 * 3. 递归匹配子目录（按标题模糊匹配）
 * 4. 写入 .feishu-sync/mapping.json
 *
 * @returns 推导的映射数
 */
export async function refreshMapping(app: App, spaceId: string): Promise<number> {
  if (!spaceId) {
    new Notice('⚠️ 未配置 space_id，请在设置页填写');
    return 0;
  }

  new Notice('🔄 推导目录映射...');

  // 保留上一轮的 node_token。目录标题可能刚在 Obsidian 端改过名，
  // 此时按标题重新匹配会丢掉身份；只要 token 仍是同一父节点的子节点，
  // 就沿用缓存，随后由当前的 Obsidian 优先策略把飞书标题改回一致值。
  const previous = await loadMapping(app);

  // 拉 5 个顶级节点
  const topNodes = listWikiChildren(spaceId, '');
  if (topNodes.length === 0) {
    new Notice('⚠️ 拉不到飞书顶级节点，请检查 space_id 和 lark-cli 登录态');
    return 0;
  }

  const mappings: DirMapping[] = [];

  // 顶级匹配
  for (const [obRoot, feishuTitle] of Object.entries(ROOT_DIR_TO_FEISHU)) {
    const matched = topNodes.find(n => n.title.includes(feishuTitle) || feishuTitle.includes(n.title));
    if (matched) {
      mappings.push({
        obPath: obRoot,
        feishuNodeToken: matched.node_token,
        feishuTitle: matched.title,
      });
    }
  }

  // 递归匹配子目录。飞书知识库的目录节点可能比本地多一层，
  // 但只沿着本地实际存在的目录向下匹配，避免把远端整棵树误写入本地。
  const root = app.vault.getRoot();
  for (const child of root.children) {
    if (!(child instanceof TFolder)) continue;
    if (!child.name || child.name.startsWith('.')) continue;
    if (!child.children.length) continue;
    // 找到这个根的飞书 token
    const rootMapping = mappings.find(m => m.obPath === child.name);
    if (!rootMapping) continue;

    await matchLocalFoldersToFeishu(
      child,
      rootMapping.feishuNodeToken,
      child.name,
      spaceId,
      mappings,
      previous?.mappings ?? [],
    );
  }

  // 写缓存
  const cache: MappingCache = {
    generatedAt: new Date().toISOString(),
    spaceId,
    topNodes: topNodes.map(n => ({ token: n.node_token, title: n.title })),
    mappings,
  };

  await ensureConfigDir(app);
  await app.vault.adapter.write(MAPPING_FILE, JSON.stringify(cache, null, 2));

  new Notice(`✅ 目录映射已更新（${mappings.length} 条）`);
  return mappings.length;
}

async function matchLocalFoldersToFeishu(
  localFolder: TFolder,
  feishuParentToken: string,
  localPath: string,
  spaceId: string,
  mappings: DirMapping[],
  previousMappings: readonly DirMapping[],
): Promise<void> {
  const feishuChildren = listWikiChildren(spaceId, feishuParentToken);
  for (const child of localFolder.children) {
    if (!(child instanceof TFolder) || !child.name || child.name.startsWith('.')) continue;
    const childPath = `${localPath}/${child.name}`;
    const cleanLocalName = cleanMappingName(child.name);
    const matchedByName = feishuChildren.find((node) => {
      const remoteName = cleanMappingName(node.title);
      return remoteName === cleanLocalName
        || remoteName.includes(cleanLocalName)
        || cleanLocalName.includes(remoteName);
    });
    const previousMapping = previousMappings.find((entry) => entry.obPath === childPath);
    const matched = matchedByName
      ?? (previousMapping
        ? feishuChildren.find((node) => node.node_token === previousMapping.feishuNodeToken)
        : undefined);
    if (!matched) continue;
    mappings.push({
      obPath: childPath,
      feishuNodeToken: matched.node_token,
      feishuTitle: matched.title,
    });
    await matchLocalFoldersToFeishu(
      child,
      matched.node_token,
      childPath,
      spaceId,
      mappings,
      previousMappings,
    );
  }
}

function cleanMappingName(name: string): string {
  return name
    .replace(/^(?:\d{2}_\d{4}_[SXZLQJ]_?\d+(?:_[a-z]\d+)?|[SXZLQJ]\d{2}\.[a-z]\d+|[SXZLQJ]\d{2})\s*(?:·|-)\s*/, '')
    .replace(/\s+/g, '')
    .trim();
}

/**
 * 读映射缓存。无缓存返回 null。
 */
export async function loadMapping(app: App): Promise<MappingCache | null> {
  try {
    if (!(await app.vault.adapter.exists(MAPPING_FILE))) return null;
    const raw = await app.vault.adapter.read(MAPPING_FILE);
    return JSON.parse(raw) as MappingCache;
  } catch (err) {
    console.warn('[sync/mapping] load failed:', err);
    return null;
  }
}

/**
 * 查 OB 路径对应的飞书节点 token。
 */
export function lookupFeishuNode(cache: MappingCache, obPath: string): DirMapping | null {
  // 精确匹配
  const exact = cache.mappings.find(m => m.obPath === obPath);
  if (exact) return exact;

  // 前缀匹配（取最长匹配）
  let best: DirMapping | null = null;
  for (const m of cache.mappings) {
    if (obPath.startsWith(m.obPath + '/') || obPath.startsWith(m.obPath)) {
      if (!best || m.obPath.length > best.obPath.length) best = m;
    }
  }
  return best;
}

/** 本地目录改名后同步移动映射缓存中的路径，不改变飞书 node_token。 */
export async function rebaseMappingPaths(
  app: App,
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
  await ensureConfigDir(app);
  await app.vault.adapter.write(MAPPING_FILE, JSON.stringify({
    ...cache,
    generatedAt: new Date().toISOString(),
    mappings,
  }, null, 2));
}

async function ensureConfigDir(app: App): Promise<void> {
  const dir = '.feishu-sync';
  if (!(await app.vault.adapter.exists(dir))) {
    try {
      await app.vault.adapter.mkdir(dir);
    } catch {
      /* ignore */
    }
  }
}
