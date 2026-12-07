/** KnowFlow 单页设置界面（Metion 风格）。日常整理留在右键菜单和 Ribbon，设置页只管理长期配置。 */
import { App, Notice, PluginSettingTab, Setting } from 'obsidian';
import type { FeishuSyncPlugin } from './main.js';
import type { FeishuSyncSettings } from './settings.js';
import { resolveCli } from './lark/cli.js';
import { refreshMapping } from './mapping.js';
import {
  generateSyncToken,
  normalizeFolderAutoEncodingWhitelist,
} from './settingsMigration.js';
import { captureAuditLogs, captureSaveLogs } from './saveLogger.js';

export class FeishuSyncSettingTab extends PluginSettingTab {
  plugin: FeishuSyncPlugin;

  constructor(app: App, plugin: FeishuSyncPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass('fstb-settings-root');
    containerEl.addClass('kf-metion-settings');

    const head = containerEl.createDiv({ cls: 'kf-metion-head' });
    head.createEl('h2', { text: 'KnowFlow', cls: 'fstb-title' });
    head.createEl('span', {
      text: `v${this.plugin.manifest.version}`,
      cls: 'kf-metion-badge',
    });

    containerEl.createEl('p', {
      text: '长期配置中心 · 自动编码与双向同步会在后台稳态执行，日常整理请使用文件右键菜单。',
      cls: 'setting-item-description fstb-settings-intro',
    });

    this.renderConnection(this.createSection(containerEl, '连接与状态'));
    this.renderSync(this.createSection(containerEl, '编码与自动化'));
    this.renderWritingStudio(this.createSection(containerEl, '禅模式与写作体验'));
    this.renderWiki(this.createSection(containerEl, '目录与飞书知识库'));
    this.renderAdvanced(this.createSection(containerEl, '高级设置与诊断', true));
  }

  private save(): Promise<void> {
    return this.plugin.saveSettings();
  }

  private createSection(container: HTMLElement, title: string, advanced = false): HTMLElement {
    const section = container.createDiv({
      cls: `fstb-settings-section kf-metion-card${advanced ? ' fstb-settings-section-advanced' : ''}`,
    });
    section.createEl('h3', { text: title, cls: 'kf-metion-card-title' });
    return section;
  }

  private addSliderSetting(
    el: HTMLElement,
    opts: {
      name: string;
      desc: string;
      min: number;
      max: number;
      step: number;
      value: number;
      format: (v: number) => string;
      onChange: (v: number) => void | Promise<void>;
    },
  ): void {
    let valBadge: HTMLElement | undefined;
    new Setting(el)
      .setName(opts.name)
      .setDesc(opts.desc)
      .addSlider((slider) => {
        slider
          .setLimits(opts.min, opts.max, opts.step)
          .setValue(opts.value)
          .setDynamicTooltip()
          .onChange(async (val) => {
            if (valBadge) valBadge.setText(opts.format(val));
            await opts.onChange(val);
          });
        const parent = slider.sliderEl.parentElement;
        if (parent) {
          parent.addClass('kf-metion-slider-wrap');
          valBadge = parent.createSpan({
            text: opts.format(opts.value),
            cls: 'kf-metion-slider-val',
          });
        }
      });
  }

  private addPillSetting<T extends string>(
    el: HTMLElement,
    opts: {
      name: string;
      desc: string;
      value: T;
      options: ReadonlyArray<{ id: T; label: string }>;
      onChange: (val: T) => void | Promise<void>;
    },
  ): void {
    const setting = new Setting(el).setName(opts.name).setDesc(opts.desc);
    const pills = setting.controlEl.createDiv({ cls: 'kf-metion-pills' });
    let current = opts.value;
    const render = (): void => {
      pills.empty();
      for (const opt of opts.options) {
        const btn = pills.createEl('button', {
          text: opt.label,
          cls: `kf-metion-pill${current === opt.id ? ' active' : ''}`,
        });
        btn.type = 'button';
        btn.addEventListener('click', () => {
          current = opt.id;
          render();
          void opts.onChange(opt.id);
        });
      }
    };
    render();
  }

