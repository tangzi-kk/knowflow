import { Menu, Notice, TFile } from 'obsidian';
import { TAG_NAMES, type Tag } from '@sync/shared';
import type FeishuSyncPlugin from './main.js';
import { openClearEncodingPanel, openTagAssignmentPanel, isProtectedPath } from './encodingUi.js';

export type StatusTone = 'blue' | 'amber' | 'purple' | 'green' | 'red';

export interface StatusVisual {
  tone: StatusTone;
  label: string;
  desc: string;
}

export interface MetadataPillViewModel {
  longCode: string;
  date: string;
  statusText: string;
  statusVisual: StatusVisual;
  isValidStatus: boolean;
  people: string[];
  keywords: string[];
  shortPath: string;
  cleanPath: string;
  tagLabel: string;
  ratingLabel: string;
}

export const STATUS_OPTIONS: Array<{ value: string; icon: string; tone: StatusTone; desc: string }> = [
  { value: '收集', icon: '🔵', tone: 'blue', desc: '新采集、待筛选' },
  { value: '整理中', icon: '🟡', tone: 'amber', desc: '加工整理中' },
  { value: '已消化', icon: '🟣', tone: 'purple', desc: '已吸收沉淀' },
  { value: '应用中', icon: '🟢', tone: 'green', desc: '现行使用中' },
  { value: '有效', icon: '🟢', tone: 'green', desc: '现行有效规范' },
  { value: '已归档', icon: '🔴', tone: 'red', desc: '已归档/停用' },
];

export const TEAM_PARTNERS: Array<{ name: string; role: string }> = [
  { name: '@时伴', role: '总调度与时间记录' },
  { name: '@知伴', role: '知识管理与归档' },
  { name: '@码伴', role: '代码工程与调试' },
  { name: '@谋伴', role: '目标规划与复盘' },
  { name: '@财伴', role: '财务与资产核算' },
  { name: '@创伴', role: '内容创作与文案' },
  { name: '@运伴', role: '运营增长与分析' },
  { name: '@效伴', role: '效率与系统自动化' },
];

const INVALID_STATUS_RE = /(?:无效|停用|已归档|废弃|删除|草稿|失败|失效)/;

export function resolveStatusVisual(statusText: string): StatusVisual {
  const s = statusText.trim() || '有效';
  const matched = STATUS_OPTIONS.find((opt) => s.includes(opt.value));
  if (matched) {
    return { tone: matched.tone, label: s, desc: matched.desc };
  }
  if (INVALID_STATUS_RE.test(s)) {
    return { tone: 'red', label: s, desc: '已停用或归档' };
  }
  return { tone: 'green', label: s, desc: '正常状态' };
}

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
  const statusVisual = resolveStatusVisual(statusText);
  const isValidStatus = statusVisual.tone !== 'red';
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
    statusVisual,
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
  a.title = `左键检索 #${cleanSearch}；右键移除`;
  a.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openObsidianTagSearch(plugin, cleanSearch);
  });
  return a;
}

function attachMiniRemoveX(
  pill: HTMLElement,
  title: string,
  onRemove: () => void,
): void {
  pill.classList.add('has-remove-x');
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'kf-pill-x';
  x.textContent = '×';
  x.title = title;
  x.setAttribute('aria-label', title);
  x.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    onRemove();
  });
  pill.appendChild(x);
}
function createPill(text: string, className = ''): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = className ? `kf-pill ${className}` : 'kf-pill';
  span.textContent = text;
  return span;
}

