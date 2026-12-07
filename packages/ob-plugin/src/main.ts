/**
 * OB 插件入口。依据方案 §4.1（模块 B）。
 *
 * 职责：
 * 1. 加载设置（首次自动生成启动令牌）
 * 2. 探测 lark-cli
 * 3. 启动本地 HTTP server，注册路由
 * 4. 注册命令、设置页、图片渲染、删除监听和自动编码监听
 * 5. 卸载时停止 server
 */
import { Plugin, Notice, TFile, TFolder, type TAbstractFile } from 'obsidian';
import { PROTOCOL_VERSION } from '@sync/shared';
import {
  type FeishuSyncSettings,
  type PluginState,
  type RecentSync,
} from './settings.js';
import { generateSyncToken, migrateSettings } from './settingsMigration.js';
import { FeishuSyncSettingTab } from './settingsTab.js';
import { startServer, type ServerDeps, type RouteHandler } from './server.js';
import { disableCli, enableCli, renameWikiNode, resolveCli } from './lark/cli.js';
import { createStatusHandler } from './handlers/statusHandler.js';
import { createTreeHandler } from './handlers/treeHandler.js';
import { createFetchHandler } from './handlers/fetchHandler.js';
import { createClipHandler } from './handlers/clipHandler.js';
import { createExistsHandler } from './handlers/existsHandler.js';
import { createPushbackHandler } from './handlers/pushbackHandler.js';
import { registerCommands } from './commands.js';
import { registerFetchEntrypoints } from './fetchEntrypoints.js';
import { registerImageRenderer, cleanupImageCache } from './imageRender.js';
import { registerTocMindmap } from './tocMindmap.js';
import { registerMetadataPills } from './metadataPills.js';
import { registerKnowFlowRibbon } from './uiEntry.js';
import {
  isSystemPropertyKey,
  SYSTEM_PROPERTY_BODY_CLASS,
  SYSTEM_PROPERTY_CSS,
  SYSTEM_PROPERTY_HIDDEN_CLASS,
  SYSTEM_PROPERTY_STYLE_ID,
} from './systemProperties.js';
import { SyncCoordinator } from './syncCoordinator.js';
import type { ClipRequest, FetchRequest, PushbackRequest } from '@sync/shared';
import { extractFeishuId } from './bindingIndex.js';
import { normalizeVaultDir, normalizeVaultMarkdownPath } from './vaultPath.js';
import { appendActivity, normalizeActivity, type ActivityKind } from './activity.js';
import {
  createKnowledgeWorkflow,
  type KnowledgeChangePlan,
  type KnowledgeTransactionResult,
  type KnowledgeWorkflow,
} from './encodingWorkflow.js';
import { rebuildEncodingIndex } from './encodingIndex.js';
import {
  commitFolderEncodingGroup,
  folderParentPath,
  isFolderEncodingContainer,
  isFolderEncodingExcluded,
  normalizeFolderPath,
  previewFolderEncodingGroup,
} from './folderEncoding.js';
import {
  DEFAULT_INPUT_DIR,
  fixedVaultArea,
  isProtectedDocumentPath,
  isScatterDropPath,
  isUntitledDraft,
} from './vaultStructure.js';
import {
  datePrefixFromDate,
  deriveShortEncoding,
  expandShortEncoding,
  FILE_PREFIX_RE,
  FULL_ENCODING_RE,
  SHORT_ENCODING_RE,
  SHORT_FILE_PREFIX_RE,
} from './knowledgeContract.js';
import { logAuditEvent, logSaveEvent } from './saveLogger.js';
import { recordTombstone } from './tombstoneRegistry.js';
import { assembleFile, inspectFrontmatter } from '@sync/shared';
import { refreshMapping } from './mapping.js';
import { loadMapping, rebaseMappingPaths } from './metadataMapping.js';

const DEFAULT_CAPTURE_PROPOSALS = true;
const PROTECTED_RECOGNITION_PATH_RE = /^(?:(?:.*\/)?AGENTS(?:\.md)?$|(?:🧭导引|🪧导引)(?:\/|$)|3️⃣附件文件(?:\/|$)|\.[^/]+(?:\/|$))/;

export class FeishuSyncPlugin extends Plugin {
  settings!: FeishuSyncSettings;
  state!: PluginState;
  private stopServer?: () => Promise<void>;
  private systemPropertyObserver?: MutationObserver;
  private activitySaveTail: Promise<void> = Promise.resolve();
  readonly syncCoordinator = new SyncCoordinator();
  knowledgeWorkflow!: KnowledgeWorkflow;
  private pendingKnowledgePlans: KnowledgeChangePlan[] = [];
  private automaticRecognitionTimer?: ReturnType<typeof setTimeout>;
  private automaticRecognitionPaths = new Set<string>();
  private automaticRecognitionTail: Promise<void> = Promise.resolve();
  readonly automaticRecognitionIgnore = new Map<string, number>();
  private crossAreaTransitionPaths = new Set<string>();
  private automaticRecognitionReady = false;
  private automaticFolderEncodingTimer?: ReturnType<typeof setTimeout>;
  private automaticFolderEncodingPaths = new Set<string>();
  private automaticFolderEncodingTail: Promise<void> = Promise.resolve();
  private automaticFolderEncodingIgnore = new Map<string, number>();

