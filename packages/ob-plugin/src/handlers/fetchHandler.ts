/**
 * POST /fetch — 飞书→OB 落地主链路。
 *
 * 依据 `00_同步方案设计_v2.md` §6.1：
 * 1. lark-cli docs +fetch --doc-format markdown → 正文 md
 * 2. lark-cli docs +fetch --doc-format xml --detail with-ids → file_token 列表 + callout 颜色 + docx obj_token
 * 3. 图片 authcode URL → feishu://TOKEN
 * 4. exists 检查：已有同 feishu_id → 更新分支；无 → 新建
 * 5. 组装 YAML（feishu_id/feishu_doc_id/feishu_title/sync_time）+ 正文
 * 6. 文件名 = 安全清洗(feishu_title)，写入 dir
 * 7. 为落地文件创建待确认的知识库整理提案（不静默编码）
 * 8. 返回落地路径 + proposal 引用
 */
import {
  PROTOCOL_VERSION,
  metadataHash,
  type FetchRequest,
  type FetchResponse,
} from '@sync/shared';
import { App, TFile, TFolder } from 'obsidian';
import type { RequestContext } from '../server.js';
import type { FeishuSyncSettings, PluginState } from '../settings.js';
import {
  parseFile,
  buildInitialFrontmatter,
  mergeFrontmatterForUpdate,
  assembleMd,
  makeFilename,
  makePath,
} from '../fileio/writer.js';
import { findUniqueVaultBinding } from '../vaultBinding.js';
import { normalizeVaultDir, normalizeVaultMarkdownPath } from '../vaultPath.js';
import { assertReplacementBinding } from '../bindingIndex.js';
import { fetchRemoteDocument } from '../remoteDocument.js';
import { decideThreeWaySync, planSyncExecution } from '../syncDecision.js';
import { createRecoverySnapshot } from '../recovery.js';
import { loadMapping } from '../metadataMapping.js';
import { buildAutomaticMetadata } from '../metadataRecognition.js';

export interface FetchDeps {
  app: App;
  settings: FeishuSyncSettings;
  state: PluginState;
  notice: (msg: string) => void;
  /**
   * 由主插件知识库事务工作流注入。handler 只请求预览提案，
   * 不在内容落地链路里自行实现编码事务或发布同步事件。
   */
  createKnowledgeProposal: (input: {
    paths: string[];
    source: 'fetch' | 'clip';
  }) => Promise<{ proposalId: string; protocolVersion: typeof PROTOCOL_VERSION }>;
}

