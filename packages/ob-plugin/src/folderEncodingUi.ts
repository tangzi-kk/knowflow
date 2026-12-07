import { Modal, Notice, TFolder, type App } from 'obsidian';
import { TAG_NAMES } from '@sync/shared';
import type { FeishuSyncPlugin } from './main.js';
import type { KnowledgeChangePlan } from './encodingWorkflow.js';
import {
  commitFolderEncodingGroup,
  folderParentPath,
  isFolderEncodingContainer,
  isFolderEncodingExcluded,
  normalizeFolderPath,
  previewFolderEncodingGroup,
  type FolderEncodingBatchPreview,
} from './folderEncoding.js';
import { ALLOWED_TAGS } from './knowledgeContract.js';

/** 打开目标文件夹所在容器的编码面板；应用前预览整个容器的排序结果。 */
export async function openFolderEncodingPanel(
  plugin: FeishuSyncPlugin,
  path: string,
): Promise<void> {
  try {
    const normalizedPath = normalizeFolderPath(path);
    const isContainer = isFolderEncodingContainer(normalizedPath);
    const parentPath = isContainer ? normalizedPath : folderParentPath(normalizedPath);
    const targetPath = isContainer ? undefined : normalizedPath;
    const preview = await previewFolderEncodingGroup(plugin.app, parentPath, {
      whitelist: plugin.settings.folderAutoEncodingWhitelist,
    });
    new FolderEncodingModal(plugin.app, plugin, targetPath, parentPath, preview).open();
  } catch (error) {
    new Notice(`❌ 无法打开文件夹编码面板：${messageOf(error)}`);
  }
}

class FolderEncodingModal extends Modal {
  private selectedTag: string;
  private preview?: FolderEncodingBatchPreview;
  private previewArea?: HTMLElement;
  private applyButton?: HTMLButtonElement;
  private working = false;

  constructor(
    app: App,
    private readonly plugin: FeishuSyncPlugin,
    private readonly targetPath: string | undefined,
    private readonly parentPath: string,
    initialPreview: FolderEncodingBatchPreview,
  ) {
    super(app);
    this.preview = initialPreview;
    this.selectedTag = targetPath
      ? initialPreview.items.find((item) => item.folderPath === targetPath)?.tag || 'S'
      : '';
  }