  async onload(): Promise<void> {
    enableCli();
    let shouldSaveSettings = await this.loadSettings();

    // 运行时状态
    this.state = {
      larkCliResolved: '',
      larkCliVersion: '',
      serverRunning: false,
      recentSyncs: normalizeActivity(this.settings.recentActivity) as RecentSync[],
    };

    // 首次自动生成启动令牌
    if (!this.settings.syncToken) {
      this.settings.syncToken = generateSyncToken();
      shouldSaveSettings = true;
    }
    if (shouldSaveSettings) {
      await this.saveSettings();
    }
    this.applySystemPropertiesVisibility();
    this.knowledgeWorkflow = createKnowledgeWorkflow(this.app, this.syncCoordinator, {
      rebuildIndex: async () => {
        await rebuildEncodingIndex(this.app);
      },
      appendAudit: async (result) => {
        this.recordKnowledgeTransaction(result);
      },
      emitSyncEvents: async (events) => {
        for (const event of events) {
          document.dispatchEvent(new CustomEvent('knowflow:sync-event', { detail: event }));
        }
        await this.pushbackKnowledgeEvents(events);
      },
    });
    this.registerAutomaticRecognition();

    // 探测 lark-cli
    const larkInfo = resolveCli(this.settings.larkCliPath || undefined);
    if (larkInfo) {
      this.state.larkCliResolved = larkInfo.path;
      this.state.larkCliVersion = larkInfo.version;
      process.env.__LARK_CLI_PATH__ = larkInfo.path;
      console.log(`[KnowFlow] lark-cli: ${larkInfo.version} @ ${larkInfo.path}`);
    } else {
      console.warn('[KnowFlow] lark-cli not found (need >= 1.0.52)');
    }

    // 设置页
    this.addSettingTab(new FeishuSyncSettingTab(this.app, this));

    // UI 入口互相隔离：单一 Ribbon 或菜单注册失败时，不中断本地服务。
    this.registerUi('KnowFlow 按钮', () => registerKnowFlowRibbon(this));
    this.registerUi('命令与文件树菜单', () => registerCommands(this));
    this.registerUi('拉取入口', () => registerFetchEntrypoints(this));
    this.registerUi('图片渲染', () => registerImageRenderer(this));
    this.registerUi('目录与思维导图', () => registerTocMindmap(this));
    this.registerUi('元数据胶囊卡片', () => registerMetadataPills(this));

    // 启动 HTTP server
    await this.startHttpServer();

    // 启动时清理一次过期缓存
    this.app.workspace.onLayoutReady(() => {
      this.automaticRecognitionReady = true;
      cleanupImageCache(this, this.settings.cacheCleanup).catch(() => {});
      // 先刷新目录映射，再整理本地容器；当前目录权威是 Obsidian，
      // 启动时发现的标题差异会回写到对应 Wiki 节点。
      void (async () => {
        if (this.settings.spaceId) {
          try {
            await refreshMapping(this.app, this.settings.spaceId);
          } catch (error) {
            console.warn('[KnowFlow] knowledge-base mapping refresh failed:', error);
          }
          await this.reconcileFeishuDirectoryNames();
        }
        await this.reconcileAutomaticFolderContainers();
      })();
    });

    console.log(`[KnowFlow] ${this.manifest.version} loaded on port ${this.settings.port}`);
  }

  private registerUi(label: string, register: () => void): void {
    try {
      register();
    } catch (error) {
      console.error(`[KnowFlow] 注册${label}失败：`, error);
      new Notice(`⚠️ ${label}注册失败，其余功能不受影响`);
    }
  }

  async onunload(): Promise<void> {
    disableCli();
    if (this.automaticRecognitionTimer) {
      clearTimeout(this.automaticRecognitionTimer);
      this.automaticRecognitionTimer = undefined;
    }
    if (this.automaticFolderEncodingTimer) {
      clearTimeout(this.automaticFolderEncodingTimer);
      this.automaticFolderEncodingTimer = undefined;
    }
    this.automaticRecognitionPaths.clear();
    this.automaticRecognitionIgnore.clear();
    this.automaticRecognitionReady = false;
    this.automaticFolderEncodingPaths.clear();
    this.automaticFolderEncodingIgnore.clear();
    await this.automaticRecognitionTail;
    await this.automaticFolderEncodingTail;
    await this.activitySaveTail;
    this.systemPropertyObserver?.disconnect();
    this.systemPropertyObserver = undefined;
    document.body.classList.remove(SYSTEM_PROPERTY_BODY_CLASS);
    document.documentElement.classList.remove(SYSTEM_PROPERTY_BODY_CLASS);
    document.getElementById(SYSTEM_PROPERTY_STYLE_ID)?.remove();
    document.querySelectorAll(`.${SYSTEM_PROPERTY_HIDDEN_CLASS}`).forEach((element) => {
      element.classList.remove(SYSTEM_PROPERTY_HIDDEN_CLASS);
    });
    if (this.stopServer) {
      await this.stopServer();
      this.stopServer = undefined;
    }
    console.log('[KnowFlow] unloaded');
  }