function attachInstantTooltip(target: HTMLElement, getText: () => string): void {
  let tip: HTMLDivElement | undefined;
  const show = (): void => {
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'kf-instant-tip';
    }
    tip.textContent = getText();
    if (!tip.isConnected) document.body.appendChild(tip);
    const rect = target.getBoundingClientRect();
    tip.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - 240))}px`;
    tip.style.top = `${rect.bottom + 6}px`;
  };
  const hide = (): void => {
    tip?.remove();
  };
  target.addEventListener('mouseenter', show);
  target.addEventListener('mouseleave', hide);
  target.addEventListener('click', hide);
}

async function updateNoteFrontmatter(
  plugin: FeishuSyncPlugin,
  sourcePath: string,
  mutator: (fm: Record<string, unknown>) => void,
): Promise<void> {
  const file = plugin.app.vault.getAbstractFileByPath(sourcePath);
  if (!(file instanceof TFile)) return;
  await plugin.app.fileManager.processFrontMatter(file, (fm) => {
    mutator(fm as Record<string, unknown>);
  });
}

function renderMetadataPillCard(
  plugin: FeishuSyncPlugin,
  sourcePath: string,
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
    codePill.title = `左键复制；右键可修改或清除编码`;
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
    codePill.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const menu = new Menu();
      menu.addItem((item) =>
        item.setTitle(`📋 复制长编码（${model.longCode}）`).onClick(() => {
          void navigator.clipboard?.writeText(model.longCode).then(() => {
            new Notice(`已复制长编码：${model.longCode}`);
          });
        }),
      );
      menu.addItem((item) =>
        item
          .setTitle('🔍 检索此编码')
          .onClick(() => openObsidianSearchQuery(plugin, `["编码":"${model.longCode}"]`, model.longCode)),
      );
      menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle('🏷️ 修改标签与编码…')
          .onClick(() => void openTagAssignmentPanel(plugin, [sourcePath], 'file')),
      );
      menu.addItem((item) =>
        item
          .setTitle('🗑️ 清除编码…')
          .onClick(() => openClearEncodingPanel(plugin, sourcePath)),
      );
      menu.showAtMouseEvent(event);
    });
    attachMiniRemoveX(codePill, '移除编码', () => {
      if (isProtectedPath(sourcePath)) {
        void updateNoteFrontmatter(plugin, sourcePath, (fm) => {
          fm.编码 = '';
          fm.短编码 = '';
        }).then(() => {
          codePill.remove();
          new Notice('已清除 YAML 编码');
        });
      } else {
        openClearEncodingPanel(plugin, sourcePath);
      }
    });
    topLeft.appendChild(codePill);
  }

  const topCenter = document.createElement('div');
  topCenter.className = 'kf-top-center';
  const dateLabel = model.date || '📅 日期';
  const dateEl = createPill(dateLabel, model.date ? 'is-date is-clickable' : 'is-add is-clickable');
  dateEl.title = model.date ? '点击修改日期或检索同日文档' : '点击设置日期';

  const applyNewDate = (nextDate: string): void => {
    const m = nextDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const weekdays = ['#周日', '#周一', '#周二', '#周三', '#周四', '#周五', '#周六'];
    const weekday = m
      ? weekdays[new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay()]
      : '';
    void updateNoteFrontmatter(plugin, sourcePath, (fm) => {
      fm.日期 = nextDate;
      fm.日期索引 = weekday ? [weekday] : [];
    }).then(() => {
      dateEl.textContent = nextDate || '📅 日期';
      dateEl.className = nextDate ? 'kf-pill is-date is-clickable has-remove-x' : 'kf-pill is-add is-clickable';
      new Notice(nextDate ? `日期已更新为：${nextDate}` : '已清除日期');
    });
  };

  dateEl.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const menu = new Menu();
    if (model.date) {
      menu.addItem((item) =>
        item
          .setTitle(`🔍 检索同日文档（${model.date}）`)
          .onClick(() => openObsidianSearchQuery(plugin, `["日期":"${model.date}"]`, model.date)),
      );
      menu.addSeparator();
    }
    menu.addItem((item) =>
      item.setTitle('📅 选择日期…').onClick(() => {
        if (topCenter.querySelector('.kf-inline-date')) return;
        const input = document.createElement('input');
        input.type = 'date';
        input.className = 'kf-inline-date';
        input.value = /^\d{4}-\d{2}-\d{2}$/.test(model.date)
          ? model.date
          : new Date().toISOString().slice(0, 10);
        const finish = (save: boolean): void => {
          const val = input.value.trim();
          input.remove();
          dateEl.style.display = '';
          if (save && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
            applyNewDate(val);
          }
        };
        input.addEventListener('change', () => finish(true));
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') finish(true);
          else if (e.key === 'Escape') finish(false);
        });
        input.addEventListener('blur', () => {
          if (input.isConnected) finish(false);
        });
        dateEl.style.display = 'none';
        topCenter.appendChild(input);
        input.focus();
        (input as unknown as { showPicker?: () => void }).showPicker?.();
      }),
    );
    const today = new Date().toISOString().slice(0, 10);
    menu.addItem((item) =>
      item.setTitle(`📆 设为今天（${today}）`).onClick(() => applyNewDate(today)),
    );
    if (model.date) {
      menu.addSeparator();
      menu.addItem((item) =>
        item.setTitle('🗑️ 清除日期').onClick(() => applyNewDate('')),
      );
    }
    menu.showAtMouseEvent(event);
  });

  if (model.date) {
    attachMiniRemoveX(dateEl, '清除日期', () => applyNewDate(''));
  }
  topCenter.appendChild(dateEl);

  const topRight = document.createElement('div');
  topRight.className = 'kf-top-right';

  // 状态圆点（5 色区分 + 即时悬停提示 + 点击菜单切换）
  const dot = document.createElement('span');
  dot.className = `kf-status-dot is-tone-${model.statusVisual.tone}`;
  attachInstantTooltip(dot, () => `状态：${model.statusVisual.label} · ${model.statusVisual.desc}（点击切换）`);
  dot.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle(`🔍 检索「${model.statusVisual.label}」文档`)
        .onClick(() => openObsidianSearchQuery(plugin, `["状态":"${model.statusVisual.label}"]`, model.statusVisual.label)),
    );
    menu.addSeparator();
    for (const opt of STATUS_OPTIONS) {
      menu.addItem((item) =>
        item
          .setTitle(`${opt.icon} ${opt.value} · ${opt.desc}`)
          .setChecked(model.statusVisual.label === opt.value)
          .onClick(() => {
            void updateNoteFrontmatter(plugin, sourcePath, (fm) => {
              fm.状态 = opt.value;
            }).then(() => {
              new Notice(`状态已更新为：${opt.value}`);
            });
          }),
      );
    }
    menu.showAtMouseEvent(event);
  });
  topRight.appendChild(dot);

  const openPartnerMenu = (event: MouseEvent, focusedPerson?: string): void => {
    const menu = new Menu();
    if (focusedPerson) {
      menu.addItem((item) =>
        item
          .setTitle(`🔍 检索 ${focusedPerson} 关联文档`)
          .onClick(() => openObsidianSearchQuery(plugin, `["关联人物":"${focusedPerson}"]`, focusedPerson)),
      );
      menu.addItem((item) =>
        item
          .setTitle(`📋 复制协同派单指令（${focusedPerson}）`)
          .onClick(() => {
            const docName = sourcePath.split('/').pop()?.replace(/\.md$/i, '') ?? sourcePath;
            const codeHint = model.longCode ? `（${model.longCode}）` : '';
            const cmd = `请 ${focusedPerson} 处理文档 [[${docName}]]${codeHint}`;
            void navigator.clipboard?.writeText(cmd).then(() => {
              new Notice(`已复制协同指令：${cmd}`);
            });
          }),
      );
      menu.addItem((item) =>
        item.setTitle(`🗑️ 移除 ${focusedPerson}`).onClick(() => {
          void updateNoteFrontmatter(plugin, sourcePath, (fm) => {
            const current = asStringList(fm.关联人物).map((p) => (p.startsWith('@') ? p : `@${p}`));
            fm.关联人物 = current.filter((p) => p !== focusedPerson);
          }).then(() => new Notice(`已移除 ${focusedPerson}`));
        }),
      );
      menu.addSeparator();
    }
    for (const partner of TEAM_PARTNERS) {
      const selected = model.people.includes(partner.name);
      menu.addItem((item) =>
        item
          .setTitle(`${partner.name} · ${partner.role}`)
          .setChecked(selected)
          .onClick(() => {
            void updateNoteFrontmatter(plugin, sourcePath, (fm) => {
              const current = asStringList(fm.关联人物).map((p) => (p.startsWith('@') ? p : `@${p}`));
              const next = selected
                ? current.filter((p) => p !== partner.name)
                : [...new Set([...current, partner.name])];
              fm.关联人物 = next;
            }).then(() => {
              new Notice(selected ? `已移除 ${partner.name}` : `已添加 ${partner.name}`);
            });
          }),
      );
    }
    if (model.people.length > 0) {
      menu.addSeparator();
      menu.addItem((item) =>
        item.setTitle('🧹 清空全部协同人').onClick(() => {
          void updateNoteFrontmatter(plugin, sourcePath, (fm) => {
            fm.关联人物 = [];
          }).then(() => new Notice('已清空协同人'));
        }),
      );
    }
    menu.showAtMouseEvent(event);
  };

  for (const person of model.people) {
    const personPill = createPill(person, 'is-clickable');
    const meta = TEAM_PARTNERS.find((p) => p.name === person);
    attachInstantTooltip(personPill, () => (meta ? `${person} · ${meta.role}（点击管理/移除）` : `${person}（点击操作）`));
    personPill.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openPartnerMenu(event, person);
    });
    personPill.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openPartnerMenu(event, person);
    });
    attachMiniRemoveX(personPill, `移除 ${person}`, () => {
      void updateNoteFrontmatter(plugin, sourcePath, (fm) => {
        const current = asStringList(fm.关联人物).map((p) => (p.startsWith('@') ? p : `@${p}`));
        fm.关联人物 = current.filter((p) => p !== person);
      }).then(() => {
        personPill.remove();
        new Notice(`已移除 ${person}`);
      });
    });
    topRight.appendChild(personPill);
  }

  const addPersonBtn = createPill('+@', 'is-add is-clickable');
  addPersonBtn.title = '添加或管理协同伙伴';
  addPersonBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openPartnerMenu(event);
  });
  topRight.appendChild(addPersonBtn);

  top.append(topLeft, topCenter, topRight);
  card.appendChild(top);

  // 中间行：关键词胶囊（左键检索 / 右键移除 / + 新增）
  const mid = document.createElement('div');
  mid.className = 'kf-meta-mid';
  for (const kw of model.keywords) {
    const kwPill = createClickableTagPill(plugin, kw, kw, 'is-blue');
    kwPill.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const menu = new Menu();
      menu.addItem((item) =>
        item.setTitle(`🔍 检索 ${kw}`).onClick(() => openObsidianTagSearch(plugin, kw)),
      );
      menu.addItem((item) =>
        item.setTitle(`🗑️ 移除 ${kw}`).onClick(() => {
          void updateNoteFrontmatter(plugin, sourcePath, (fm) => {
            const target = kw.replace(/^#/, '');
            fm.关键词 = asStringList(fm.关键词).filter((k) => k.replace(/^#/, '') !== target);
          }).then(() => kwPill.remove());
        }),
      );
      if (model.keywords.length > 1) {
        menu.addItem((item) =>
          item.setTitle('🧹 清空全部关键词').onClick(() => {
            void updateNoteFrontmatter(plugin, sourcePath, (fm) => {
              fm.关键词 = [];
            });
          }),
        );
      }
      menu.showAtMouseEvent(event);
    });
    attachMiniRemoveX(kwPill, `移除 ${kw}`, () => {
      void updateNoteFrontmatter(plugin, sourcePath, (fm) => {
        const target = kw.replace(/^#/, '');
        fm.关键词 = asStringList(fm.关键词).filter((k) => k.replace(/^#/, '') !== target);
      }).then(() => {
        kwPill.remove();
        new Notice(`已移除 ${kw}`);
      });
    });
    mid.appendChild(kwPill);
  }

  const addKwBtn = createPill('+ 标签', 'is-add is-clickable');
  addKwBtn.title = '新增关键词标签';
  addKwBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (mid.querySelector('.kf-inline-input')) return;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'kf-inline-input';
    input.placeholder = '输入关键词回车';
    const commit = (): void => {
      const raw = input.value.trim().replace(/^#/, '');
      input.remove();
      addKwBtn.style.display = '';
      if (!raw) return;
      const formatted = `#${raw}`;
      void updateNoteFrontmatter(plugin, sourcePath, (fm) => {
        const list = asStringList(fm.关键词);
        if (!list.some((k) => k.replace(/^#/, '') === raw)) {
          fm.关键词 = [...list, formatted];
        }
      }).then(() => {
        new Notice(`已添加关键词：${formatted}`);
      });
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit();
      } else if (e.key === 'Escape') {
        input.remove();
        addKwBtn.style.display = '';
      }
    });
    input.addEventListener('blur', () => {
      if (input.isConnected) commit();
    });
    addKwBtn.style.display = 'none';
    mid.appendChild(input);
    input.focus();
  });
  mid.appendChild(addKwBtn);
  card.appendChild(mid);

  // 分隔线 + 底栏：左下角(路径，悬停向下浮出完整路径) | 右下角(标签 + 评分)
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
      if (pinned) showPopover();
      else hidePopover(true);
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
    const tagPill = createPill(model.tagLabel, 'is-purple is-clickable');
    tagPill.title = '点击检索或修改标签';
    tagPill.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const menu = new Menu();
      menu.addItem((item) =>
        item
          .setTitle(`🔍 检索「${model.tagLabel}」文档`)
          .onClick(() => openObsidianTagSearch(plugin, rawTagValue || model.tagLabel)),
      );
      menu.addItem((item) =>
        item
          .setTitle('🏷️ 修改标签与编码…')
          .onClick(() => void openTagAssignmentPanel(plugin, [sourcePath], 'file')),
      );
      menu.showAtMouseEvent(event);
    });
    bottomRight.appendChild(tagPill);
  }

  const ratingText = model.ratingLabel || '☆ 评分';
  const ratingPill = createPill(ratingText, model.ratingLabel ? 'is-amber is-clickable' : 'is-add is-clickable');
  ratingPill.title = '点击修改评分或检索同评分文档';
  ratingPill.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const menu = new Menu();
    if (model.ratingLabel) {
      menu.addItem((item) =>
        item
          .setTitle(`🔍 检索同评分文档（${model.ratingLabel}）`)
          .onClick(() => {
            const query = rawRatingScore
              ? `["评分":${rawRatingScore}]`
              : `tag:#${model.ratingLabel.replace(/^#/, '')}`;
            openObsidianSearchQuery(plugin, query, model.ratingLabel);
          }),
      );
      menu.addSeparator();
    }
    for (let score = 1; score <= 5; score++) {
      const stars = '🌟'.repeat(score);
      menu.addItem((item) =>
        item
          .setTitle(`${score} 星  ${stars}`)
          .setChecked(rawRatingScore === String(score))
          .onClick(() => {
            void updateNoteFrontmatter(plugin, sourcePath, (fm) => {
              fm.评分 = score;
              fm.评分_显示 = `#${stars}`;
            }).then(() => {
              new Notice(`评分已更新为：${stars}`);
            });
          }),
      );
    }
    if (model.ratingLabel) {
      menu.addSeparator();
      menu.addItem((item) =>
        item.setTitle('清除评分').onClick(() => {
          void updateNoteFrontmatter(plugin, sourcePath, (fm) => {
            fm.评分 = '';
            fm.评分_显示 = '';
          });
        }),
      );
    }
    menu.showAtMouseEvent(event);
  });
  if (model.ratingLabel) {
    attachMiniRemoveX(ratingPill, '清除评分', () => {
      void updateNoteFrontmatter(plugin, sourcePath, (fm) => {
        fm.评分 = '';
        fm.评分_显示 = '';
      }).then(() => {
        ratingPill.textContent = '☆ 评分';
        ratingPill.className = 'kf-pill is-add is-clickable';
        new Notice('已清除评分');
      });
    });
  }
  bottomRight.appendChild(ratingPill);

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
      callout.replaceWith(renderMetadataPillCard(plugin, ctx.sourcePath, model, rawTagValue, rawRatingScore));
    }
  });
}
