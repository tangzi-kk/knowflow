/**
 * KnowFlow 4.6 Ribbon 入口。
 *
 * 结构化组织日常采集、知识库编码与系统运维菜单，不常驻冗余 View。
 */
import { Menu, Modal, Notice, TFile, type App } from 'obsidian';
import type { FeishuSyncPlugin } from './main.js';
import {
  openAutoRecognitionPreview,
  openTagAssignmentPanel,
  PreviewModal,
} from './encodingUi.js';
import { exportActivityLog, rebuildEncodingIndex } from './encodingIndex.js';
import { refreshMapping } from './mapping.js';
import { openFetchToDirectory } from './fetchEntrypoints.js';
import { pushbackSingleFile } from './commands.js';
import { captureSaveLogs } from './saveLogger.js';

const registeredPlugins = new WeakSet<FeishuSyncPlugin>();

/** 每个插件实例只注册一个 KnowFlow Ribbon。 */
export function registerKnowFlowRibbon(plugin: FeishuSyncPlugin): void {
  if (registeredPlugins.has(plugin)) return;

  plugin.addRibbonIcon('layers', '整理与同步', (event) => {
    const menu = new Menu();
    const activeFile = plugin.app.workspace.getActiveFile();
    const isMd = activeFile instanceof TFile && activeFile.extension === 'md';

    // ─── 1. 日常采集与同步 ───
    menu.addItem((item) => item
      .setTitle('拉取飞书文档…')
      .setIcon('download')
      .onClick(() => {
        openFetchToDirectory(plugin, plugin.settings.defaultDir);
      }));

    if (isMd && activeFile) {
      menu.addItem((item) => item
        .setTitle('回写当前文件到飞书')
        .setIcon('upload')
        .onClick(() => {
          void pushbackSingleFile(plugin, activeFile);
        }));
    }

    const pending = plugin.getPendingKnowledgePlans();
    menu.addItem((item) => item
      .setTitle(`待确认同步任务${pending.length ? `（${pending.length}）` : ''}`)
      .setIcon('inbox')
      .setDisabled(pending.length === 0)
      .onClick(() => {
        const plan = plugin.getPendingKnowledgePlans()[0];
        if (!plan) return;
        new PreviewModal(
          plugin.app,
          plugin.knowledgeWorkflow,
          plan,
          plan.targetPaths,
          plan.scope,
          (operationId) => plugin.consumeKnowledgePlan(operationId),
        ).open();
      }));

    menu.addSeparator();

    // ─── 2. 知识库编码与整理 ───
    menu.addItem((item) => item
      .setTitle('修改当前文档标签并整理…')
      .setIcon('tag')
      .setDisabled(!isMd)
      .onClick(() => {
        if (!activeFile) return;
        void openTagAssignmentPanel(plugin, [activeFile.path], 'file');
      }));

    menu.addItem((item) => item
      .setTitle('自动识别并整理全库文档')
      .setIcon('scan-search')
      .onClick(() => {
        void openAutoRecognitionPreview(plugin);
      }));

    menu.addSeparator();

    // ─── 3. 系统运维与审计 ───
    menu.addItem((item) => item
      .setTitle('同步状态与最近记录')
      .setIcon('activity')
      .onClick(() => new SyncStatusModal(plugin.app, plugin).open()));

    menu.addItem((item) => item
      .setTitle('刷新目录映射')
      .setIcon('refresh-cw')
      .onClick(async () => {
        try {
          const count = await refreshMapping(plugin.app, plugin.settings.spaceId);
          new Notice(`✅ 目录映射已刷新：${count} 项`);
        } catch (error) {
          new Notice(`❌ 刷新目录映射失败：${messageOf(error)}`);
        }
      }));

    menu.addItem((item) => item
      .setTitle('重建编码索引')
      .setIcon('database')
      .onClick(async () => {
        try {
          const result = await rebuildEncodingIndex(plugin.app);
          new Notice(`✅ 编码索引已重建：${result.count} 项 → ${result.path}`);
        } catch (error) {
          new Notice(`❌ 重建编码索引失败：${messageOf(error)}`);
        }
      }));

    menu.addItem((item) => item
      .setTitle('导出同步日志')
      .setIcon('file-output')
      .onClick(async () => {
        try {
          const result = await exportActivityLog(
            plugin.app,
            plugin.state.recentSyncs,
            plugin.app.vault.getName(),
          );
          new Notice(`✅ 已导出 ${result.count} 条记录 → ${result.path}`);
        } catch (error) {
          new Notice(`❌ 导出同步日志失败：${messageOf(error)}`);
        }
      }));

    menu.showAtMouseEvent(event);
  });
  registeredPlugins.add(plugin);
}

class SyncStatusModal extends Modal {
  constructor(app: App, private readonly plugin: FeishuSyncPlugin) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText('KnowFlow 状态与审计中心');
    const { contentEl } = this;
    contentEl.empty();

    const server = this.plugin.state.serverRunning ? '已连接 (端口: ' + this.plugin.settings.port + ')' : '未连接';
    const cli = this.plugin.state.larkCliResolved
      ? `${this.plugin.state.larkCliVersion} · ${this.plugin.state.larkCliResolved}`
      : '未就绪（本地短编码与事务仍可使用）';

    const card = contentEl.createDiv({ cls: 'fstb-status-card' });
    card.createEl('div', { text: `本地服务: ${server}` });
    card.createEl('div', { text: `命令行工具: ${cli}` });
    card.createEl('div', { text: `知识库 Space ID: ${this.plugin.settings.spaceId || '未配置'}` });

    contentEl.createEl('h4', { text: '最近同步记录' });
    const recent = this.plugin.state.recentSyncs.slice(0, 10);
    if (recent.length === 0) {
      contentEl.createEl('p', {
        text: '暂无同步记录。',
        cls: 'setting-item-description',
      });
    } else {
      const list = contentEl.createEl('ul', { cls: 'fstb-recent-sync-list' });
      for (const entry of recent) {
        const status = entry.status === 'failed' ? '❌' : entry.status === 'skipped' ? '⏭' : '✅';
        list.createEl('li', {
          text: `${status} ${entry.title ?? entry.kind} · ${entry.path ?? entry.action ?? entry.time}`,
        });
      }
    }

    contentEl.createEl('h4', { text: '系统操作与保存日志速览 (最近 15 行)' });
    const logBox = contentEl.createEl('pre', {
      cls: 'fstb-log-preview-box',
    });
    logBox.style.maxHeight = '150px';
    logBox.style.overflow = 'auto';
    logBox.style.backgroundColor = 'var(--background-secondary)';
    logBox.style.padding = '8px';
    logBox.style.fontSize = '11px';
    logBox.setText('正在抓取 save.log...');

    void captureSaveLogs(this.app.vault.adapter, 15).then((logs) => {
      logBox.setText(logs);
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