  async loadSettings(): Promise<boolean> {
    const saved = await this.loadData() as Record<string, unknown> | null;
    const migration = migrateSettings(saved);
    this.settings = migration.settings;
    let changed = migration.changed;

    // 4.1 将旧 autoRename 迁移为“采集后生成待确认建议”。
    // 无论旧值为何，fetch/clip 写通道使用的 autoRename 都关闭；本地文档自动编码由
    // automaticRecognition 单独控制。
    if (this.settings.createProposalsAfterCapture !== DEFAULT_CAPTURE_PROPOSALS) {
      this.settings.createProposalsAfterCapture = DEFAULT_CAPTURE_PROPOSALS;
      changed = true;
    }
    if (this.settings.autoRename !== false) {
      this.settings.autoRename = false;
      changed = true;
    }
    return changed;
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private registerAutomaticRecognition(): void {
    this.registerEvent(this.app.vault.on('create', async (file) => {
      if (file instanceof TFolder) {
        this.queueAutomaticFolderEncoding(file);
        return;
      }
      if (!(file instanceof TFile) || !file.path.toLowerCase().endsWith('.md')) return;

      void logSaveEvent(this.app.vault.adapter, {
        action: 'file-created',
        path: file.path,
        bytes: file.stat?.size,
      });

      // 1. 全局/意外新建拦截归位至 0️⃣输入/💡碎片输入_闪念/
      if (isScatterDropPath(file.path)) {
        const targetParent = DEFAULT_INPUT_DIR;
        if (!(await this.app.vault.adapter.exists(targetParent))) {
          if (this.app.vault.adapter.mkdir) await this.app.vault.adapter.mkdir(targetParent);
        }
        const targetPath = await findAvailableScatterPath(this.app.vault.adapter, targetParent, file.name);
        this.automaticRecognitionIgnore.set(file.path, Date.now() + 5000);
        this.automaticRecognitionIgnore.set(targetPath, Date.now() + 5000);
        try {
          const fileManager = (this.app as any).fileManager;
          if (fileManager?.renameFile) {
            await fileManager.renameFile(file, targetPath);
          } else {
            await this.app.vault.rename(file, targetPath);
          }
          void logSaveEvent(this.app.vault.adapter, {
            action: 'scatter-intercept-relocated',
            path: targetPath,
            details: `从 ${file.path} 拦截归拢至闪念输入区`,
            status: 'relocated',
          });
          new Notice(`📥 新建文档已自动归拢至：${targetPath}`);
        } catch (err) {
          console.warn('[KnowFlow] scatter relocation failed:', err);
        }
      }

      // 2. 未命名静默期检查
      if (isUntitledDraft(file.basename)) {
        void logSaveEvent(this.app.vault.adapter, {
          action: 'draft-quarantine',
          path: file.path,
          status: 'quarantined',
          details: '未命名草稿进入静默期，挂起不分配流水号',
        });
        return;
      }

      this.queueAutomaticRecognition(file);
    }));

    this.registerEvent(this.app.vault.on('modify', (file) => {
      if (file instanceof TFile && file.path.toLowerCase().endsWith('.md')) {
        void logSaveEvent(this.app.vault.adapter, {
          action: 'file-modified',
          path: file.path,
          bytes: file.stat?.size,
        });
        if (isUntitledDraft(file.basename)) return;
        this.queueAutomaticRecognition(file);
      }
    }));

    this.registerEvent(this.app.vault.on('rename', async (file, oldPath) => {
      if (file instanceof TFolder) {
        this.queueAutomaticFolderEncoding(file, oldPath);
        void this.handleFolderBatchMove(file, oldPath);
        return;
      }
      if (file instanceof TFile && file.path.toLowerCase().endsWith('.md')) {
        void logSaveEvent(this.app.vault.adapter, {
          action: 'file-renamed',
          path: file.path,
          details: `从 ${oldPath} 重命名/移动`,
        });
        await this.handleFileMoveOrRename(file, oldPath);
      }
    }));

    this.registerEvent(this.app.vault.on('delete', async (file) => {
      if (file instanceof TFile && file.path.toLowerCase().endsWith('.md')) {
        void logSaveEvent(this.app.vault.adapter, {
          action: 'file-deleted',
          path: file.path,
        });
        // 墓碑锁定：废号绝不回收
        const cache = (this.app.metadataCache as any)?.getFileCache?.(file);
        const yamlCode = typeof cache?.frontmatter?.编码 === 'string' ? cache.frontmatter.编码.trim() : '';
        const yamlShortCode = typeof cache?.frontmatter?.短编码 === 'string' ? cache.frontmatter.短编码.trim() : '';
        const docId = typeof cache?.frontmatter?.文档ID === 'string' ? cache.frontmatter.文档ID.trim() : '';
        const fullCode = file.basename.match(FILE_PREFIX_RE)?.[1] ?? (FULL_ENCODING_RE.test(yamlCode) ? yamlCode : '');
        const shortCode = file.basename.match(SHORT_FILE_PREFIX_RE)?.[1] ?? (SHORT_ENCODING_RE.test(yamlShortCode) ? yamlShortCode : '');

        const finalCode = fullCode || (shortCode ? expandShortEncoding(shortCode, datePrefixFromDate(cache?.frontmatter?.日期)) : '');
        const finalShortCode = shortCode || (finalCode ? deriveShortEncoding(finalCode) : '');

        if (finalCode) {
          await recordTombstone(this.app.vault.adapter, {
            code: finalCode,
            shortCode: finalShortCode,
            documentId: docId || undefined,
            originalPath: file.path,
            deletedAt: new Date().toISOString(),
          });
          void logAuditEvent(this.app.vault.adapter, {
            kind: 'tombstone',
            action: 'tombstone-lock',
            path: file.path,
            status: 'committed',
            details: `删除文档编码 ${finalCode}（短码 ${finalShortCode}）永久锁定为墓碑`,
          });
        }
      }
    }));
  }

  private async handleFolderBatchMove(folder: TFolder, oldPath: string): Promise<void> {
    const normalizedOld = oldPath.replace(/^\/+|\/+$/g, '');
    const normalizedNew = folder.path.replace(/^\/+|\/+$/g, '');
    if (normalizedOld === normalizedNew) return;

    await this.syncCoordinator.run('knowledge:folder-batch-move', undefined, async () => {
      const markdownFiles: TFile[] = [];
      const collect = (item: TAbstractFile) => {
        if (item instanceof TFile && item.extension === 'md') markdownFiles.push(item);
        else if (item instanceof TFolder) item.children.forEach(collect);
      };
      collect(folder);

      const renames = [{ oldPath: normalizedOld, newPath: normalizedNew }];
      await rebaseMappingPaths(this.app, renames);

      for (const mdFile of markdownFiles) {
        try {
          this.automaticRecognitionIgnore.set(mdFile.path, Date.now() + 5000);
          const content = await this.app.vault.read(mdFile);
          const inspected = inspectFrontmatter(content);
          if (inspected.status === 'valid' && inspected.frontmatter) {
            const fm = { ...inspected.frontmatter };
            const relative = mdFile.path.replace(/\.md$/i, '');
            if (fm.输入 !== relative) {
              fm.输入 = relative;
              const newContent = assembleFile(fm, inspected.body, {
                hasBom: inspected.hasBom,
                lineEnding: inspected.lineEnding,
              });
              await this.app.vault.modify(mdFile, newContent);
            }
            if (this.doesFileMismatchParentFolderCode(mdFile, fm)) {
              await this.reencodeFileToParent(mdFile);
            }
          }
        } catch (err) {
          console.warn(`[KnowFlow] batch heal path failed for ${mdFile.path}:`, err);
        }
      }
      void logSaveEvent(this.app.vault.adapter, {
        action: 'folder-batch-move',
        path: folder.path,
        details: `整目录移动自愈 ${markdownFiles.length} 篇子文档路径`,
      });
    });
  }

  private async handleFileMoveOrRename(file: TFile, oldPath: string): Promise<void> {
    const oldArea = fixedVaultArea(oldPath);
    const newArea = fixedVaultArea(file.path);
    const movedBetweenFolders = oldPath.split('/').slice(0, -1).join('/') !== file.path.split('/').slice(0, -1).join('/');

    // 跨区跃迁（如输入到输出）：触发重新审计取号
    if (oldArea !== newArea && oldArea !== 'other' && newArea !== 'other') {
      void logAuditEvent(this.app.vault.adapter, {
        kind: 'knowledge',
        action: 'cross-area-transition',
        path: file.path,
        status: 'committed',
        details: `跨区跃迁：从 ${oldArea} 跃迁至 ${newArea}，触发标签与序号重新审计`,
      });
      this.crossAreaTransitionPaths.add(file.path);
      this.queueAutomaticRecognition(file);
      return;
    }

    // 单文档移动自愈 YAML 输入相对路径；若跨主题目录（如 S02 → S05）则按新父目录重编
    if (movedBetweenFolders) {
      try {
        const content = await this.app.vault.read(file);
        const inspected = inspectFrontmatter(content);
        if (inspected.status === 'valid' && inspected.frontmatter) {
          const fm = { ...inspected.frontmatter };
          const relative = file.path.replace(/\.md$/i, '');
          if (fm.输入 !== relative) {
            fm.输入 = relative;
            const newContent = assembleFile(fm, inspected.body, {
              hasBom: inspected.hasBom,
              lineEnding: inspected.lineEnding,
            });
            this.automaticRecognitionIgnore.set(file.path, Date.now() + 5000);
            await this.app.vault.modify(file, newContent);
            void logSaveEvent(this.app.vault.adapter, {
              action: 'self-heal-input-path',
              path: file.path,
              details: `自愈输入路径: ${relative}`,
            });
          }
          if (this.doesFileMismatchParentFolderCode(file, fm)) {
            await this.reencodeFileToParent(file);
            return;
          }
        }
      } catch (err) {
        console.warn(`[KnowFlow] file move path self-heal failed for ${file.path}:`, err);
      }
    }

    // 重命名后若是草稿则跳过；若是用户误删短编码或初稿起名完成，则触发自动识别
    if (!isUntitledDraft(file.basename)) {
      this.queueAutomaticRecognition(file);
    }
  }

  private queueAutomaticFolderEncoding(folder: TFolder, previousPath?: string): void {
    if (!this.settings.automaticRecognition || !this.automaticRecognitionReady) return;
    const path = normalizeFolderPath(folder.path);
    if (!path || isFolderEncodingExcluded(path, this.settings.folderAutoEncodingWhitelist)) return;
    const oldPath = previousPath ? normalizeFolderPath(previousPath) : '';
    if (oldPath && oldPath !== path) {
      for (const pendingPath of [...this.automaticFolderEncodingPaths]) {
        if (pendingPath === oldPath || pendingPath.startsWith(`${oldPath}/`)) {
          this.automaticFolderEncodingPaths.delete(pendingPath);
          this.automaticFolderEncodingPaths.add(`${path}${pendingPath.slice(oldPath.length)}`);
        }
      }
      this.automaticFolderEncodingIgnore.set(oldPath, Date.now() + 5000);
    }
    const ignoredEntry = [...this.automaticFolderEncodingIgnore.entries()]
      .find(([ignoredPath]) => path === ignoredPath || path.startsWith(`${ignoredPath}/`));
    const ignoredUntil = ignoredEntry?.[1];
    if (ignoredUntil) {
      if (ignoredUntil > Date.now()) return;
      this.automaticFolderEncodingIgnore.delete(ignoredEntry?.[0] ?? path);
    }
    this.automaticFolderEncodingPaths.add(path);
    if (this.automaticFolderEncodingTimer) clearTimeout(this.automaticFolderEncodingTimer);
    this.automaticFolderEncodingTimer = setTimeout(() => {
      this.automaticFolderEncodingTimer = undefined;
      void this.flushAutomaticFolderEncoding();
    }, 800);
  }

  private async flushAutomaticFolderEncoding(): Promise<void> {
    const paths = [...this.automaticFolderEncodingPaths];
    this.automaticFolderEncodingPaths.clear();
    if (paths.length === 0) return;
    const run = this.automaticFolderEncodingTail
      .catch(() => {})
      .then(() => this.processAutomaticFolderEncoding(paths));
    this.automaticFolderEncodingTail = run.then(() => undefined);
    await run;
  }

  /** 启动后按固定二级容器补齐旧目录；容器自身不改名，只整理其直接子目录。 */
  private async reconcileAutomaticFolderContainers(): Promise<void> {
    if (!this.settings.automaticRecognition || !this.automaticRecognitionReady) return;
    const containerPaths = [...new Set(this.app.vault.getAllLoadedFiles()
      .filter((file): file is TFolder => file instanceof TFolder)
      .map((folder) => normalizeFolderPath(folder.path))
      .filter((path) => isFolderEncodingContainer(path))
      .filter(Boolean))];
    if (containerPaths.length === 0) return;
    const run = this.automaticFolderEncodingTail
      .catch(() => {})
      .then(() => this.processAutomaticFolderEncoding(containerPaths, {
        pathsAreContainers: true,
        notify: false,
      }));
    this.automaticFolderEncodingTail = run.then(() => undefined);
    const result = await run;
    if (result.changedFolders > 0) {
      new Notice(`📁 已自动整理 ${result.changedFolders} 个文件夹（${result.changedContainers} 个容器）`);
    }
  }

  private async processAutomaticFolderEncoding(
    paths: string[],
    options: { pathsAreContainers?: boolean; notify?: boolean } = {},
  ): Promise<{ changedFolders: number; changedContainers: number }> {
    const parentPaths = [...new Set(options.pathsAreContainers ? paths : paths.map(folderParentPath))]
      .sort((left, right) => left.split('/').length - right.split('/').length);
    let changedFolders = 0;
    let changedContainers = 0;
    for (const parentPath of parentPaths) {
      try {
        const preview = await previewFolderEncodingGroup(this.app, parentPath, {
          whitelist: this.settings.folderAutoEncodingWhitelist,
        });
        if (preview.blockedReason || !preview.changed) continue;
        const expiresAt = Date.now() + 5000;
        for (const item of preview.items) {
          this.automaticFolderEncodingIgnore.set(item.folderPath, expiresAt);
          this.automaticFolderEncodingIgnore.set(item.newPath, expiresAt);
        }
        const result = await commitFolderEncodingGroup(this.app, preview);
        await this.syncFolderEncodingToFeishu(result.preview.items);
        changedFolders += result.preview.items.filter((item) => item.changed).length;
        changedContainers += 1;
        this.recordActivity({
          time: new Date().toISOString(),
          kind: 'system',
          status: 'succeeded',
          action: 'automatic-folder-encoding',
          path: result.preview.parentPath,
        });
        if (options.notify !== false) {
          new Notice(`📁 文件夹已自动编码：已按名称排序整理 ${result.preview.items.length} 个`);
        }
      } catch (error) {
        // 目标占用通常会伴随一次 rename 事件；短窗口抑制同一路径，避免重复刷屏。
        this.automaticFolderEncodingIgnore.set(parentPath, Date.now() + 30000);
        const errorCode = (error as { code?: unknown })?.code;
        const errorMessage = messageOf(error);
        // 某些 Obsidian 版本在 rename 竞态下只返回英文错误文本，不带自定义 code。
        // 这类错误本质是目标已被占用，自动流程必须跳过并等待用户右键处理，不能反复弹失败通知。
        const targetOccupied = errorCode === 'FOLDER_ENCODING_TARGET_OCCUPIED'
          || /Destination file already exists|目标文件夹已存在/.test(errorMessage);
        if (targetOccupied) {
          this.recordActivity({
            time: new Date().toISOString(),
            kind: 'system',
            status: 'skipped',
            action: 'automatic-folder-encoding',
            path: parentPath,
            errorCode: 'FOLDER_ENCODING_TARGET_OCCUPIED',
          });
          continue;
        }
        this.recordActivity({
          time: new Date().toISOString(),
          kind: 'system',
          status: 'failed',
          action: 'automatic-folder-encoding',
          path: parentPath,
          errorCode: 'FOLDER_ENCODING_FAILED',
        });
        if (options.notify !== false) {
          new Notice(`⚠️ 文件夹自动编码失败：${messageOf(error)}；可右键手动设置`);
        }
        console.warn('[KnowFlow] automatic folder encoding failed:', error);
      }
    }
    return { changedFolders, changedContainers };
  }

  private queueAutomaticRecognition(file: TAbstractFile): void {
    if (!this.settings.automaticRecognition || !this.automaticRecognitionReady) return;
    const path = file.path.replace(/^\/+/, '');
    const ignoredUntil = this.automaticRecognitionIgnore.get(path);
    if (ignoredUntil) {
      if (ignoredUntil > Date.now()) return;
      this.automaticRecognitionIgnore.delete(path);
    }
    if (!path.toLowerCase().endsWith('.md') || isProtectedRecognitionPath(path)) return;
    this.automaticRecognitionPaths.add(path);
    if (this.automaticRecognitionTimer) clearTimeout(this.automaticRecognitionTimer);
    this.automaticRecognitionTimer = setTimeout(() => {
      this.automaticRecognitionTimer = undefined;
      void this.flushAutomaticRecognition();
    }, 800);
  }

  private async flushAutomaticRecognition(): Promise<void> {
    const paths = [...this.automaticRecognitionPaths];
    this.automaticRecognitionPaths.clear();
    if (paths.length === 0 || !this.knowledgeWorkflow) return;
    this.automaticRecognitionTail = this.automaticRecognitionTail
      .catch(() => {})
      .then(() => this.processAutomaticRecognitionChunked(paths));
    await this.automaticRecognitionTail;
  }

  private async processAutomaticRecognitionChunked(paths: string[]): Promise<void> {
    const CHUNK_SIZE = 30;
    for (let i = 0; i < paths.length; i += CHUNK_SIZE) {
      const chunk = paths.slice(i, i + CHUNK_SIZE);
      await this.processAutomaticRecognition(chunk);
      if (i + CHUNK_SIZE < paths.length) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  }

  private async processAutomaticRecognition(paths: string[]): Promise<void> {
    try {
      const crossAreaPaths = [...this.crossAreaTransitionPaths];
      const plan = await this.knowledgeWorkflow.previewTargets(paths, {
        kind: paths.length > 1 ? 'selection' : 'file',
        depth: 'direct',
        mode: 'auto',
        crossAreaPaths,
      });
      for (const p of paths) this.crossAreaTransitionPaths.delete(p);
      // 自动模式会把每个冲突同时记录为 blocker 和 conflict；以 blocker 计数，避免同一篇重复提示。
      const skipped = plan.blockedReasons.length;
      if (plan.items.length === 0) {
        if (skipped > 0) {
          this.recordActivity({
            time: new Date().toISOString(),
            kind: 'system',
            status: 'failed',
            action: 'automatic-recognition',
            path: paths[0],
            errorCode: 'KNOWLEDGE_PLAN_BLOCKED',
          });
          new Notice(`⚠️ 自动编码跳过 ${skipped} 项：请右键手动修正`);
        }
        return;
      }

      const result = await this.commitAutomaticKnowledgePlan(plan);
      if (result.deliveryErrors.length > 0) {
        this.recordActivity({
          time: new Date().toISOString(),
          kind: 'system',
          status: 'failed',
          action: 'automatic-recognition',
          path: paths[0],
          errorCode: 'AUTOMATIC_PUSHBACK_FAILED',
        });
        new Notice(
          `⚠️ 本地自动编码已完成，但飞书回写失败：${result.deliveryErrors[0]}`
          + '；可重试回写当前文件',
        );
        return;
      }
      this.recordActivity({
        time: new Date().toISOString(),
        kind: 'system',
        status: 'succeeded',
        action: 'automatic-recognition',
        path: paths[0],
      });
      new Notice(
        `✅ 自动编码完成：${result.changedPaths.length} 篇`
        + (skipped ? `；${skipped} 项跳过，请右键手动修正` : ''),
      );
    } catch (error) {
      const expiresAt = Date.now() + 30000;
      for (const path of paths) this.automaticRecognitionIgnore.set(path, expiresAt);
      this.recordActivity({
        time: new Date().toISOString(),
        kind: 'system',
        status: 'failed',
        action: 'automatic-recognition',
        path: paths[0],
        errorCode: 'KNOWLEDGE_AUTO_COMMIT_FAILED',
      });
      new Notice(`⚠️ 自动编码失败：${messageOf(error)}；请右键手动修正`);
      console.warn('[KnowFlow] automatic recognition failed:', error);
    }
  }

  /** 自动编码唯一写入口；右键纠错仍走显式预览。 */
  async commitAutomaticKnowledgePlan(plan: KnowledgeChangePlan): Promise<KnowledgeTransactionResult> {
    const expiresAt = Date.now() + 5000;
    for (const item of plan.items) {
      this.automaticRecognitionIgnore.set(item.originalPath, expiresAt);
      this.automaticRecognitionIgnore.set(item.newPath, expiresAt);
    }
    return this.knowledgeWorkflow.commitPlan(plan.operationId);
  }

  /** 自动编码/整理完成后，把已绑定文档的 YAML 元数据同步到飞书卡片。 */
  private async pushbackKnowledgeEvents(events: readonly {
    path: string;
    operationId: string;
  }[]): Promise<void> {
    const failures: string[] = [];
    for (const event of events) {
      const file = this.app.vault.getAbstractFileByPath(event.path);
      if (!(file instanceof TFile)) continue;
      let content: string;
      try {
        content = await this.app.vault.read(file);
      } catch {
        continue;
      }
      if (!extractFeishuId(content)) continue;
      try {
        const handler = createPushbackHandler({
          app: this.app,
          settings: this.settings,
          notice: (message) => new Notice(message),
        });
        const key = await this.documentCoordinationKey(undefined, event.path);
        await this.syncCoordinator.run(key, event.operationId, () => handler({
          method: 'POST',
          url: '/pushback',
          path: '/pushback',
          query: new URLSearchParams(),
          body: { path: event.path },
          token: '',
        }));
      } catch (error) {
        const message = messageOf(error);
        failures.push(`${event.path}：${message}`);
        this.recordActivity({
          time: new Date().toISOString(),
          kind: 'pushback',
          status: 'failed',
          action: 'automatic-knowledge-pushback',
          path: event.path,
          errorCode: (error as { code?: unknown })?.code ?? 'AUTOMATIC_PUSHBACK_FAILED',
        });
      }
    }
    if (failures.length > 0) {
      throw new Error(`本地整理已完成，但飞书元数据回写失败：${failures.join('；')}`);
    }
  }

  /**
   * 文件夹容器事务提交后统一同步目录名称；自动事件和右键面板都必须走这里，
   * 避免出现“本地已改名、右键路径没有回写”的分叉行为。
   */
  async syncFolderEncodingToFeishu(
    items: readonly { folderPath: string; newPath: string; newName: string; changed: boolean }[],
  ): Promise<{ failed: number }> {
    const delivery = await this.syncFolderRenamesToFeishu(items);
    const remoteByPath = new Map(delivery.renames.map((item) => [item.oldPath, item]));
    await rebaseMappingPaths(this.app, items
      .filter((item) => item.changed && item.newPath !== item.folderPath)
      .map((item) => ({
        oldPath: item.folderPath,
        newPath: item.newPath,
        feishuTitle: remoteByPath.get(item.folderPath)?.feishuTitle,
      })));
    return { failed: delivery.failed };
  }

  /** Obsidian 目录为当前来源时，把对应飞书 Wiki 节点标题改成同名。 */
  private async syncFolderRenamesToFeishu(
    items: readonly { folderPath: string; newPath: string; newName: string; changed: boolean }[],
  ): Promise<{
    renames: Array<{ oldPath: string; newPath: string; feishuTitle?: string }>;
    failed: number;
  }> {
    if (!this.settings.spaceId) return { renames: [], failed: 0 };
    const mapping = await loadMapping(this.app);
    if (!mapping) return { renames: [], failed: 0 };
    const remoteRenames: Array<{ oldPath: string; newPath: string; feishuTitle?: string }> = [];
    let failed = 0;
    for (const item of items) {
      if (!item.changed || item.folderPath === item.newPath) continue;
      const entry = mapping.mappings
        .filter((candidate) => candidate.obPath === item.folderPath)
        .sort((left, right) => right.obPath.length - left.obPath.length)[0];
      if (!entry) continue;
      try {
        renameWikiNode(entry.feishuNodeToken, this.settings.spaceId, item.newName);
        remoteRenames.push({
          oldPath: item.folderPath,
          newPath: item.newPath,
          feishuTitle: item.newName,
        });
        this.recordActivity({
          time: new Date().toISOString(),
          kind: 'pushback',
          status: 'succeeded',
          action: 'automatic-folder-rename-pushback',
          path: item.newPath,
        });
      } catch (error) {
        failed += 1;
        this.recordActivity({
          time: new Date().toISOString(),
          kind: 'pushback',
          status: 'failed',
          action: 'automatic-folder-rename-pushback',
          path: item.newPath,
          errorCode: (error as { code?: unknown })?.code ?? 'FOLDER_RENAME_PUSHBACK_FAILED',
        });
        new Notice(`⚠️ 本地目录已改名，但飞书目录回写失败：${messageOf(error)}`);
      }
    }
    return { renames: remoteRenames, failed };
  }

  /**
   * 当前阶段固定采用 Obsidian 目录名作为来源：启动时修复已有的远端标题差异。
   * 根入口是本地与飞书之间的逻辑别名，不强行把 emoji 根名写到飞书；其余已
   * 建立 node_token 映射的目录必须最终使用同一个可见名称。后续若切换权威方，
   * 只需替换这一处策略，不改目录映射和同步协议。
   */
  private async reconcileFeishuDirectoryNames(): Promise<void> {
    if (!this.settings.spaceId) return;
    const mapping = await loadMapping(this.app);
    if (!mapping) return;
    const successful: Array<{ oldPath: string; newPath: string; feishuTitle?: string }> = [];
    for (const entry of mapping.mappings) {
      // 根入口是固定的本地→飞书逻辑映射，不是同名目录；隐藏、导引和附件整树保护。
      if (!entry.obPath.includes('/') || isDirectoryRenameProtected(entry.obPath)) continue;
      const local = this.app.vault.getAbstractFileByPath(entry.obPath);
      if (!(local instanceof TFolder) || local.name === entry.feishuTitle) continue;
      try {
        renameWikiNode(entry.feishuNodeToken, this.settings.spaceId, local.name);
        successful.push({
          oldPath: entry.obPath,
          newPath: entry.obPath,
          feishuTitle: local.name,
        });
        this.recordActivity({
          time: new Date().toISOString(),
          kind: 'pushback',
          status: 'succeeded',
          action: 'directory-name-reconcile-pushback',
          path: entry.obPath,
        });
      } catch (error) {
        this.recordActivity({
          time: new Date().toISOString(),
          kind: 'pushback',
          status: 'failed',
          action: 'directory-name-reconcile-pushback',
          path: entry.obPath,
          errorCode: (error as { code?: unknown })?.code ?? 'DIRECTORY_NAME_RECONCILE_FAILED',
        });
        new Notice(`⚠️ 本地目录与飞书名称不一致，回写失败：${messageOf(error)}`);
      }
    }
    await rebaseMappingPaths(this.app, successful);
  }

  private doesFileMismatchParentFolderCode(
    file: TFile,
    fm: Record<string, unknown>,
  ): boolean {
    const parentName = file.parent?.name ?? '';
    const parentMatch = parentName.match(
      /^([SXLZQJD])(\d{2})(?:\s*[·.]\s*([a-z]\d+(?:[a-z]\d+)*))?(?:\s*·\s*|\s+)/,
    );
    if (!parentMatch) return false;
    const [, parentTag, parentTopic, parentSubLevel] = parentMatch;
    const yamlCode = typeof fm.编码 === 'string' ? fm.编码.trim() : '';
    const yamlShort = typeof fm.短编码 === 'string' ? fm.短编码.trim() : '';
    const fileShort = file.basename.match(SHORT_FILE_PREFIX_RE)?.[1] ?? '';
    const fullMatch = yamlCode.match(/^\d{2}_\d{4}_([SXLZQJD])_(\d{2})_([a-z]\d+(?:[a-z]\d+)*)/);
    const shortMatch = (yamlShort || fileShort).match(/^([SXLZQJD])(\d{2})(?:\.([a-z]\d+(?:[a-z]\d+)*))?/);
    const curTag = fullMatch?.[1] ?? shortMatch?.[1];
    const curTopic = fullMatch?.[2] ?? shortMatch?.[2];
    const curSub = fullMatch?.[3] ?? shortMatch?.[3] ?? '';
    if (!curTag || !curTopic) return false;
    if (curTag !== parentTag || curTopic !== parentTopic) return true;
    if (parentSubLevel && !curSub.startsWith(parentSubLevel)) return true;
    return false;
  }

  /** 清空旧编码并按当前所在目录重新分配连续编码。 */
  async reencodeFileToParent(file: TFile): Promise<void> {
    if (!file || file.extension !== 'md' || isProtectedDocumentPath(file.path)) return;
    try {
      const parentName = file.parent?.name ?? '';
      const parentTagMatch = parentName.match(/^([SXLZQJD])(\d{2})(?:\s*[·.]|\s+)/);
      const content = await this.app.vault.read(file);
      const inspected = inspectFrontmatter(content);
      if (inspected.status === 'valid' && inspected.frontmatter) {
        const fm = { ...inspected.frontmatter };
        delete fm.编码;
        delete fm.短编码;
        if (parentTagMatch && typeof fm.标签 === 'string' && fm.标签.trim() !== parentTagMatch[1]) {
          fm.标签 = parentTagMatch[1];
        }
        fm.输入 = file.path.replace(/\.md$/i, '');
        const newContent = assembleFile(fm, inspected.body, {
          hasBom: inspected.hasBom,
          lineEnding: inspected.lineEnding,
        });
        this.automaticRecognitionIgnore.set(file.path, Date.now() + 3000);
        await this.app.vault.modify(file, newContent);
      }
      let targetFile: TFile = file;
      const cleanName = file.basename
        .replace(FILE_PREFIX_RE, '')
        .replace(SHORT_FILE_PREFIX_RE, '')
        .trim();
      if (cleanName && cleanName !== file.basename) {
        const dir = file.parent?.path ?? '';
        const target = dir ? `${dir}/${cleanName}.md` : `${cleanName}.md`;
        if (!(await this.app.vault.adapter.exists(target))) {
          await (this.app.fileManager?.renameFile
            ? this.app.fileManager.renameFile(file, target)
            : this.app.vault.rename(file, target));
          const moved = this.app.vault.getAbstractFileByPath(target);
          if (moved instanceof TFile) {
            targetFile = moved;
          }
        }
      }
      this.automaticRecognitionIgnore.delete(file.path);
      this.automaticRecognitionIgnore.delete(targetFile.path);
      if (this.knowledgeWorkflow) {
        await this.processAutomaticRecognition([targetFile.path]);
      } else {
        this.queueAutomaticRecognition(targetFile);
      }
    } catch (err) {
      new Notice(`⚠️ 重新分配编码失败：${messageOf(err)}`);
    }
  }

  async documentCoordinationKey(nodeToken?: string, path?: string): Promise<string> {
    if (nodeToken) return `document:${nodeToken}`;
    if (path) {
      const normalizedPath = normalizeVaultMarkdownPath(path);
      const file = this.app.vault.getAbstractFileByPath(normalizedPath);
      if (file instanceof TFile) {
        const feishuId = extractFeishuId(await this.app.vault.read(file));
        if (feishuId) return `document:${feishuId}`;
      }
      return `path:${normalizedPath}`;
    }
    return 'document:missing';
  }

  applySystemPropertiesVisibility(): void {
    const enabled = this.settings.hideSystemProperties ?? true;
    document.body.classList.toggle(SYSTEM_PROPERTY_BODY_CLASS, enabled);
    document.documentElement.classList.toggle(SYSTEM_PROPERTY_BODY_CLASS, enabled);

    let styleElement = document.getElementById(SYSTEM_PROPERTY_STYLE_ID);
    if (!styleElement) {
      styleElement = document.createElement('style');
      styleElement.id = SYSTEM_PROPERTY_STYLE_ID;
      document.head.appendChild(styleElement);
    }
    styleElement.textContent = enabled ? SYSTEM_PROPERTY_CSS : '';

    this.systemPropertyObserver?.disconnect();
    this.systemPropertyObserver = undefined;
    if (!enabled) {
      document.querySelectorAll(`.${SYSTEM_PROPERTY_HIDDEN_CLASS}`).forEach((element) => {
        element.classList.remove(SYSTEM_PROPERTY_HIDDEN_CLASS);
      });
      return;
    }

    this.refreshSystemPropertyDomVisibility();
    this.systemPropertyObserver = new MutationObserver(() => {
      this.refreshSystemPropertyDomVisibility();
    });
    this.systemPropertyObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-property-key', 'data-property-name', 'value', 'title', 'aria-label'],
    });
  }

