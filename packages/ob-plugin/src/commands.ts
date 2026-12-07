/**
 * 命令栏命令。依据方案 §10 + `00_同步方案设计_v2.md`。
 *
 * - 回写当前文件到飞书
 * - 批量回写当前目录
 * - 刷新目录映射
 * - 批量清理已删除
 * - 显示/复制启动令牌
 * - 重新加载插件（重启 HTTP server）
 * - 飞书裸 <callout> → OB 原生 callout（当前笔记 / 全库）
 */
import { Notice, Modal, TFile, TFolder, type App } from 'obsidian';
import { convertRawCalloutsInNote } from '@sync/shared';
import type { FeishuSyncPlugin } from './main.js';
import { refreshMapping } from './mapping.js';
import { createPushbackHandler } from './handlers/pushbackHandler.js';
import {
  openAutoRecognitionPreview,
  openTagAssignmentPanel,
  registerEncodingContextMenu,
} from './encodingUi.js';
import { exportActivityLog } from './encodingIndex.js';
import { captureAuditLogs, captureSaveLogs } from './saveLogger.js';
import { renameFromFirstLine } from './scientificRename.js';
import { scanAndQuarantineFolder } from './refinePool.js';
import { registerWritingStudio } from './writingStudio.js';

export async function pushbackSingleFile(plugin: FeishuSyncPlugin, file: TFile): Promise<void> {
  const handler = createPushbackHandler({
    app: plugin.app,
    settings: plugin.settings,
    notice: (m) => new Notice(m),
  });

  try {
    const key = await plugin.documentCoordinationKey(undefined, file.path);
    const result = await plugin.syncCoordinator.run(key, undefined, () => handler({
      method: 'POST',
      url: '/pushback',
      path: '/pushback',
      query: new URLSearchParams(),
      body: { path: file.path },
      token: '',
    }));
    if (result.action === 'pushed') {
      new Notice(`✅ 已回写：${result.title}`);
    } else {
      new Notice('⏭ 无变化，已跳过');
    }
  } catch (err) {
    new Notice(`❌ 回写失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

export function registerCommands(plugin: FeishuSyncPlugin): void {
  const { app, settings } = plugin;
  registerEncodingContextMenu(plugin);
  registerWritingStudio(plugin);

  // 回写当前文件到飞书
  plugin.addCommand({
    id: 'pushback-current',
    name: '回写当前文件到飞书',
    editorCallback: async () => {
      const file = app.workspace.getActiveFile();
      if (!(file instanceof TFile) || !file.path.endsWith('.md')) {
        new Notice('⚠️ 请在 markdown 文件中使用此命令');
        return;
      }
      await pushbackSingleFile(plugin, file);
    },
  });

  // 批量回写当前目录
  plugin.addCommand({
    id: 'pushback-dir',
    name: '批量回写当前目录到飞书',
    callback: async () => {
      const file = app.workspace.getActiveFile();
      if (!file) {
        new Notice('⚠️ 请先打开一个文件以确定目录');
        return;
      }
      const dir = file.parent?.path;
      if (!dir) return;

      const files = app.vault.getMarkdownFiles().filter(f => f.path.startsWith(dir + '/'));
      let pushed = 0;
      let skipped = 0;
      let failed = 0;

      const handler = createPushbackHandler({
        app,
        settings,
        notice: () => {},
      });

      for (const f of files) {
        try {
          const key = await plugin.documentCoordinationKey(undefined, f.path);
          const result = await plugin.syncCoordinator.run(key, undefined, () => handler({
            method: 'POST',
            url: '/pushback',
            path: '/pushback',
            query: new URLSearchParams(),
            body: { path: f.path },
            token: '',
          }));
          if (result.action === 'pushed') pushed++;
          else skipped++;
        } catch {
          failed++;
        }
      }

      new Notice(`⬆ 批量回写完成：推送 ${pushed}，跳过 ${skipped}，失败 ${failed}`);
    },
  });

  // 保留旧 command id 供快捷键迁移；目录标签变更统一进入事务面板。
  plugin.addCommand({
    id: 'assign-encoding-dir',
    name: '修改当前目录标签并整理…',
    callback: async () => {
      const file = app.workspace.getActiveFile();
      if (!file) {
        new Notice('⚠️ 请先打开一个文件以确定目录');
        return;
      }
      const dir = file.parent?.path;
      if (!dir) return;

      try {
        await openTagAssignmentPanel(plugin, [dir], 'directory');
      } catch (error) {
        new Notice(`❌ 标签修改面板失败：${error instanceof Error ? error.message : String(error)}`);
      }
    },
  });

  plugin.addCommand({
    id: 'scan-and-organize-vault',
    name: '自动识别并整理全库文档',
    callback: () => {
      void openAutoRecognitionPreview(plugin);
    },
  });

  // 刷新目录映射
  plugin.addCommand({
    id: 'refresh-mapping',
    name: '刷新目录映射（OB→飞书）',
    callback: async () => {
      await refreshMapping(app, settings.spaceId);
    },
  });

  // 显示启动令牌
  plugin.addCommand({
    id: 'show-token',
    name: '显示启动令牌（连接浏览器扩展用）',
    callback: () => {
      const modal = new TokenModal(app, settings.syncToken);
      modal.open();
    },
  });

  // 显示最近同步记录
  plugin.addCommand({
    id: 'show-recent',
    name: '显示最近同步记录',
    callback: () => {
      const recent = plugin.state.recentSyncs;
      if (recent.length === 0) {
        new Notice('（暂无同步记录）');
        return;
      }
      const lines = recent.slice(0, 10).map(
        r => `${r.status === 'failed' ? '❌' : r.status === 'skipped' ? '⏭' : '✅'} ${r.title || r.kind} → ${r.path || r.action || ''}`,
      );
      const modal = new Modal(app);
      modal.titleEl.setText('最近同步记录');
      const pre = modal.contentEl.createEl('pre');
      pre.setText(lines.join('\n'));
      modal.open();
    },
  });

  plugin.addCommand({
    id: 'convert-feishu-callouts-current',
    name: 'KnowFlow：将当前笔记的飞书 <callout> / <grid> 转为原生 Callout 与分栏',
    callback: async () => {
      const file = app.workspace.getActiveFile();
      if (!(file instanceof TFile) || file.extension !== 'md') {
        new Notice('⚠️ 请在 markdown 文件中使用此命令');
        return;
      }
      let converted = 0;
      await app.vault.process(file, (content) => {
        const result = convertRawCalloutsInNote(content);
        converted = result.converted;
        return result.content;
      });
      new Notice(converted > 0 ? `✅ 已转换 ${converted} 个 callout / 分栏` : '⏭ 当前笔记没有可转换的飞书 <callout> 或 <grid>');
    },
  });

  plugin.addCommand({
    id: 'convert-feishu-callouts-vault',
    name: 'KnowFlow：全库转换飞书 <callout> 与 <grid> 分栏（先预览数量，确认后执行）',
    callback: async () => {
      const files = app.vault.getMarkdownFiles()
        .filter(f => !f.path.startsWith('.obsidian/'));
      const targets: TFile[] = [];
      let blocks = 0;
      for (const f of files) {
        const content = await app.vault.cachedRead(f);
        if (!content.includes('<callout') && !content.includes('<grid')) continue;
        const result = convertRawCalloutsInNote(content);
        if (result.converted === 0) continue;
        targets.push(f);
        blocks += result.converted;
      }
      if (targets.length === 0) {
        new Notice('⏭ 全库没有可转换的飞书 <callout> 或 <grid>');
        return;
      }
      new ConfirmModal(
        app,
        '全库转换飞书 <callout> 与 <grid> 分栏',
        `将改动 ${targets.length} 个文件、${blocks} 个 callout / 分栏块（仅改正文，不动 YAML）。确认执行？`,
        async () => {
          let changedFiles = 0;
          let changedBlocks = 0;
          let failed = 0;
          for (const f of targets) {
            try {
              await app.vault.process(f, (content) => {
                const result = convertRawCalloutsInNote(content);
                if (result.converted > 0) {
                  changedFiles++;
                  changedBlocks += result.converted;
                }
                return result.content;
              });
            } catch {
              failed++;
            }
          }
          new Notice(`✅ 全库转换完成：${changedFiles} 个文件、${changedBlocks} 个 callout/分栏${failed ? `，失败 ${failed}` : ''}`);
        },
      ).open();
    },
  });

  plugin.addCommand({
    id: 'export-sync-log',
    name: '导出同步日志',
    callback: async () => {
      try {
        const result = await exportActivityLog(
          app,
          plugin.state.recentSyncs,
          app.vault.getName(),
        );
        new Notice(`✅ 已导出同步日志：${result.path}（${result.count} 条）`);
      } catch (error) {
        new Notice(`❌ 导出同步日志失败：${error instanceof Error ? error.message : String(error)}`);
      }
    },
  });

  plugin.addCommand({
    id: 'capture-save-audit-log',
    name: '抓取并导出保存与操作日志',
    callback: async () => {
      try {
        const saveLogs = await captureSaveLogs(app.vault.adapter, 300);
        const auditLogs = await captureAuditLogs(app.vault.adapter, 300);
        const now = new Date();
        const stamp = now.toISOString().replace(/[-:TZ.]/g, '');
        const exportPath = `.feishu-sync/保存审计日志-${stamp}.md`;
        const content = [
          '# KnowFlow 保存与操作日志导出',
          '',
          `> 导出时间：${now.toLocaleString('zh-CN')} · 对应 Vault: ${app.vault.getName()}`,
          '',
          '## 一、文件保存与生命周期日志 (.feishu-sync/save.log)',
          '```log',
          saveLogs,
          '```',
          '',
          '## 二、事务与生命周期防御审计日志 (.feishu-sync/audit.log)',
          '```log',
          auditLogs,
          '```',
        ].join('\n');
        await app.vault.adapter.write(exportPath, content);
        new Notice(`✅ 已抓取并保存日志到：${exportPath}`);
      } catch (error) {
        new Notice(`❌ 抓取保存日志失败：${error instanceof Error ? error.message : String(error)}`);
      }
    },
  });

  plugin.addCommand({
    id: 'knowflow-rename-from-first-line',
    name: '按正文首行同步重命名',
    callback: () => {
      void renameFromFirstLine(plugin);
    },
  });

  plugin.addCommand({
    id: 'knowflow-scan-junk-to-refine-pool',
    name: '自动筛选输入区废话/空文档到待精炼池',
    callback: async () => {
      const folder = app.vault.getAbstractFileByPath('0️⃣输入');
      if (folder instanceof TFolder) {
        await scanAndQuarantineFolder(app, folder);
      }
    },
  });
}