  private renderConnection(el: HTMLElement): void {
    const serverOk = this.plugin.state.serverRunning;
    const cliOk = Boolean(this.plugin.state.larkCliResolved);
    const statusBar = el.createDiv({ cls: 'fstb-status-card kf-metion-status' });
    const dot = statusBar.createSpan({ cls: `kf-metion-dot ${serverOk ? 'is-ok' : 'is-off'}` });
    dot.setAttribute('aria-hidden', 'true');
    statusBar.createSpan({
      text: `浏览器连接：${serverOk ? '已连接' : '未连接'} · ${
        cliOk
          ? `命令行工具 ${this.plugin.state.larkCliVersion} 已就绪`
          : '命令行工具未就绪；本地整理仍可使用'
      }`,
    });

    const tokenSetting = new Setting(el)
      .setName('启动令牌')
      .setDesc('浏览器扩展首次连接时使用；重置后需在扩展中同步更新');

    tokenSetting.addText((text) => {
      text.setValue(this.plugin.settings.syncToken).setDisabled(true);
      text.inputEl.style.fontFamily = 'monospace';
    });

    tokenSetting.addButton((button) =>
      button
        .setButtonText('复制')
        .setTooltip('复制令牌到剪贴板')
        .onClick(async () => {
          await navigator.clipboard.writeText(this.plugin.settings.syncToken);
          new Notice('✅ 令牌已复制');
        }),
    );

    tokenSetting.addButton((button) =>
      button
        .setButtonText('重置')
        .setTooltip('生成新令牌')
        .onClick(async () => {
          this.plugin.settings.syncToken = generateSyncToken();
          await this.save();
          this.display();
          new Notice('🔄 令牌已重置');
        }),
    );
  }