  private refreshSystemPropertyDomVisibility(): void {
    const forceShowAll = document.body.classList.contains('fstb-show-all-yaml');
    document.querySelectorAll<HTMLElement>('.metadata-property').forEach((element) => {
      if (forceShowAll) {
        element.classList.remove(SYSTEM_PROPERTY_HIDDEN_CLASS);
        return;
      }
      const input = element.querySelector<HTMLInputElement>(
        '.metadata-property-key-input, .metadata-property-key input, input',
      );
      const keyNode = element.querySelector<HTMLElement>(
        '.metadata-property-key, .metadata-property-key-inner, .metadata-property-label',
      );
      const values = [
        element.dataset.propertyKey,
        element.dataset.propertyName,
        input?.value,
        input?.getAttribute('value'),
        input?.getAttribute('aria-label'),
        keyNode?.title,
        keyNode?.textContent,
      ];
      const shouldHide = values.some(isSystemPropertyKey);
      element.classList.toggle(SYSTEM_PROPERTY_HIDDEN_CLASS, shouldHide);
    });
  }

  /** 启动 HTTP server，注册所有路由。 */
  private async startHttpServer(): Promise<void> {
    const routes = new Map<string, RouteHandler>();

    const deps: ServerDeps = {
      validateToken: (token) => token === this.settings.syncToken,
      routes,
    };

    // 注册路由
    routes.set('/status', createStatusHandler(this.manifest.version, this.app.vault.getName(), this.state));
    routes.set('/tree', createTreeHandler(this.app));
    const fetchHandler = createFetchHandler({
      app: this.app,
      settings: this.settings,
      state: this.state,
      notice: (m) => new Notice(m),
      createKnowledgeProposal: (input) => this.createKnowledgeProposal(input),
    });
    routes.set('/fetch', (ctx) => {
      const req = ctx.body as FetchRequest;
      const documentKey = `document:${req?.node_token ?? ''}`;
      const directoryKey = `directory:${normalizeVaultDir(req?.dir ?? this.settings.defaultDir)}`;
      return this.withActivity('fetch', () => this.syncCoordinator.run(documentKey, req?.requestId, () =>
        this.syncCoordinator.run(directoryKey, undefined, () => fetchHandler(ctx))));
    });
    const clipHandler = createClipHandler({
      app: this.app,
      settings: this.settings,
      notice: (m) => new Notice(m),
      createKnowledgeProposal: (input) => this.createKnowledgeProposal(input),
    });
    routes.set('/clip', (ctx) => {
      const req = ctx.body as ClipRequest;
      const key = req?.appendPath ? `clip:${req.appendPath}` : `clip:${req?.requestId ?? 'anonymous'}`;
      return this.withActivity('clip', () => this.syncCoordinator.run(key, req?.requestId, () => clipHandler(ctx)));
    });
    routes.set('/exists', createExistsHandler(this.app));
    const pushbackHandler = createPushbackHandler({
      app: this.app,
      settings: this.settings,
      notice: (m) => new Notice(m),
    });
    routes.set('/pushback', async (ctx) => {
      const req = ctx.body as PushbackRequest;
      const key = await this.documentCoordinationKey(req?.node_token, req?.path);
      return this.withActivity('pushback', () => this.syncCoordinator.run(key, req?.requestId, () => pushbackHandler(ctx)));
    });

    try {
      const { stop } = await startServer(this.settings.port, deps);
      this.stopServer = stop;
      this.state.serverRunning = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(`❌ HTTP server 启动失败（端口 ${this.settings.port}）：${msg}`);
      console.error('[KnowFlow] server start failed:', err);
    }
  }

