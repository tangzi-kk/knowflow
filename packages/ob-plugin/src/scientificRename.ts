import { MarkdownView, Modal, Notice, TFile, type App } from 'obsidian';
import { assembleFile, inspectFrontmatter } from '@sync/shared';
import type { FeishuSyncPlugin } from './main.js';
import { FILE_PREFIX_RE, SHORT_FILE_PREFIX_RE } from './knowledgeContract.js';
import { isProtectedDocumentPath, isUntitledDraft } from './vaultStructure.js';

class KnowFlowRenameModal extends Modal {
  constructor(
    app: App,
    private readonly initialTitle: string,
    private readonly prefix: string,
    private readonly onSubmit: (val: string) => Promise<void>,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.titleEl.setText('按正文首行重命名（同步文件名与 YAML）');
    if (this.prefix) {
      contentEl.createEl('p', {
        text: `将自动保留编码前缀：${this.prefix}`,
        cls: 'setting-item-description',
      });
    }
    const input = contentEl.createEl('input', { type: 'text', value: this.initialTitle });
    input.style.width = '100%';
    input.style.margin = '10px 0 14px';
    input.focus();
    input.select();

    const submit = async (): Promise<void> => {
      const val = input.value.replace(/[\\/:*?"<>|]/g, '').trim();
      if (!val) {
        new Notice('标题不能为空');
        return;
      }
      this.close();
      await this.onSubmit(val);
    };

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void submit();
      }
    });

    const row = contentEl.createDiv({ cls: 'modal-button-container' });
    row.createEl('button', { text: '取消' }).addEventListener('click', () => this.close());
    row.createEl('button', { text: '确认重命名', cls: 'mod-cta' })
      .addEventListener('click', () => { void submit(); });
  }
}

async function applyScientificRename(
  plugin: FeishuSyncPlugin,
  file: TFile,
  prefix: string,
  newCleanTitle: string,
): Promise<void> {
  const { app } = plugin;
  const dir = file.parent?.path ?? '';
  let targetPath = dir ? `${dir}/${prefix}${newCleanTitle}.md` : `${prefix}${newCleanTitle}.md`;
  let bump = 2;
  while (targetPath !== file.path && (await app.vault.adapter.exists(targetPath))) {
    targetPath = dir
      ? `${dir}/${prefix}${newCleanTitle} (${bump}).md`
      : `${prefix}${newCleanTitle} (${bump}).md`;
    bump += 1;
  }
  if (targetPath !== file.path) {
    if (app.fileManager?.renameFile) {
      await app.fileManager.renameFile(file, targetPath);
    } else {
      await app.vault.rename(file, targetPath);
    }
  }
  const renamedFile = app.vault.getAbstractFileByPath(targetPath) ?? file;
  if (renamedFile instanceof TFile && renamedFile.extension === 'md') {
    try {
      const content = await app.vault.read(renamedFile);
      const inspected = inspectFrontmatter(content);
      if (inspected.status === 'valid' && inspected.frontmatter) {
        const fm = { ...inspected.frontmatter };
        let body = inspected.body;
        fm.title = newCleanTitle;
        fm.输入 = targetPath.replace(/\.md$/i, '');
        if (Object.prototype.hasOwnProperty.call(fm, '来源')) {
          fm.来源 = renamedFile.parent?.path ?? '';
        }
        const h1Match = body.match(/^(\s*#\s+)([^\r\n]+)(\r?\n|$)/);
        if (h1Match) {
          body = `${h1Match[1]}${newCleanTitle}${h1Match[3]}${body.slice(h1Match[0].length)}`;
        } else {
          body = `\n# ${newCleanTitle}\n${body.startsWith('\n') ? body.slice(1) : body}`;
        }
        const newContent = assembleFile(fm, body, {
          hasBom: inspected.hasBom,
          lineEnding: inspected.lineEnding,
        });
        plugin.automaticRecognitionIgnore?.set(targetPath, Date.now() + 5000);
        await app.vault.modify(renamedFile, newContent);
      }
    } catch {
      // ignore YAML sync failures during manual rename
    }
  }
  new Notice(`已完成重命名：${prefix}${newCleanTitle}`);
}

/** 按正文首行重命名并同步标题与 YAML；支持指定目标文件或当前活动笔记。 */
export async function renameFromFirstLine(
  plugin: FeishuSyncPlugin,
  targetFile?: TFile,
): Promise<void> {
  const { app } = plugin;
  const activeView = app.workspace.getActiveViewOfType(MarkdownView);
  const file = targetFile ?? activeView?.file ?? app.workspace.getActiveFile();
  if (!(file instanceof TFile) || file.extension !== 'md') {
    new Notice('请先选择或打开一篇 Markdown 笔记');
    return;
  }
  if (isProtectedDocumentPath(file.path)) {
    new Notice('受保护目录不允许此重命名');
    return;
  }
  if (isUntitledDraft(file.basename)) {
    let raw = activeView?.file?.path === file.path ? activeView.editor?.getValue() : undefined;
    if (typeof raw !== 'string') raw = await app.vault.read(file);
    let body = raw;
    if (body.startsWith('---')) {
      const end = body.indexOf('\n---', 3);
      if (end !== -1) body = body.slice(end + 4);
    }
    const firstLine = body.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) || '';
    const cleanTitle = firstLine.replace(/^#+\s*/, '').replace(/[\\/:*?"<>|]/g, '').trim();
    if (
      cleanTitle.length >= 1
      && cleanTitle.length <= 12
      && !/^>\s*\[!|^---+$|^https?:\/\//i.test(firstLine)
      && !isUntitledDraft(cleanTitle)
    ) {
      await applyScientificRename(plugin, file, '', cleanTitle);
      return;
    }
    new KnowFlowRenameModal(app, '', '', (val) => applyScientificRename(plugin, file, '', val)).open();
    return;
  }
  const prefixMatch = file.basename.match(SHORT_FILE_PREFIX_RE) || file.basename.match(FILE_PREFIX_RE);
  const prefix = prefixMatch ? prefixMatch[0] : '';
  const curClean = file.basename.slice(prefix.length).trim() || file.basename;
  new KnowFlowRenameModal(app, curClean, prefix, (val) => applyScientificRename(plugin, file, prefix, val)).open();
}
