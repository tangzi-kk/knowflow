import { Notice, TFile } from 'obsidian';
import { TAG_NAMES, type Tag } from '@sync/shared';
import type FeishuSyncPlugin from './main.js';

export interface MetadataPillViewModel {
  longCode: string;
  date: string;
  statusText: string;
  isValidStatus: boolean;
  people: string[];
  keywords: string[];
  shortPath: string;
  cleanPath: string;
  tagLabel: string;
  ratingLabel: string;
}

const INVALID_STATUS_RE = /(?:无效|停用|已归档|废弃|删除|草稿|失败|失效)/;

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : String(value ?? '').trim();
}

function asStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => asString(item)).filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) {
    return value
      .split(/[、,，\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

/** 剥离路径末尾文件名或编码前缀，只保留人类可读的目录路径。 */
export function stripEncodingFromPath(rawPath: string): string {
  const normalized = rawPath.trim().replace(/^\/+|\/+$/g, '');
  if (!normalized) return '';
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length <= 1) {
    return normalized
      .replace(/^[SXLZQJD]\d{2,}(?:\.[a-z]\d+(?:[a-z]\d+)*)?\s*·\s*/i, '')
      .replace(/^\d{2}_\d{4}_[SXLZQJD]_\d{2}_[a-z]\d+(?:[a-z]\d+)*\s*/i, '');
  }
  // 去掉最后一段文档文件名，并剥离目录段中的编码前缀
  return segments
    .slice(0, -1)
    .map((seg) => seg.replace(/^[SXLZQJD]\d{2,}(?:\s*[·.]\s*[a-z]\d+(?:[a-z]\d+)*)?\s*·\s*/i, ''))
    .join(' / ');
}

const TAG_PILL_LABELS: Record<Tag, string> = {
  S: '📥 S · 收集',
  X: '🎯 X · 项目',
  L: '🌳 L · 领域',
  Z: '📚 Z · 资源',
  Q: '💡 Q · 灵感',
  J: '🛠️ J · 技能',
  D: '🪧 D · 导引',
};

function formatTagPill(rawTag: unknown): string {
  const text = asString(rawTag);
  if (!text) return '';
  const letterMatch = text.match(/([SXLZQJD])(?=$|_|\s)/i);
  if (letterMatch) {
    const code = letterMatch[1].toUpperCase() as Tag;
    if (code in TAG_PILL_LABELS) {
      return TAG_PILL_LABELS[code];
    }
    if (code in TAG_NAMES) {
      return `${TAG_NAMES[code]} (${code})`;
    }
  }
  return text.replace(/^#/, '');
}

/** 从 Frontmatter 构造符合用户自定义六区布局的胶囊视图数据（不展示短编码）。 */
export function buildMetadataPillModel(
  frontmatter: Record<string, unknown> | undefined,
  fallbackPath = '',
): MetadataPillViewModel {
  const fm = frontmatter ?? {};
  const longCode = asString(fm.编码);
  const date = asString(fm.日期);
  const statusText = asString(fm.状态) || '有效';
  const isValidStatus = !INVALID_STATUS_RE.test(statusText);
  const people = asStringList(fm.关联人物).map((p) => (p.startsWith('@') ? p : `@${p}`));
  const keywords = asStringList(fm.关键词).map((k) => (k.startsWith('#') ? k : `#${k}`));
  const rawSource = asString(fm.输入) || asString(fm.来源) || fallbackPath;
  const cleanPath = stripEncodingFromPath(rawSource);
  const pathParts = cleanPath.split(' / ').filter(Boolean);
  const shortPath = pathParts.length > 0 ? pathParts[pathParts.length - 1] : cleanPath;
  const tagLabel = formatTagPill(fm.标签);

  const ratingDisplay = asString(fm.评分_显示).replace(/^#/, '');
  const ratingScore = asString(fm.评分);
  const ratingLabel = ratingDisplay || (ratingScore ? `🌟 ${ratingScore}` : '');

  return {
    longCode,
    date,
    statusText,
    isValidStatus,
    people,
    keywords,
    shortPath,
    cleanPath,
    tagLabel,
    ratingLabel,
  };
}

function openObsidianSearchQuery(plugin: FeishuSyncPlugin, query: string, fallbackCopy?: string): void {
  const internalPlugins = (plugin.app as unknown as {
    internalPlugins?: {
      getPluginById?: (id: string) => {
        instance?: { openGlobalSearch?: (q: string) => void };
      };
    };
  }).internalPlugins;
  const searchPlugin = internalPlugins?.getPluginById?.('global-search')?.instance;
  if (typeof searchPlugin?.openGlobalSearch === 'function') {
    searchPlugin.openGlobalSearch(query);
    return;
  }
  if (fallbackCopy) {
    void navigator.clipboard?.writeText(fallbackCopy).then(() => {
      new Notice(`已复制：${fallbackCopy}`);
    });
  }
}

function openObsidianTagSearch(plugin: FeishuSyncPlugin, rawTag: string): void {
  const cleanTag = rawTag.trim().replace(/^#/, '');
  if (!cleanTag) return;
  openObsidianSearchQuery(plugin, `tag:#${cleanTag}`, `#${cleanTag}`);
}

function createClickableTagPill(
  plugin: FeishuSyncPlugin,
  displayText: string,
  searchTag: string,
  className: string,
): HTMLAnchorElement {
  const cleanSearch = searchTag.trim().replace(/^#/, '');
  const a = document.createElement('a');
  a.className = `tag kf-pill ${className} is-clickable`;
  a.href = `#${cleanSearch}`;
  a.textContent = displayText;
  a.title = `点击在 Obsidian 中检索标签 #${cleanSearch}`;
  a.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openObsidianTagSearch(plugin, cleanSearch);
  });
  return a;
}

function createPill(text: string, className = ''): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = className ? `kf-pill ${className}` : 'kf-pill';
  span.textContent = text;
  return span;
}

function renderMetadataPillCard(
  plugin: FeishuSyncPlugin,
  model: MetadataPillViewModel,
  rawTagValue: string,
  rawRatingScore: string,
): HTMLElement {
  const card = document.createElement('div');
  card.className = 'kf-meta-pill-card';

  // 第一行：左上角(长编码) | 正中央(日期) | 右上角(状态点 + @协同人)
  const top = document.createElement('div');
  top.className = 'kf-meta-top';

  const topLeft = document.createElement('div');
  topLeft.className = 'kf-top-left';
  if (model.longCode) {
    const codePill = createPill(model.longCode, 'is-mono is-copyable');
    codePill.title = `点击复制长编码；Cmd/Ctrl+点击检索 ${model.longCode}`;
    codePill.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.metaKey || event.ctrlKey) {
        openObsidianSearchQuery(plugin, `["编码":"${model.longCode}"]`, model.longCode);
        return;
      }
      void navigator.clipboard?.writeText(model.longCode).then(() => {
        new Notice(`已复制长编码：${model.longCode}`);
      });
    });
    topLeft.appendChild(codePill);
  }

  const topCenter = document.createElement('div');
  topCenter.className = 'kf-top-center';
  if (model.date) {
    const dateEl = createPill(model.date, 'is-date is-clickable');
    dateEl.title = `点击检索同日文档：${model.date}`;
    dateEl.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openObsidianSearchQuery(plugin, `["日期":"${model.date}"]`, model.date);
    });
    topCenter.appendChild(dateEl);
  }

  const topRight = document.createElement('div');
  topRight.className = 'kf-top-right';
  const dot = document.createElement('span');
  dot.className = model.isValidStatus ? 'kf-status-dot' : 'kf-status-dot is-invalid';
  dot.title = `状态：${model.statusText}（点击检索同状态文档）`;
  dot.style.cursor = 'pointer';
  dot.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openObsidianSearchQuery(plugin, `["状态":"${model.statusText}"]`, model.statusText);
  });
  topRight.appendChild(dot);
  for (const person of model.people) {
    const personPill = createPill(person, 'is-clickable');
    personPill.title = `点击检索 ${person} 关联文档`;
    personPill.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openObsidianSearchQuery(plugin, `["关联人物":"${person}"]`, person);
    });
    topRight.appendChild(personPill);
  }

  top.append(topLeft, topCenter, topRight);
  card.appendChild(top);

  // 中间行：关键词胶囊（可点击调用 Obsidian 标签检索）
  if (model.keywords.length > 0) {
    const mid = document.createElement('div');
    mid.className = 'kf-meta-mid';
    for (const kw of model.keywords) {
      mid.appendChild(createClickableTagPill(plugin, kw, kw, 'is-blue'));
    }
    card.appendChild(mid);
  }

  // 分隔线 + 底栏：左下角(路径，不显示编码) | 右下角(标签 + 评分)
  const divider = document.createElement('div');
  divider.className = 'kf-meta-divider';
  card.appendChild(divider);

  const footer = document.createElement('div');
  footer.className = 'kf-meta-footer';

  const bottomLeft = document.createElement('div');
  bottomLeft.className = 'kf-bottom-left';
  if (model.cleanPath) {
    const pathBtn = document.createElement('button');
    pathBtn.type = 'button';
    pathBtn.className = 'kf-meta-path-btn';
    pathBtn.textContent = `📂 ${model.shortPath || model.cleanPath}`;

    const popover = document.createElement('div');
    popover.className = 'kf-path-popover kf-path-portal';
    const parts = model.cleanPath.split(' / ').filter(Boolean);
    parts.forEach((part, index) => {
      if (index > 0) {
        const sep = document.createElement('span');
        sep.className = 'kf-crumb-sep';
        sep.textContent = '›';
        popover.appendChild(sep);
      }
      const crumb = document.createElement(index === parts.length - 1 ? 'strong' : 'span');
      crumb.textContent = part;
      popover.appendChild(crumb);
    });

    let pinned = false;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;

    const showPopover = (): void => {
      if (hideTimer) clearTimeout(hideTimer);
      const rect = pathBtn.getBoundingClientRect();
      if (!popover.isConnected) document.body.appendChild(popover);
      popover.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - 320))}px`;
      popover.style.top = `${rect.bottom + 6}px`;
      popover.classList.add('is-visible');
    };

    const hidePopover = (force = false): void => {
      if (pinned && !force) return;
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        if (!pathBtn.isConnected || force || !pinned) {
          popover.classList.remove('is-visible');
          popover.remove();
        }
      }, force ? 0 : 120);
    };

    pathBtn.addEventListener('mouseenter', () => showPopover());
    pathBtn.addEventListener('mouseleave', () => hidePopover());
    popover.addEventListener('mouseenter', () => {
      if (hideTimer) clearTimeout(hideTimer);
    });
    popover.addEventListener('mouseleave', () => hidePopover());

    pathBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      pinned = !pinned;
      if (pinned) {
        showPopover();
      } else {
        hidePopover(true);
      }
      void navigator.clipboard?.writeText(model.cleanPath).then(() => {
        new Notice(`已复制路径：${model.cleanPath}`);
      });
    });

    document.addEventListener('click', (event) => {
      if (pinned && !pathBtn.contains(event.target as Node) && !popover.contains(event.target as Node)) {
        pinned = false;
        hidePopover(true);
      }
    });

    bottomLeft.appendChild(pathBtn);
  }

  const bottomRight = document.createElement('div');
  bottomRight.className = 'kf-bottom-right';
  if (model.tagLabel) {
    bottomRight.appendChild(
      createClickableTagPill(plugin, model.tagLabel, rawTagValue || model.tagLabel, 'is-purple'),
    );
  }
  if (model.ratingLabel) {
    const ratingPill = createPill(model.ratingLabel, 'is-amber is-clickable');
    ratingPill.title = `点击检索同评分文档：${model.ratingLabel}`;
    ratingPill.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const query = rawRatingScore
        ? `["评分":${rawRatingScore}]`
        : `tag:#${model.ratingLabel.replace(/^#/, '')}`;
      openObsidianSearchQuery(plugin, query, model.ratingLabel);
    });
    bottomRight.appendChild(ratingPill);
  }

  footer.append(bottomLeft, bottomRight);
  card.appendChild(footer);

  return card;
}

export function registerMetadataPills(plugin: FeishuSyncPlugin): void {
  plugin.registerMarkdownPostProcessor((el, ctx) => {
    if (plugin.settings.enableMetadataPills === false) return;
    const callouts = Array.from(el.querySelectorAll<HTMLElement>('.callout[data-callout="metadata"]'));
    if (callouts.length === 0) return;

    const file = plugin.app.vault.getAbstractFileByPath(ctx.sourcePath);
    const cache = file instanceof TFile ? plugin.app.metadataCache.getFileCache(file) : null;
    if (!cache?.frontmatter) return;

    const model = buildMetadataPillModel(cache.frontmatter, ctx.sourcePath);
    if (!model.longCode && !model.tagLabel && model.keywords.length === 0) return;

    const rawTagValue = asString(cache.frontmatter.标签);
    const rawRatingScore = asString(cache.frontmatter.评分);
    for (const callout of callouts) {
      callout.replaceWith(renderMetadataPillCard(plugin, model, rawTagValue, rawRatingScore));
    }
  });
}