  private async withActivity<T>(kind: ActivityKind, task: () => Promise<T>): Promise<T> {
    try {
      const result = await task();
      const value = result as Record<string, unknown>;
      this.recordActivity({
        time: new Date().toISOString(),
        kind,
        status: value.action === 'skipped' ? 'skipped' : 'succeeded',
        action: value.action,
        title: value.feishu_title ?? value.title,
        path: value.path,
      });
      return result;
    } catch (error) {
      this.recordActivity({
        time: new Date().toISOString(),
        kind,
        status: 'failed',
        errorCode: (error as { code?: unknown })?.code ?? 'INTERNAL',
      });
      throw error;
    }
  }

  async createKnowledgeProposal(input: {
    paths: string[];
    source: 'fetch' | 'clip';
  }): Promise<{ proposalId: string; protocolVersion: typeof PROTOCOL_VERSION }> {
    const plan = await this.knowledgeWorkflow.previewTargets(input.paths, {
      kind: input.paths.length > 1 ? 'selection' : 'file',
      depth: 'direct',
      mode: 'organize',
    });
    this.pendingKnowledgePlans = [
      plan,
      ...this.pendingKnowledgePlans.filter((item) => item.operationId !== plan.operationId),
    ].slice(0, 20);
    this.recordActivity({
      time: new Date().toISOString(),
      kind: 'system',
      status: plan.blockedReasons.length ? 'failed' : 'succeeded',
      action: `${input.source}-proposal`,
      path: input.paths[0],
      errorCode: plan.blockedReasons.length ? 'KNOWLEDGE_PLAN_BLOCKED' : undefined,
    });
    return {
      proposalId: plan.operationId,
      protocolVersion: PROTOCOL_VERSION,
    };
  }