/** 令牌展示 Modal。 */
class TokenModal extends Modal {
  constructor(app: App, private token: string) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl('h3', { text: '启动令牌' });
    contentEl.createEl('p', {
      text: '复制此令牌，粘贴到浏览器扩展弹窗的"Token"输入框。',
      cls: 'setting-item-description',
    });
    const codeEl = contentEl.createEl('code');
    codeEl.setText(this.token);
    codeEl.style.display = 'block';
    codeEl.style.padding = '12px';
    codeEl.style.fontFamily = 'monospace';
    codeEl.style.wordBreak = 'break-all';
    codeEl.style.background = 'var(--background-secondary)';

    const btn = contentEl.createEl('button', { text: '复制' });
    btn.onclick = async () => {
      await navigator.clipboard.writeText(this.token);
      new Notice('✅ 已复制');
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** 简单确认 Modal。 */
class ConfirmModal extends Modal {
  constructor(
    app: App,
    private heading: string,
    private message: string,
    private onConfirm: () => Promise<void>,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl('h3', { text: this.heading });
    contentEl.createEl('p', { text: this.message });
    const confirm = contentEl.createEl('button', { text: '确认执行', cls: 'mod-cta' });
    confirm.onclick = () => {
      this.close();
      void this.onConfirm();
    };
    const cancel = contentEl.createEl('button', { text: '取消' });
    cancel.style.marginLeft = '8px';
    cancel.onclick = () => this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