export function createFetchHandler(deps: FetchDeps) {
  return async (ctx: RequestContext): Promise<FetchResponse> => {
    const req = ctx.body as FetchRequest;
    if (!req?.node_token) {
      const e = new Error('node_token is required') as Error & { code: string; status: number };
      e.code = 'MISSING_TOKEN';
      e.status = 400;
      throw e;
    }

    const { node_token, space_id, dir } = req;
    const settings = deps.settings;
    const targetDir = normalizeVaultDir(dir ?? settings.defaultDir);
    const replacePath = req.replace_path
      ? normalizeVaultMarkdownPath(req.replace_path)
      : undefined;

    deps.notice(`⬇ 同步飞书文档 ${node_token.slice(0, 8)}...`);

    const remote = fetchRemoteDocument({
      nodeToken: node_token,
      spaceId: space_id,
      objToken: req.obj_token,
    });

    const processedMd = remote.body;
    const objToken = remote.objToken;
    const feishuTitle = remote.title;
    const mapping = await loadMapping(deps.app);
    // 直接同步路径不会经过浏览器侧 AI 表单，因此在 OB 端补齐可确定字段。
    // 只填空值，远端卡片和用户明确提交的值优先。
    const derivedMeta = buildAutomaticMetadata({
      path: makePath(targetDir, makeFilename(feishuTitle, req.filename)),
      title: feishuTitle,
      body: processedMd,
      frontmatter: remote.meta,
      mapping,
    });
    const meta = {
      ...remote.meta,
      ...derivedMeta,
      ...nonEmptyMeta(req.meta),
    };
    if (Object.keys(meta).length > 0) {
      deps.notice(`📋 提取/补齐 ${Object.keys(meta).length} 个元数据字段`);
    }

    // 步骤 4：exists 检查
    const existingFile = await findUniqueVaultBinding(deps.app, node_token);
    const syncTime = new Date().toISOString();
    let action: 'created' | 'updated';
    let finalPath: string;

    if (existingFile) {
      // 更新分支：保留用户改的元数据，只刷正文 + 绑定字段
      action = 'updated';
      const existing = await deps.app.vault.read(existingFile);
      const parsed = parseFile(existing);
      finalPath = existingFile.path;
      const decision = decideThreeWaySync({
        baseHash: parsed.frontmatter.sync_hash as string | undefined,
        localHash: parsed.hash,
        remoteHash: remote.hash,
      });
      const execution = planSyncExecution('pull', decision);
      if (execution !== 'skip') {
        const merged = mergeFrontmatterForUpdate(
          parsed.frontmatter,
          node_token,
          objToken,
          feishuTitle,
          syncTime,
          meta,
        );
        const existingMetaHash = typeof parsed.frontmatter.sync_meta_hash === 'string'
          ? parsed.frontmatter.sync_meta_hash
          : '';
        merged.sync_meta_hash = existingMetaHash || metadataHash(remote.meta);
        const content = assembleMd(merged, processedMd);
        await createRecoverySnapshot(deps.app.vault.adapter, {
          originalPath: existingFile.path,
          content: existing,
          source: 'local',
        });
        await deps.app.vault.modify(existingFile, content);
        deps.notice(`✏ 已更新 ${existingFile.name}`);
      } else {
        // 正文无变化时仍允许补齐缺失 YAML；不能把“正文 hash 未变”当成
        // “元数据也无需同步”。用户已有非空值仍由 merge 函数保留。
        const merged = mergeFrontmatterForUpdate(
          parsed.frontmatter,
          node_token,
          objToken,
          feishuTitle,
          syncTime,
          meta,
        );
        const existingMetaHash = typeof parsed.frontmatter.sync_meta_hash === 'string'
          ? parsed.frontmatter.sync_meta_hash
          : '';
        merged.sync_meta_hash = existingMetaHash || metadataHash(remote.meta);
        const metadataContent = assembleMd(merged, processedMd);
        if (metadataContent !== existing) {
          await createRecoverySnapshot(deps.app.vault.adapter, {
            originalPath: existingFile.path,
            content: existing,
            source: 'local',
          });
          await deps.app.vault.modify(existingFile, metadataContent);
          deps.notice(`📋 已补齐 ${existingFile.name} 的 YAML 元数据`);
        } else {
          deps.notice(`⏭ 无变化 ${existingFile.name}`);
        }
      }
    } else {
      // 新建分支
      action = 'created';
      const filename = makeFilename(feishuTitle, req.filename);
      const relativePath = makePath(targetDir, filename);

      // 确保目录存在
      await ensureFolder(deps.app, targetDir);

      const fm = buildInitialFrontmatter(node_token, objToken, feishuTitle, syncTime, meta);
      fm.sync_meta_hash = metadataHash(remote.meta);
      const content = assembleMd(fm, processedMd);

      // 检查文件是否已存在（同名不同 feishu_id）
      const replaceFile = replacePath
        ? deps.app.vault.getAbstractFileByPath(replacePath)
        : null;
      const existing = deps.app.vault.getAbstractFileByPath(relativePath);
      if (replaceFile instanceof TFile) {
        const replacementContent = await deps.app.vault.read(replaceFile);
        assertReplacementBinding(replacementContent, node_token, replaceFile.path);
        await createRecoverySnapshot(deps.app.vault.adapter, {
          originalPath: replaceFile.path,
          content: replacementContent,
          source: 'local',
        });
        await deps.app.vault.modify(replaceFile, content);
        finalPath = replaceFile.path;
        action = 'updated';
      } else if (existing instanceof TFile) {
        // 同名冲突：加后缀
        const conflictPath = makePath(targetDir, `${filename.replace(/\.md$/, '')}-${node_token.slice(0, 6)}.md`);
        await deps.app.vault.create(conflictPath, content);
        finalPath = conflictPath;
      } else {
        const created = await deps.app.vault.create(relativePath, content);
        finalPath = created.path;
      }

      deps.notice(`✅ 已创建 ${filename}`);

    }

    const proposal = await createPendingProposal(deps, finalPath);
    return {
      ok: true,
      path: finalPath,
      filename: finalPath.split('/').pop() ?? '',
      action,
      feishu_title: feishuTitle,
      proposalId: proposal.proposalId,
      requiresConfirmation: true,
      protocolVersion: proposal.protocolVersion,
    };
  };
}

function nonEmptyMeta(meta: FetchRequest['meta']): Record<string, unknown> {
  if (!meta || typeof meta !== 'object') return {};
  return Object.fromEntries(Object.entries(meta).filter(([, value]) => {
    if (value === undefined || value === null || value === '') return false;
    return !Array.isArray(value) || value.length > 0;
  }));
}

async function createPendingProposal(
  deps: FetchDeps,
  path: string,
): Promise<{ proposalId: string; protocolVersion: typeof PROTOCOL_VERSION }> {
  try {
    return await deps.createKnowledgeProposal({ paths: [path], source: 'fetch' });
  } catch (error) {
    throw proposalFailure(path, error);
  }
}

function proposalFailure(path: string, cause: unknown): Error & { code: string; status: number } {
  const error = new Error(
    `内容已落地到 ${path}，但整理提案创建失败；请先检查该文件，不要盲目重试。`
      + ` 原因：${cause instanceof Error ? cause.message : String(cause)}`,
  ) as Error & { code: string; status: number };
  error.code = 'KNOWLEDGE_PROPOSAL_FAILED_AFTER_LANDING';
  error.status = 500;
  return error;
}

/**
 * 确保目录存在（递归创建）。
 */
async function ensureFolder(app: App, dir: string): Promise<void> {
  if (!dir || dir === '.' || dir === '/') return;
  const existing = app.vault.getAbstractFileByPath(dir);
  if (existing instanceof TFolder) return;
  try {
    await app.vault.createFolder(dir);
  } catch {
    // 可能父目录也不存在，递归
    const parent = dir.split('/').slice(0, -1).join('/');
    if (parent) await ensureFolder(app, parent);
    try {
      await app.vault.createFolder(dir);
    } catch {
      // 已存在或其他错误，忽略
    }
  }
}