  getPendingKnowledgePlans(): readonly KnowledgeChangePlan[] {
    return this.pendingKnowledgePlans;
  }

  consumeKnowledgePlan(operationId: string): void {
    this.pendingKnowledgePlans = this.pendingKnowledgePlans
      .filter((plan) => plan.operationId !== operationId);
  }

  private recordKnowledgeTransaction(result: KnowledgeTransactionResult): void {
    void logAuditEvent(this.app.vault.adapter, {
      kind: 'knowledge',
      action: `transaction-${result.status}`,
      operationId: result.operationId,
      status: result.status === 'committed' ? 'committed' : result.status === 'rolled_back' ? 'rolled_back' : 'failed',
      errorCode: result.status === 'rollback_failed' ? 'KNOWLEDGE_ROLLBACK_FAILED' : undefined,
      details: `事务状态：${result.status}，变动文件数：${result.changedPaths.length}`,
    });
    this.recordActivity({
      time: new Date().toISOString(),
      kind: 'system',
      status: result.status === 'committed' || result.status === 'rolled_back'
        ? 'succeeded'
        : 'failed',
      action: `knowledge-${result.status}`,
      path: result.changedPaths[0],
      errorCode: result.status === 'rollback_failed' ? 'KNOWLEDGE_ROLLBACK_FAILED' : undefined,
    });
  }

