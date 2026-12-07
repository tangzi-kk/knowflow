import { Notice, TFile, TFolder, type App } from 'obsidian';
import { isProtectedDocumentPath } from './vaultStructure.js';

export const REFINE_JUNK_POOL = '0️⃣输入/🗑️待精炼废话池';

/** 判断一篇 Markdown 笔记是否属于低信息量废话/空文档。 */
export function isLowValueJunkNote(file: TFile, content: string, minEffectiveChars = 35): boolean {
  if (!file || file.extension !== 'md') return false;
  if (isProtectedDocumentPath(file.path) || file.path.startsWith(REFINE_JUNK_POOL)) return false;
  if (/^(?:0️⃣输入|🎓成长notes_干货|💡碎片输入_闪念|📦项目note_技能)\.md$/.test(file.name)) return false;
  let body = content;
  if (body.startsWith('---')) {
    const end = body.indexOf('\n---', 3);
    if (end !== -1) body = body.slice(end + 4);
  }
  const stripped = body
    .replace(/^>.*$/gm, ' ')
    .replace(/^#+\s+.*$/gm, ' ')
    .replace(/\[(?:TOC|Related)\]/gi, ' ')
    .replace(/(?:待补充|待整理|TODO|暂无内容|占位|交稿|测试)/gi, ' ')
    .replace(/[\s\-_*`~|>#\[\]()]/g, '');
  const effectiveLen = stripped.length;
  if (effectiveLen < minEffectiveChars) return true;
  if (/(?:交稿|测试|废话|待删)/.test(file.basename) && effectiveLen < Math.max(120, minEffectiveChars * 3)) return true;
  return false;
}

async function ensureRefinePoolFolder(app: App, poolDir: string): Promise<void> {
  if (!(await app.vault.adapter.exists(poolDir))) {
    await app.vault.createFolder(poolDir);
  }
}

/** 将指定 Markdown 文件移入待精炼废话池。 */
export async function quarantineFilesToRefinePool(
  app: App,
  files: TFile[],
  manual = false,
  poolDir = REFINE_JUNK_POOL,
): Promise<number> {
  const targetDir = poolDir.trim() || REFINE_JUNK_POOL;
  await ensureRefinePoolFolder(app, targetDir);
  let moved = 0;
  for (const file of files) {
    if (!(file instanceof TFile) || file.extension !== 'md') continue;
    if (file.path.startsWith(targetDir)) continue;
    let target = `${targetDir}/${file.name}`;
    let bump = 2;
    while (await app.vault.adapter.exists(target)) {
      target = `${targetDir}/${file.basename} (${bump}).${file.extension}`;
      bump += 1;
    }
    try {
      if (app.fileManager?.renameFile) {
        await app.fileManager.renameFile(file, target);
      } else {
        await app.vault.rename(file, target);
      }
      moved += 1;
    } catch (err) {
      console.warn('[KnowFlow] quarantine move failed:', file.path, err);
    }
  }
  new Notice(
    moved > 0
      ? `已将 ${moved} 篇${manual ? '所选' : '疑似废话/空'}文档移入「${targetDir}」`
      : '未发现需要移入待精炼池的废话/空文档',
  );
  return moved;
}

/** 递归扫描文件夹并将低信息量废话/空文档移入待精炼废话池。 */
export async function scanAndQuarantineFolder(
  app: App,
  folder: TFolder,
  poolDir = REFINE_JUNK_POOL,
  minEffectiveChars = 35,
): Promise<number> {
  const targetDir = poolDir.trim() || REFINE_JUNK_POOL;
  const candidates: TFile[] = [];
  const walk = (f: TFolder): void => {
    for (const child of f.children ?? []) {
      if (child instanceof TFolder) {
        if (!child.name.startsWith('.') && !/^_?assets$/i.test(child.name) && child.path !== targetDir) {
          walk(child);
        }
      } else if (child instanceof TFile && child.extension === 'md') {
        candidates.push(child);
      }
    }
  };
  walk(folder);
  const matched: TFile[] = [];
  for (const file of candidates) {
    try {
      const content = await app.vault.read(file);
      if (isLowValueJunkNote(file, content, minEffectiveChars)) matched.push(file);
    } catch {
      // ignore unreadable files
    }
  }
  return quarantineFilesToRefinePool(app, matched, false, targetDir);
}