  private renderSync(el: HTMLElement): void {
    new Setting(el)
      .setName('自动识别并编码文档')
      .setDesc('新建或修改 Markdown 后自动识别、分配编码并写入；异常项可右键手动修正')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.automaticRecognition)
          .onChange(async (value) => {
            this.plugin.settings.automaticRecognition = value;
            await this.save();
          }),
      );

    new Setting(el)
      .setName('容器重编码默认联动文档')
      .setDesc('右键「重新编码此容器」时，默认勾选同步重排内部 Markdown 编码与 YAML')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.containerReencodeIncludeDocs ?? true)
          .onChange(async (value) => {
            this.plugin.settings.containerReencodeIncludeDocs = value;
            await this.save();
          }),
      );

    new Setting(el)
      .setName('隐藏系统属性')
      .setDesc('在 Obsidian 属性栏隐藏 _sys_ 和飞书同步字段，保留长编码与短编码显示')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.hideSystemProperties)
          .onChange(async (value) => {
            this.plugin.settings.hideSystemProperties = value;
            await this.save();
            this.plugin.applySystemPropertiesVisibility();
          }),
      );

    this.addSliderSetting(el, {
      name: '废话 / 空文档识别阈值',
      desc: '有效正文少于该字数时，在筛选废话池时自动命中归档',
      min: 15,
      max: 120,
      step: 5,
      value: this.plugin.settings.junkMinEffectiveChars ?? 35,
      format: (v) => `${v} 字`,
      onChange: async (val) => {
        this.plugin.settings.junkMinEffectiveChars = val;
        await this.save();
      },
    });

    this.addPillSetting<FeishuSyncSettings['cacheCleanup']>(el, {
      name: '图片缓存清理周期',
      desc: 'feishu://token 预览图片的本地缓存保留时长',
      value: this.plugin.settings.cacheCleanup,
      options: [
        { id: 'daily', label: '每天' },
        { id: 'weekly', label: '每周' },
        { id: 'monthly', label: '每月' },
        { id: 'never', label: '永不' },
      ],
      onChange: async (value) => {
        this.plugin.settings.cacheCleanup = value;
        await this.save();
      },
    });
  }

  private renderWritingStudio(el: HTMLElement): void {
    this.addPillSetting<NonNullable<FeishuSyncSettings['tocDisplayMode']>>(el, {
      name: '正文 [TOC] 目录组件',
      desc: '将正文 [TOC] 渲染为可切换「目录 / 思维导图」的导航卡，或彻底隐藏占位符',
      value: this.plugin.settings.tocDisplayMode ?? 'outline',
      options: [
        { id: 'outline', label: '目录树' },
        { id: 'mindmap', label: '思维导图' },
        { id: 'hidden', label: '隐藏' },
      ],
      onChange: async (value) => {
        this.plugin.settings.tocDisplayMode = value;
        await this.save();
      },
    });

    new Setting(el)
      .setName('元数据胶囊化卡片')
      .setDesc('在阅读视图将 [!metadata] 卡片渲染为胶囊化布局（不改动笔记源码）')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.enableMetadataPills ?? true)
          .onChange(async (value) => {
            this.plugin.settings.enableMetadataPills = value;
            await this.save();
          }),
      );

    new Setting(el)
      .setName('禅模式简易打字机音效')
      .setDesc('进入禅模式时默认启用机械打字机按键音效（仅音效，不开启 3D 可视化舞台）')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.zenSimpleTypewriterSound ?? true)
          .onChange(async (value) => {
            this.plugin.settings.zenSimpleTypewriterSound = value;
            await this.save();
          }),
      );

    const readLocal = (key: string, fallback: number): number => {
      if (typeof localStorage === 'undefined') return fallback;
      const n = Number(localStorage.getItem(key));
      return Number.isFinite(n) && n > 0 ? n : fallback;
    };

    const writeLocal = (key: string, val: string, cssVar?: string): void => {
      if (typeof localStorage !== 'undefined') localStorage.setItem(key, val);
      if (cssVar && typeof document !== 'undefined') {
        document.documentElement.style.setProperty(cssVar, val);
      }
    };

    this.addSliderSetting(el, {
      name: '打字机按键音量',
      desc: '禅模式与 Nocturne 打字机的机械敲击和回车铃音量',
      min: 10,
      max: 150,
      step: 5,
      value: Math.round(readLocal('kf_tw_volume', 0.45) * 100),
      format: (v) => `${v}%`,
      onChange: (val) => {
        writeLocal('kf_tw_volume', String(val / 100));
      },
    });

    this.addSliderSetting(el, {
      name: '默认正文行宽',
      desc: 'Metion 舒适阅读与写作栏宽（与右上角排版胶囊同步）',
      min: 600,
      max: 1120,
      step: 20,
      value: Math.round(readLocal('kf_line_width', 860)),
      format: (v) => `${v}px`,
      onChange: (val) => {
        writeLocal('kf_line_width', String(val), '--kf-line-width');
      },
    });

    this.addSliderSetting(el, {
      name: '禅模式悬浮窗透明度',
      desc: '调整禅模式背景下中央写作卡片的不透明度',
      min: 60,
      max: 100,
      step: 2,
      value: Math.round(readLocal('kf_zen_opacity', 0.96) * 100),
      format: (v) => `${v}%`,
      onChange: (val) => {
        writeLocal('kf_zen_opacity', String(val / 100), '--kf-zen-opacity');
      },
    });
  }

  private renderWiki(el: HTMLElement): void {
    new Setting(el)
      .setName('默认落地目录')
      .setDesc('扩展未指定目录时，飞书文档落地到此目录（相对 Vault 根目录）')
      .addText((text) =>
        text
          .setValue(this.plugin.settings.defaultDir)
          .onChange(async (value) => {
            this.plugin.settings.defaultDir = value;
            await this.save();
          }),
      );

    new Setting(el)
      .setName('待精炼废话池目录')
      .setDesc('右键移入或自动筛选低信息量文档的归档目录')
      .addText((text) =>
        text
          .setPlaceholder('0️⃣输入/🗑️待精炼废话池')
          .setValue(this.plugin.settings.refinePoolDir || '0️⃣输入/🗑️待精炼废话池')
          .onChange(async (value) => {
            this.plugin.settings.refinePoolDir = value.trim() || '0️⃣输入/🗑️待精炼废话池';
            await this.save();
          }),
      );

    new Setting(el)
      .setName('文件夹编码白名单')
      .setDesc('相对 Vault 根目录填写，逗号或换行分隔；自动与手动编码都会跳过这些目录')
      .addTextArea((text) => {
        text
          .setPlaceholder('例如：模板, 归档/原始资料')
          .setValue(this.plugin.settings.folderAutoEncodingWhitelist.join('\n'))
          .onChange(async (value) => {
            this.plugin.settings.folderAutoEncodingWhitelist = normalizeFolderAutoEncodingWhitelist(value);
            await this.save();
          });
        text.inputEl.rows = 3;
        text.inputEl.setAttribute('aria-label', '文件夹编码白名单');
      });

    new Setting(el)
      .setName('知识库 space_id')
      .setDesc('用于从飞书知识库读取目录结构并匹配本地目录')
      .addText((text) =>
        text
          .setValue(this.plugin.settings.spaceId)
          .onChange(async (value) => {
            this.plugin.settings.spaceId = value;
            await this.save();
          }),
      )
      .addButton((button) =>
        button
          .setButtonText('刷新映射')
          .onClick(async () => {
            await refreshMapping(this.app, this.plugin.settings.spaceId);
            new Notice('✅ 映射已刷新');
          }),
      );
  }

  private renderAdvanced(el: HTMLElement): void {
    const details = el.createEl('details', { cls: 'kf-metion-details' });
    details.createEl('summary', {
      text: '展开技术配置与系统日志（正常使用无需修改）',
      cls: 'kf-metion-details-summary',
    });
    const body = details.createDiv({ cls: 'kf-metion-details-body' });

    new Setting(body)
      .setName('本地服务端口')
      .setDesc('浏览器扩展连接 Obsidian 的端口；修改后需重新加载插件')
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.port))
          .onChange(async (value) => {
            const port = Number.parseInt(value, 10);
            if (port > 0 && port < 65536) {
              this.plugin.settings.port = port;
              await this.save();
            }
          }),
      );

    const status = body.createEl('p', {
      cls: 'setting-item-description',
      text: this.plugin.state.larkCliResolved
        ? `当前命令行工具：${this.plugin.state.larkCliVersion} · ${this.plugin.state.larkCliResolved}`
        : '未找到命令行工具（需要 1.0.52 或更高版本）',
    });

    new Setting(body)
      .setName('命令行工具路径')
      .setDesc('留空自动探测；只有自动探测失败时才填写 lark-cli 的绝对路径')
      .addText((text) =>
        text
          .setValue(this.plugin.settings.larkCliPath)
          .setPlaceholder('自动探测')
          .onChange(async (value) => {
            this.plugin.settings.larkCliPath = value;
            await this.save();
          }),
      )
      .addButton((button) =>
        button
          .setButtonText('重新探测')
          .onClick(async () => {
            const result = resolveCli(this.plugin.settings.larkCliPath || undefined);
            if (result) {
              this.plugin.state.larkCliResolved = result.path;
              this.plugin.state.larkCliVersion = result.version;
              status.setText(`✅ ${result.version} @ ${result.path}`);
              new Notice(`✅ 找到 ${result.version}`);
              return;
            }

            this.plugin.state.larkCliResolved = '';
            this.plugin.state.larkCliVersion = '';
            status.setText('❌ 未找到（需 ≥ 1.0.52）');
            new Notice('❌ 未找到 lark-cli（需要 1.0.52 或更高版本）');
          }),
      );

    body.createDiv({
      cls: 'fstb-info-box',
      text: '旧版 Lark Doc 独立视图和写入通道不会启用；升级兼容数据由插件自动处理。',
    });

    const logSection = body.createDiv({ cls: 'fstb-advanced-actions' });
    logSection.createEl('h4', { text: '系统操作与保存日志速览 (save.log / audit.log)' });
    const logContainer = logSection.createEl('pre', { cls: 'fstb-log-preview-box' });
    logContainer.style.maxHeight = '140px';
    logContainer.style.overflow = 'auto';
    logContainer.style.backgroundColor = 'var(--background-secondary)';
    logContainer.style.padding = '8px';
    logContainer.style.fontSize = '11px';
    logContainer.setText('点击下方按钮加载最近日志...');

    const btnRow = logSection.createDiv();
    btnRow.style.display = 'flex';
    btnRow.style.gap = '8px';
    btnRow.style.marginTop = '6px';

    const loadSaveBtn = btnRow.createEl('button', { text: '查看保存日志' });
    loadSaveBtn.onclick = async () => {
      const logs = await captureSaveLogs(this.app.vault.adapter, 20);
      logContainer.setText(logs);
    };

    const loadAuditBtn = btnRow.createEl('button', { text: '查看审计日志' });
    loadAuditBtn.onclick = async () => {
      const logs = await captureAuditLogs(this.app.vault.adapter, 20);
      logContainer.setText(logs);
    };
  }
}
