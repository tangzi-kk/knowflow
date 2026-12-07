import { Modal, Notice, TFile, TFolder, type App } from 'obsidian';
import {
  OBSIDIAN_LARK_DOC_ACTION,
  parseObsidianLarkDocParams,
  type FetchRequest,
} from '@sync/shared';
import type { FeishuSyncPlugin } from './main.js';
import { createFetchHandler } from './handlers/fetchHandler.js';
import { resolveNodeTokenFromUrl } from './lark/cli.js';
import { normalizeVaultDir } from './vaultPath.js';
import { isProtectedDocumentPath } from './vaultStructure.js';

type TriggerSource = 'protocol' | 'command' | 'clipper';

interface TriggerInput {
  node_token?: string;
  obj_token?: string;
  space_id?: string;
  title?: string;
  url?: string;
  dir?: string;
  replace_path?: string;
  source: TriggerSource;
}

export function registerFetchEntrypoints(plugin: FeishuSyncPlugin): void {
  plugin.registerObsidianProtocolHandler(OBSIDIAN_LARK_DOC_ACTION, (params) => {
    const parsed = parseObsidianLarkDocParams(params);
    void triggerFetch(plugin, {
      node_token: parsed.node_token || parsed.token,
      obj_token: parsed.obj_token,
      space_id: parsed.space_id,
      title: parsed.title,
      url: parsed.url,
      dir: parsed.dir,
      source: 'protocol',
    });
  });

  plugin.addCommand({
    id: 'fetch-feishu-doc',
    name: '拉取飞书文档',
    callback: () => openFetchToDirectory(plugin, plugin.settings.defaultDir),
  });

  plugin.registerEvent(
    plugin.app.vault.on('create', (file) => {
      if (!(file instanceof TFile) || file.extension !== 'md') return;
      window.setTimeout(() => {
        void handleClipperPlaceholder(plugin, file);
      }, 250);
    }),
  );
}

/** 文件树右键的“剪藏到这里”入口；只负责采集，不改变标签或结构编码。 */
export function openFetchToDirectory(plugin: FeishuSyncPlugin, directory: string): void {
  new FeishuInputModal(plugin.app, async (value) => {
    const parsed = parseUserInput(value);
    await triggerFetch(plugin, {
      ...parsed,
      dir: directory,
      source: 'command',
    });
  }, '剪藏到这里').open();
}