  private recordActivity(record: Record<string, unknown>): void {
    this.state.recentSyncs = appendActivity(this.state.recentSyncs, record) as RecentSync[];
    this.settings.recentActivity = this.state.recentSyncs;
    this.activitySaveTail = this.activitySaveTail
      .then(() => this.saveSettings())
      .catch((error) => console.warn('[KnowFlow] activity persistence failed:', error));

    const status = (record.status as string) || 'succeeded';
    const action = (record.action as string) || 'activity';
    const kind = (record.kind as string) || 'system';
    const path = typeof record.path === 'string' ? record.path : undefined;
    const errorCode = typeof record.errorCode === 'string' ? record.errorCode : undefined;

    if (!action.startsWith('knowledge-')) {
      void logAuditEvent(this.app.vault.adapter, {
        time: typeof record.time === 'string' ? record.time : new Date().toISOString(),
        kind,
        action,
        path,
        status: status === 'succeeded' ? 'committed' : status === 'failed' ? 'failed' : 'blocked',
        errorCode,
        details: typeof record.details === 'string' ? record.details : undefined,
      });
    }

    if (path) {
      void logSaveEvent(this.app.vault.adapter, {
        time: typeof record.time === 'string' ? record.time : new Date().toISOString(),
        action,
        path,
        status: status === 'succeeded' ? 'success' : 'failed',
        details: errorCode ? `[err:${errorCode}]` : (typeof record.details === 'string' ? record.details : undefined),
      });
    }
  }
}