  onOpen(): void {
    this.titleEl.setText('整理容器编码');
    this.contentEl.empty();
    this.contentEl.createEl('p', {
      text: `文件夹是一个容器：只整理当前容器内的直接子文件夹。输入/知识池从三级、输出从二级开始编码；导引、附件和固定入口不会进入这里。`,
      cls: 'setting-item-description',
    });

    if (this.targetPath) {
      const field = this.contentEl.createDiv({ cls: 'fstb-advanced-row' });
      field.createEl('label', { text: '当前文件夹标签' });
      const select = field.createEl('select', { attr: { 'aria-label': '文件夹标签' } });
      for (const tag of ALLOWED_TAGS) {
        select.createEl('option', {
          value: tag,
          text: `${tag} · ${tagName(tag)}`,
        });
      }
      select.value = this.selectedTag;
      select.addEventListener('change', () => {
        this.selectedTag = select.value;
        void this.refreshPreview();
      });
    }

    this.previewArea = this.contentEl.createDiv({ cls: 'fstb-tag-preview' });
    const actions = this.contentEl.createDiv({ cls: 'modal-button-container' });
    actions.createEl('button', { text: '取消' }).onclick = () => this.close();
    this.applyButton = actions.createEl('button', {
      text: '应用文件夹编码',
      cls: 'mod-cta',
    });
    this.applyButton.onclick = () => {
      void this.commit();
    };
    this.renderPreview(this.preview);
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private async refreshPreview(): Promise<void> {
    this.applyButton && (this.applyButton.disabled = true);
    if (this.previewArea) {
      this.previewArea.empty();
      this.previewArea.createEl('p', {
        text: `正在预览：${this.selectedTag} · ${tagName(this.selectedTag)}`,
        cls: 'setting-item-description',
      });
    }
    try {
      this.preview = await previewFolderEncodingGroup(this.plugin.app, this.parentPath, {
        ...(this.targetPath ? { tagOverride: this.selectedTag, targetPath: this.targetPath } : {}),
        whitelist: this.plugin.settings.folderAutoEncodingWhitelist,
      });
      this.renderPreview(this.preview);
    } catch (error) {
      if (this.previewArea) {
        this.previewArea.empty();
        this.previewArea.createEl('p', {
          text: `预览失败：${messageOf(error)}`,
          cls: 'fstb-plan-blockers',
        });
      }
    }
  }

  private renderPreview(preview: FolderEncodingBatchPreview | undefined): void {
    if (!this.previewArea || !preview) return;
    this.previewArea.empty();
    if (preview.blockedReason) {
      this.previewArea.createEl('p', {
        text: `⛔ ${preview.blockedReason}`,
        cls: 'fstb-plan-blockers',
      });
      if (this.applyButton) this.applyButton.disabled = true;
      return;
    }
    this.previewArea.createEl('p', {
      text: `容器：${preview.parentPath || '/'} · ${preview.items.length} 个直接子文件夹`,
      cls: 'setting-item-description',
    });
    const list = this.previewArea.createEl('ul', { cls: 'fstb-tag-preview-list' });
    for (const item of preview.items) {
      const row = list.createEl('li');
      row.createEl('span', { text: item.changed ? `${item.originalName} → ${item.newName}` : `${item.newName}（不变）` });
    }
    this.previewArea.createEl('p', {
      text: preview.changed ? '应用后会按名称排序更新容器内目录名称和本地索引。' : '当前容器已按名称连续编号，无需改名。',
      cls: 'setting-item-description',
    });
    if (this.applyButton) this.applyButton.disabled = !preview.changed;
  }

  private async commit(): Promise<void> {
    if (this.working || !this.preview || this.preview.blockedReason || !this.preview.changed) return;
    this.working = true;
    if (this.applyButton) this.applyButton.disabled = true;
    try {
      const result = await commitFolderEncodingGroup(this.plugin.app, this.preview);
      const delivery = await this.plugin.syncFolderEncodingToFeishu(result.preview.items);
      if (delivery.failed > 0) {
        new Notice(`⚠️ 本地容器已整理 ${result.preview.items.length} 个文件夹，但飞书目录回写失败 ${delivery.failed} 项`);
      } else {
        new Notice(`✅ 容器编码已整理：${result.preview.items.length} 个文件夹`);
      }
      this.close();
    } catch (error) {
      new Notice(`❌ 文件夹编码失败：${messageOf(error)}`);
      if (this.applyButton && this.contentEl.isConnected) this.applyButton.disabled = false;
    } finally {
      this.working = false;
    }
  }
}

function tagName(tag: string): string {
  return TAG_NAMES[tag as keyof typeof TAG_NAMES] ?? tag;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 以目标文件夹自身为容器（向内重编码）：
 * 预览并重排容器内子文件夹编码，以及可选的容器内 Markdown 文档编码与 YAML。
 */
export async function openContainerReencodePanel(
  plugin: FeishuSyncPlugin,
  rawPaths: string[],
): Promise<void> {
  const containerPaths = [...new Set(rawPaths.map(normalizeFolderPath).filter(Boolean))];
  if (containerPaths.length === 0) return;

  try {
    const folderPreviews = await collectContainerBatchPreviews(
      plugin.app,
      containerPaths,
      plugin.settings.folderAutoEncodingWhitelist,
    );
    const docPlan = await plugin.knowledgeWorkflow.previewTargets(containerPaths, {
      kind: 'directory',
      depth: 'recursive',
      mode: 'auto',
    });
    new ContainerReencodeModal(plugin.app, plugin, containerPaths, folderPreviews, docPlan).open();
  } catch (error) {
    new Notice(`❌ 无法预览容器重编码：${messageOf(error)}`);
  }
}

async function collectContainerBatchPreviews(
  app: App,
  rootPaths: string[],
  whitelist: string[],
): Promise<FolderEncodingBatchPreview[]> {
  const seen = new Set<string>();
  const queue: string[] = [...rootPaths];
  const previews: FolderEncodingBatchPreview[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (seen.has(current)) continue;
    seen.add(current);

    const folder = app.vault.getAbstractFileByPath(current);
    if (!(folder instanceof TFolder)) continue;

    const childFolders = folder.children.filter(
      (c): c is TFolder =>
        c instanceof TFolder
        && !c.name.startsWith('.')
        && !/^_?assets$/i.test(c.name)
        && !isFolderEncodingExcluded(c.path, whitelist),
    );
    if (childFolders.length > 0) {
      const preview = await previewFolderEncodingGroup(app, current, { whitelist });
      previews.push(preview);
      for (const child of childFolders) {
        queue.push(child.path);
      }
    }
  }
  return previews;
}

class ContainerReencodeModal extends Modal {
  private includeDocs: boolean;
  private applyButton?: HTMLButtonElement;
  private previewArea?: HTMLElement;
  private working = false;

  constructor(
    app: App,
    private readonly plugin: FeishuSyncPlugin,
    private readonly containerPaths: string[],
    private readonly folderPreviews: FolderEncodingBatchPreview[],
    private readonly docPlan: KnowledgeChangePlan,
  ) {
    super(app);
    this.includeDocs = this.plugin.settings.containerReencodeIncludeDocs ?? true;
  }

  onOpen(): void {
    const isMulti = this.containerPaths.length > 1;
    this.titleEl.setText(isMulti ? '重新编码所选文件夹组' : '重新编码此容器（目录 + 文档）');
    this.contentEl.empty();

    this.contentEl.createEl('p', {
      text: isMulti
        ? `已选择 ${this.containerPaths.length} 个文件夹作为容器，将按名称自然排序重新分配连续短编码。`
        : `以「${this.containerPaths[0]}」为容器，向内重排子目录与文档编码。`,
      cls: 'setting-item-description',
    });

    const toggleRow = this.contentEl.createDiv({ cls: 'fstb-advanced-row' });
    const checkbox = toggleRow.createEl('input', { type: 'checkbox' });
    checkbox.checked = this.includeDocs;
    checkbox.id = 'kf-reencode-include-docs';
    const label = toggleRow.createEl('label', {
      text: '同步重排容器内 Markdown 文档编码与 YAML',
    });
    label.setAttribute('for', 'kf-reencode-include-docs');
    checkbox.addEventListener('change', () => {
      this.includeDocs = checkbox.checked;
      this.renderPreview();
    });

    this.previewArea = this.contentEl.createDiv({ cls: 'fstb-tag-preview' });
    const actions = this.contentEl.createDiv({ cls: 'modal-button-container' });
    actions.createEl('button', { text: '取消' }).addEventListener('click', () => this.close());
    this.applyButton = actions.createEl('button', {
      text: '应用容器重编码',
      cls: 'mod-cta',
    });
    this.applyButton.addEventListener('click', () => {
      void this.commit();
    });
    this.renderPreview();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private renderPreview(): void {
    if (!this.previewArea) return;
    this.previewArea.empty();

    const changedFolders = this.folderPreviews.flatMap((p) => p.items.filter((i) => i.changed));
    const totalFolders = this.folderPreviews.reduce((sum, p) => sum + p.items.length, 0);
    const blockedFolder = this.folderPreviews.find((p) => p.blockedReason);
    const changedDocs = this.includeDocs ? this.docPlan.items : [];

    if (blockedFolder?.blockedReason) {
      this.previewArea.createEl('p', {
        text: `⛔ 目录预览受阻：${blockedFolder.blockedReason}`,
        cls: 'fstb-plan-blockers',
      });
    }

    this.previewArea.createEl('p', {
      text: `子文件夹：共 ${totalFolders} 个（需重排 ${changedFolders.length} 个）`
        + (this.includeDocs ? ` · 文档：需重排 ${changedDocs.length} 篇` : ''),
      cls: 'setting-item-description',
    });

    if (changedFolders.length > 0) {
      this.previewArea.createEl('strong', { text: '目录变更预览' });
      const list = this.previewArea.createEl('ul', { cls: 'fstb-tag-preview-list' });
      for (const item of changedFolders.slice(0, 20)) {
        list.createEl('li', { text: `${item.originalName} → ${item.newName}` });
      }
      if (changedFolders.length > 20) {
        list.createEl('li', { text: `…其余 ${changedFolders.length - 20} 个目录` });
      }
    }

    if (this.includeDocs && changedDocs.length > 0) {
      this.previewArea.createEl('strong', { text: '文档变更预览' });
      const docList = this.previewArea.createEl('ul', { cls: 'fstb-tag-preview-list' });
      for (const item of changedDocs.slice(0, 15)) {
        const fromName = item.originalPath.split('/').pop() ?? item.originalPath;
        const toName = item.newPath.split('/').pop() ?? item.newPath;
        docList.createEl('li', { text: `${fromName} → ${toName}` });
      }
      if (changedDocs.length > 15) {
        docList.createEl('li', { text: `…其余 ${changedDocs.length - 15} 篇文档` });
      }
    }

    const hasWork = changedFolders.length > 0 || changedDocs.length > 0;
    if (!hasWork && !blockedFolder) {
      this.previewArea.createEl('p', {
        text: '当前容器内目录与文档编码已连续对齐，无需修改。',
        cls: 'setting-item-description',
      });
    }
    if (this.applyButton) {
      this.applyButton.disabled = !hasWork;
    }
  }

  private async commit(): Promise<void> {
    if (this.working) return;
    this.working = true;
    if (this.applyButton) this.applyButton.disabled = true;

    try {
      let folderChangedCount = 0;
      let folderFailedDelivery = 0;
      const whitelist = this.plugin.settings.folderAutoEncodingWhitelist;
      const activeRoots = [...this.containerPaths];
      const visited = new Set<string>();
      const queue = [...activeRoots];

      // 自顶向下逐层重排目录，确保父目录改名后子目录沿用最新路径
      while (queue.length > 0) {
        const current = queue.shift()!;
        if (visited.has(current)) continue;
        visited.add(current);

        const folder = this.plugin.app.vault.getAbstractFileByPath(current);
        if (!(folder instanceof TFolder)) continue;

        const childFolders = folder.children.filter(
          (c): c is TFolder =>
            c instanceof TFolder
            && !c.name.startsWith('.')
            && !/^_?assets$/i.test(c.name)
            && !isFolderEncodingExcluded(c.path, whitelist),
        );
        if (childFolders.length === 0) continue;

        const freshPreview = await previewFolderEncodingGroup(this.plugin.app, current, { whitelist });
        if (!freshPreview.blockedReason && freshPreview.changed) {
          const result = await commitFolderEncodingGroup(this.plugin.app, freshPreview);
          folderChangedCount += result.preview.items.filter((i) => i.changed).length;
          const delivery = await this.plugin.syncFolderEncodingToFeishu(result.preview.items);
          folderFailedDelivery += delivery.failed;
          for (const item of result.preview.items) {
            queue.push(item.newPath);
          }
        } else {
          for (const child of childFolders) {
            queue.push(child.path);
          }
        }
      }

      let docChangedCount = 0;
      if (this.includeDocs) {
        const freshPlan = await this.plugin.knowledgeWorkflow.previewTargets(activeRoots, {
          kind: 'directory',
          depth: 'recursive',
          mode: 'auto',
        });
        if (freshPlan.items.length > 0) {
          const docResult = await this.plugin.commitAutomaticKnowledgePlan(freshPlan);
          docChangedCount = docResult.changedPaths.length;
        }
      }

      const suffix = folderFailedDelivery > 0 ? `（飞书目录同步失败 ${folderFailedDelivery} 项）` : '';
      new Notice(`✅ 容器重编码完成：目录 ${folderChangedCount} 个，文档 ${docChangedCount} 篇${suffix}`);
      this.close();
    } catch (error) {
      new Notice(`❌ 容器重编码失败：${messageOf(error)}`);
      if (this.applyButton && this.contentEl.isConnected) this.applyButton.disabled = false;
    } finally {
      this.working = false;
    }
  }
}