async function triggerFetch(plugin: FeishuSyncPlugin, input: TriggerInput): Promise<void> {
  const resolved = normalizeInput(plugin, input);
  if (!resolved.node_token) {
    new Notice('无法识别飞书文档 token');
    return;
  }

  const req: FetchRequest = {
    node_token: resolved.node_token,
    obj_token: resolved.obj_token,
    space_id: resolved.space_id || plugin.settings.spaceId,
    dir: resolved.dir || plugin.settings.defaultDir,
    filename: resolved.title,
    replace_path: resolved.replace_path,
  };

  const run = async (dir?: string) => {
    try {
      const handler = createFetchHandler({
        app: plugin.app,
        settings: plugin.settings,
        state: plugin.state,
        notice: (message) => new Notice(message),
        createKnowledgeProposal: (proposalInput) => plugin.createKnowledgeProposal(proposalInput),
      });
      const targetDir = normalizeVaultDir(dir || req.dir || plugin.settings.defaultDir);
      const result = await plugin.syncCoordinator.run(`document:${req.node_token}`, undefined, () =>
        plugin.syncCoordinator.run(`directory:${targetDir}`, undefined, () => handler({
          method: 'POST',
          url: '/fetch',
          path: '/fetch',
          query: new URLSearchParams(),
          body: { ...req, dir: targetDir },
          token: '',
        })));
      new Notice(
        `${result.action === 'created' ? '已创建' : '已更新'}：${result.path}；整理提案待确认`,
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (/Document page has been deleted/i.test(errMsg) || /3380003/.test(errMsg)) {
        new Notice(`⚠️ 飞书云端文档已删除（Token: ${req.node_token.slice(0, 8)}...），已保留本地副本`);
        return;
      }
      if (/not found/i.test(errMsg) || /131005/.test(errMsg)) {
        new Notice(`⚠️ 飞书云端未找到该文档（Token: ${req.node_token.slice(0, 8)}...）`);
        return;
      }
      new Notice(`同步失败：${errMsg}`);
    }
  };

  if (input.source === 'protocol' && !input.dir) {
    new FolderPickModal(plugin.app, plugin.settings.defaultDir, run).open();
    return;
  }

  await run(req.dir);
}

function normalizeInput(plugin: FeishuSyncPlugin, input: TriggerInput): TriggerInput {
  if (input.url) {
    const fromUrl = resolveNodeTokenFromUrl(input.url);
    return {
      ...input,
      node_token: input.node_token || fromUrl.node_token || input.obj_token || fromUrl.obj_token,
      obj_token: input.obj_token || fromUrl.obj_token,
    };
  }
  return {
    ...input,
    node_token: input.node_token || input.obj_token,
    space_id: input.space_id || plugin.settings.spaceId,
  };
}

function parseUserInput(value: string): Omit<TriggerInput, 'source'> {
  const trimmed = value.trim();
  if (/^https?:\/\//.test(trimmed)) {
    const parsed = resolveNodeTokenFromUrl(trimmed);
    return {
      node_token: parsed.node_token || parsed.obj_token,
      obj_token: parsed.obj_token,
      url: trimmed,
    };
  }
  const protocolParams = parseObsidianLarkDocParams(trimmed);
  if (protocolParams.token || protocolParams.node_token || protocolParams.obj_token) {
    return {
      node_token: protocolParams.node_token || protocolParams.token || protocolParams.obj_token,
      obj_token: protocolParams.obj_token,
      space_id: protocolParams.space_id,
      title: protocolParams.title,
      url: protocolParams.url,
      dir: protocolParams.dir,
    };
  }
  return { node_token: trimmed };
}

async function handleClipperPlaceholder(plugin: FeishuSyncPlugin, file: TFile): Promise<void> {
  // 1. 保护区目录（如导引、附件、AGENTS 等）绝不当作剪藏占位符
  if (isProtectedDocumentPath(file.path)) return;

  // 2. 占位文件体积必定极小；若已超过 2000 字节，属于已有实质文档，严禁误触发嗅探
  if (file.stat.size > 2000) return;

  let content = '';
  try {
    content = await plugin.app.vault.read(file);
  } catch {
    return;
  }

  // 3. 再次根据文本长度过滤
  if (content.length > 2000) return;

  const url = extractClipperUrl(content);
  if (!url) return;
  const parsed = resolveNodeTokenFromUrl(url);
  const nodeToken = parsed.node_token || parsed.obj_token;
  if (!nodeToken) return;

  await triggerFetch(plugin, {
    node_token: nodeToken,
    obj_token: parsed.obj_token,
    url,
    dir: file.parent?.path || plugin.settings.defaultDir,
    replace_path: file.path,
    source: 'clipper',
  });
}

export function extractClipperUrl(content: string): string | null {
  const trimmed = content.trim();

  // 1. 明确的 YAML 属性标识：feishu_sync_url
  const syncUrlMatch = trimmed.match(/feishu_sync_url:\s*["']?([^\n"']+)/);
  if (syncUrlMatch?.[1]) return syncUrlMatch[1].trim();

  // 2. 明确的 YAML 来源标识：source: https://...
  const sourceMatch = trimmed.match(/^source:\s*["']?(https?:\/\/[^\n"']*(?:feishu\.cn|larksuite\.com)\/(?:wiki|docx|doc)\/[A-Za-z0-9]+)/m);
  if (sourceMatch?.[1]) return sourceMatch[1].trim();

  // 3. 仅当文档极为简短（< 300 字符，通常是剪藏模板刚刚生成的空白骨架）且首行或全文仅有一条飞书链接时，才作为纯链接兜底
  if (trimmed.length < 300) {
    const lines = trimmed.split('\n').map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      const pureUrlMatch = line.match(/^https?:\/\/[^\s)"']*(?:feishu\.cn|larksuite\.com)\/(?:wiki|docx|doc)\/([A-Za-z0-9]+)$/);
      if (pureUrlMatch?.[0]) return pureUrlMatch[0].trim();
    }
  }

  return null;
}

class FeishuInputModal extends Modal {
  private inputEl!: HTMLInputElement;

  constructor(
    app: App,
    private onSubmit: (value: string) => Promise<void>,
    private readonly title = '拉取飞书文档',
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(this.title);
    this.inputEl = this.contentEl.createEl('input', {
      type: 'text',
      placeholder: '粘贴飞书链接、token 或 obsidian://lark-doc 地址',
    });
    this.inputEl.style.width = '100%';
    this.inputEl.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      const value = this.inputEl.value.trim();
      if (!value) return;
      this.close();
      void this.onSubmit(value);
    });
    this.inputEl.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

class FolderPickModal extends Modal {
  constructor(
    app: App,
    private defaultDir: string,
    private onSubmit: (dir: string) => Promise<void>,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText('选择同步目录');
    const select = this.contentEl.createEl('select');
    select.style.width = '100%';

    const folders = getFolders(this.app);
    for (const folder of folders) {
      const option = select.createEl('option', {
        text: folder.path || '/',
        value: folder.path,
      });
      option.selected = folder.path === this.defaultDir;
    }

    const row = this.contentEl.createDiv();
    row.style.marginTop = '12px';
    const confirm = row.createEl('button', { text: '同步' });
    confirm.onclick = () => {
      const dir = select.value || this.defaultDir;
      this.close();
      void this.onSubmit(dir);
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

function getFolders(app: App): TFolder[] {
  const folders = app.vault
    .getAllLoadedFiles()
    .filter((file): file is TFolder => file instanceof TFolder)
    .filter((folder) => !folder.path.startsWith('.obsidian') && !folder.path.startsWith('.feishu-sync'));
  return folders.length > 0 ? folders : [app.vault.getRoot()];
}