// Obsidian 插件入口：必须默认导出 Plugin 子类
export default FeishuSyncPlugin;

async function findAvailableScatterPath(
  adapter: { exists(path: string): Promise<boolean> },
  dir: string,
  fileName: string,
): Promise<string> {
  const cleanName = fileName.replace(/\.md$/i, '');
  let targetPath = `${dir}/${cleanName}.md`;
  if (!(await adapter.exists(targetPath))) return targetPath;

  for (let index = 1; index <= 999; index++) {
    const candidate = `${dir}/${cleanName} ${index}.md`;
    if (!(await adapter.exists(candidate))) return candidate;
  }
  return `${dir}/${cleanName} ${Date.now()}.md`;
}

function isProtectedRecognitionPath(path: string): boolean {
  return PROTECTED_RECOGNITION_PATH_RE.test(path.replace(/^\/+/, ''))
    || isProtectedDocumentPath(path);
}

function isDirectoryRenameProtected(path: string): boolean {
  const normalized = path.replace(/^\/+|\/+$/g, '');
  return normalized.startsWith('.')
    || normalized.includes('/.')
    || normalized === '🪧导引'
    || normalized.startsWith('🪧导引/')
    || normalized === '🧭导引'
    || normalized.startsWith('🧭导引/')
    || normalized === '3️⃣附件文件'
    || normalized.startsWith('3️⃣附件文件/');
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
