import { MarkdownView, TFile } from 'obsidian';
import { RangeSetBuilder } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import type FeishuSyncPlugin from './main.js';

export interface HeadingEntry {
  level: number;
  text: string;
  line: number;
}

export interface MindmapTreeNode {
  text: string;
  level: number;
  line?: number;
  children: MindmapTreeNode[];
}

export interface LaidOutNode {
  node: MindmapTreeNode;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
  parent?: LaidOutNode;
}

/** 从 Markdown 正文提取标题（自动跳过 YAML Frontmatter 与代码块，保留精确行号）。 */
export function extractHeadingsFromMarkdown(markdown: string): HeadingEntry[] {
  const lines = markdown.split(/\r?\n/);
  const headings: HeadingEntry[] = [];
  let inFence = false;
  let startLine = 0;

  if (lines[0]?.trim() === '---') {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---') {
        startLine = i + 1;
        break;
      }
    }
  }

  for (let i = startLine; i < lines.length; i++) {
    const cleanLine = lines[i].replace(/^\s*(?:>\s*)+/, '');
    if (/^\s*(?:```|~~~)/.test(cleanLine)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = cleanLine.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (!match) continue;
    const text = match[2]
      .replace(/\[\[([^|\]]+\|)?([^\]]+)\]\]/g, '$2')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[*_`~]/g, '')
      .trim();
    if (text) {
      headings.push({ level: match[1].length, text, line: i });
    }
  }
  return headings;
}

/** 将扁平标题序列构造成嵌套层级树。 */
export function buildHeadingTree(rootTitle: string, headings: HeadingEntry[]): MindmapTreeNode {
  const root: MindmapTreeNode = {
    text: rootTitle || '文档导图',
    level: 0,
    children: [],
  };
  const stack: MindmapTreeNode[] = [root];

  for (const item of headings) {
    const node: MindmapTreeNode = {
      text: item.text,
      level: item.level,
      line: item.line,
      children: [],
    };
    while (stack.length > 1 && stack[stack.length - 1].level >= item.level) {
      stack.pop();
    }
    stack[stack.length - 1].children.push(node);
    stack.push(node);
  }
  return root;
}

function measureNodeWidth(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 127 ? 10.5 : 6;
  }
  return Math.min(165, Math.max(58, Math.round(units + 16)));
}

function truncateLabel(text: string, maxChars = 14): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

/** 为横向思维导图计算所有节点的无重叠坐标。 */
export function layoutMindmapTree(root: MindmapTreeNode): {
  nodes: LaidOutNode[];
  width: number;
  height: number;
} {
  const NODE_H = 22;
  const ROW_GAP = 6;
  const COL_GAP = 24;
  const PAD_X = 10;
  const PAD_Y = 10;

  const nodes: LaidOutNode[] = [];
  const depthWidths = new Map<number, number>();

  function measureDepthWidths(node: MindmapTreeNode, depth: number): void {
    const w = measureNodeWidth(truncateLabel(node.text));
    depthWidths.set(depth, Math.max(depthWidths.get(depth) ?? 0, w));
    for (const child of node.children) {
      measureDepthWidths(child, depth + 1);
    }
  }
  measureDepthWidths(root, 0);

  const depthX = new Map<number, number>();
  let cursorX = PAD_X;
  const maxDepth = Math.max(0, ...depthWidths.keys());
  for (let d = 0; d <= maxDepth; d++) {
    depthX.set(d, cursorX);
    cursorX += (depthWidths.get(d) ?? 100) + COL_GAP;
  }

  let nextLeafY = PAD_Y;
  function place(node: MindmapTreeNode, depth: number, parent?: LaidOutNode): LaidOutNode {
    const width = measureNodeWidth(truncateLabel(node.text));
    const x = depthX.get(depth) ?? PAD_X;
    const laid: LaidOutNode = {
      node,
      x,
      y: 0,
      width,
      height: NODE_H,
      depth,
      parent,
    };
    nodes.push(laid);

    if (node.children.length === 0) {
      laid.y = nextLeafY;
      nextLeafY += NODE_H + ROW_GAP;
    } else {
      const placedChildren = node.children.map((child) => place(child, depth + 1, laid));
      const firstY = placedChildren[0].y;
      const lastY = placedChildren[placedChildren.length - 1].y;
      laid.y = Math.round((firstY + lastY) / 2);
    }
    return laid;
  }

  place(root, 0);
  const totalWidth = Math.max(360, cursorX - COL_GAP + PAD_X);
  const totalHeight = Math.max(120, nextLeafY - ROW_GAP + PAD_Y);
  return { nodes, width: totalWidth, height: totalHeight };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 生成适配 Obsidian 明暗主题的交互式横向思维导图 SVG。 */
export function renderMindmapSvg(root: MindmapTreeNode): string {
  const { nodes, width, height } = layoutMindmapTree(root);
  const parts: string[] = [
    `<svg class="kf-toc-mindmap-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">`,
  ];

  // 连接线
  for (const item of nodes) {
    if (!item.parent) continue;
    const x1 = item.parent.x + item.parent.width;
    const y1 = item.parent.y + item.parent.height / 2;
    const x2 = item.x;
    const y2 = item.y + item.height / 2;
    const cx = Math.round((x1 + x2) / 2);
    parts.push(
      `<path class="kf-toc-mm-edge" d="M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}" fill="none" />`,
    );
  }

  // 节点胶囊
  for (const item of nodes) {
    const label = escapeXml(truncateLabel(item.node.text));
    const fullTitle = escapeXml(item.node.text);
    const lineAttr = typeof item.node.line === 'number' ? ` data-line="${item.node.line}"` : '';
    const levelClass = item.depth === 0 ? 'kf-toc-mm-root' : `kf-toc-mm-l${Math.min(item.node.level, 4)}`;
    parts.push(
      `<g class="kf-toc-mm-node ${levelClass}" data-heading="${fullTitle}"${lineAttr}>`
      + `<title>${fullTitle}</title>`
      + `<rect x="${item.x}" y="${item.y}" width="${item.width}" height="${item.height}" rx="5" ry="5" />`
      + `<text x="${item.x + 8}" y="${item.y + 15}">${label}</text>`
      + `</g>`,
    );
  }

  parts.push('</svg>');
  return parts.join('');
}

async function resolveFileHeadings(plugin: FeishuSyncPlugin, sourcePath: string): Promise<{
  title: string;
  headings: HeadingEntry[];
}> {
  const file = plugin.app.vault.getAbstractFileByPath(sourcePath);
  if (!(file instanceof TFile)) {
    return { title: sourcePath.split('/').pop()?.replace(/\.md$/i, '') ?? '文档导图', headings: [] };
  }
  const cache = plugin.app.metadataCache.getFileCache(file);
  const title = (typeof cache?.frontmatter?.title === 'string' && cache.frontmatter.title.trim())
    ? cache.frontmatter.title.trim()
    : file.basename.replace(/^[SXLZQJD]\d{2,}(?:\.[a-z]\d+)*\s*·\s*/i, '').trim() || file.basename;

  const content = await plugin.app.vault.cachedRead(file);
  const extracted = extractHeadingsFromMarkdown(content);
  if (extracted.length > 0) {
    return { title, headings: extracted };
  }
  if (cache?.headings && cache.headings.length > 0) {
    return {
      title,
      headings: cache.headings
        .map((h) => ({ level: h.level, text: h.heading.trim(), line: h.position.start.line }))
        .filter((h) => h.text),
    };
  }
  return { title, headings: [] };
}

function navigateToHeading(
  plugin: FeishuSyncPlugin,
  sourcePath: string,
  headingText: string,
  line?: number,
): void {
  const normalizedTarget = headingText.replace(/\s+/g, ' ').trim();
  const leaves = plugin.app.workspace.getLeavesOfType('markdown');
  const matchingLeaf = leaves.find((leaf) => {
    const view = leaf.view;
    return view instanceof MarkdownView && view.file?.path === sourcePath;
  });
  const activeView = plugin.app.workspace.getActiveViewOfType(MarkdownView);
  const view = (activeView?.file?.path === sourcePath ? activeView : matchingLeaf?.view) as MarkdownView | undefined;

  if (view) {
    const container = view.previewMode?.containerEl;
    const headingEls = container?.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6');
    if (headingEls) {
      for (const el of Array.from(headingEls)) {
        const text = (el.dataset.heading || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (text === normalizedTarget) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
      }
    }
    if (typeof line === 'number') {
      const preview = view.previewMode as unknown as {
        applyScroll?: (line: number) => void;
        renderer?: { applyScroll?: (line: number) => void };
      };
      if (typeof preview?.applyScroll === 'function') {
        preview.applyScroll(line);
        return;
      }
      if (typeof preview?.renderer?.applyScroll === 'function') {
        preview.renderer.applyScroll(line);
        return;
      }
      view.setEphemeralState({ line });
      return;
    }
  }

  const file = plugin.app.vault.getAbstractFileByPath(sourcePath);
  if (file instanceof TFile) {
    void plugin.app.workspace.getLeaf(false).openFile(file, {
      eState: typeof line === 'number' ? { line } : { subpath: `#${headingText}` },
    });
  }
}

function createTocCardElement(
  plugin: FeishuSyncPlugin,
  title: string,
  headings: HeadingEntry[],
  onNavigate: (headingText: string, line?: number) => void,
): HTMLElement {
  const mode = plugin.settings.tocDisplayMode ?? 'outline';
  const minLevel = Math.min(...headings.map((h) => h.level));
  const tree = buildHeadingTree(title, headings);

  const card = document.createElement('div');
  card.className = 'kf-toc-card';

  let activeTab: 'outline' | 'mindmap' = mode === 'mindmap' ? 'mindmap' : 'outline';
  let collapsed = false;

  const header = document.createElement('div');
  header.className = 'kf-toc-header';

  const left = document.createElement('div');
  left.className = 'kf-toc-title-group';
  const titleSpan = document.createElement('span');
  titleSpan.className = 'kf-toc-title';
  titleSpan.textContent = '目录导航';
  const countBadge = document.createElement('span');
  countBadge.className = 'kf-toc-count';
  countBadge.textContent = String(headings.length);
  left.append(titleSpan, countBadge);

  const controls = document.createElement('div');
  controls.className = 'kf-toc-controls';

  const tabOutline = document.createElement('button');
  tabOutline.type = 'button';
  tabOutline.className = 'kf-toc-tab';
  tabOutline.textContent = '目录';

  const tabMindmap = document.createElement('button');
  tabMindmap.type = 'button';
  tabMindmap.className = 'kf-toc-tab';
  tabMindmap.textContent = '思维导图';

  const toggleCollapse = document.createElement('button');
  toggleCollapse.type = 'button';
  toggleCollapse.className = 'kf-toc-collapse';
  toggleCollapse.setAttribute('aria-label', '折叠或展开目录');

  controls.append(tabOutline, tabMindmap, toggleCollapse);
  header.append(left, controls);

  const body = document.createElement('div');
  body.className = 'kf-toc-body';

  const renderBody = (): void => {
    tabOutline.classList.toggle('is-active', activeTab === 'outline');
    tabMindmap.classList.toggle('is-active', activeTab === 'mindmap');
    toggleCollapse.textContent = collapsed ? '▸' : '▾';
    body.style.display = collapsed ? 'none' : '';
    if (collapsed) return;

    body.replaceChildren();
    if (activeTab === 'outline') {
      const list = document.createElement('div');
      list.className = 'kf-toc-outline';
      for (const h of headings) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'kf-toc-outline-item';
        row.style.paddingLeft = `${10 + (h.level - minLevel) * 16}px`;
        row.textContent = h.text;
        row.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          onNavigate(h.text, h.line);
        });
        list.appendChild(row);
      }
      body.appendChild(list);
    } else {
      const wrap = document.createElement('div');
      wrap.className = 'kf-toc-mindmap';
      wrap.innerHTML = renderMindmapSvg(tree);
      wrap.querySelectorAll<SVGGElement>('.kf-toc-mm-node').forEach((nodeEl) => {
        const targetHeading = nodeEl.dataset.heading;
        if (!targetHeading || nodeEl.classList.contains('kf-toc-mm-root')) return;
        const rawLine = nodeEl.dataset.line;
        const line = rawLine !== undefined ? Number(rawLine) : undefined;
        nodeEl.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          onNavigate(targetHeading, Number.isFinite(line) ? line : undefined);
        });
      });
      body.appendChild(wrap);
    }
  };

  tabOutline.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    activeTab = 'outline';
    collapsed = false;
    renderBody();
  });
  tabMindmap.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    activeTab = 'mindmap';
    collapsed = false;
    renderBody();
  });
  toggleCollapse.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    collapsed = !collapsed;
    renderBody();
  });

  card.append(header, body);
  renderBody();
  return card;
}

class TocMindmapWidget extends WidgetType {
  constructor(
    private readonly plugin: FeishuSyncPlugin,
    private readonly title: string,
    private readonly headings: HeadingEntry[],
    private readonly signature: string,
  ) {
    super();
  }

  eq(other: TocMindmapWidget): boolean {
    return other.signature === this.signature;
  }

  toDOM(view: EditorView): HTMLElement {
    return createTocCardElement(this.plugin, this.title, this.headings, (_heading, line) => {
      if (typeof line !== 'number') return;
      const lineNumber = Math.min(view.state.doc.lines, Math.max(1, line + 1));
      const pos = view.state.doc.line(lineNumber).from;
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 24 }),
      });
    });
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function createLivePreviewTocExtension(plugin: FeishuSyncPlugin) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }

      update(update: ViewUpdate): void {
        if (update.docChanged || update.selectionSet || update.viewportChanged) {
          this.decorations = this.build(update.view);
        }
      }

      build(view: EditorView): DecorationSet {
        if (!view.dom.closest('.is-live-preview')) {
          return Decoration.none;
        }
        const doc = view.state.doc;
        const selection = view.state.selection.main;
        const cursorFromLine = doc.lineAt(selection.from).number;
        const cursorToLine = doc.lineAt(selection.to).number;
        const text = doc.toString();
        const headings = extractHeadingsFromMarkdown(text);
        const mode = plugin.settings.tocDisplayMode ?? 'outline';
        const builder = new RangeSetBuilder<Decoration>();

        for (let lineNo = 1; lineNo <= doc.lines; lineNo++) {
          if (lineNo >= cursorFromLine && lineNo <= cursorToLine) continue;
          const line = doc.line(lineNo);
          const trimmed = line.text.trim();
          if (trimmed === '[Related]') {
            builder.add(line.from, line.from, Decoration.line({ class: 'kf-cm-hidden-line' }));
          } else if (trimmed === '[TOC]') {
            if (mode === 'hidden' || headings.length === 0) {
              builder.add(line.from, line.from, Decoration.line({ class: 'kf-cm-hidden-line' }));
            } else {
              const title = plugin.app.workspace.getActiveFile()?.basename
                .replace(/^[SXLZQJD]\d{2,}(?:\.[a-z]\d+)*\s*·\s*/i, '').trim() || '文档导图';
              const sig = `${mode}:${headings.map((h) => `${h.level}:${h.text}`).join('|')}`;
              builder.add(
                line.from,
                line.to,
                Decoration.replace({
                  widget: new TocMindmapWidget(plugin, title, headings, sig),
                }),
              );
            }
          }
        }
        return builder.finish();
      }
    },
    {
      decorations: (value) => value.decorations,
    },
  );
}

function hideTocElement(p: HTMLElement): void {
  p.classList.add('kf-toc-hidden');
  const wrapper = p.closest('.el-p');
  if (wrapper && wrapper.textContent?.trim() === p.textContent?.trim()) {
    wrapper.classList.add('kf-toc-hidden');
  }
}

export function registerTocMindmap(plugin: FeishuSyncPlugin): void {
  plugin.registerEditorExtension(createLivePreviewTocExtension(plugin));

  plugin.registerMarkdownPostProcessor(async (el, ctx) => {
    const paragraphs = el.matches('p')
      ? [el as HTMLParagraphElement]
      : Array.from(el.querySelectorAll<HTMLParagraphElement>('p'));

    for (const p of paragraphs) {
      if (p.textContent?.trim() === '[Related]') {
        hideTocElement(p);
      }
    }
    const tocParagraphs = paragraphs.filter((p) => p.textContent?.trim() === '[TOC]');
    if (tocParagraphs.length === 0) return;

    const mode = plugin.settings.tocDisplayMode ?? 'outline';
    if (mode === 'hidden') {
      for (const p of tocParagraphs) {
        hideTocElement(p);
      }
      return;
    }

    const { title, headings } = await resolveFileHeadings(plugin, ctx.sourcePath);
    if (headings.length === 0) {
      for (const p of tocParagraphs) {
        hideTocElement(p);
      }
      return;
    }

    for (const p of tocParagraphs) {
      const card = createTocCardElement(plugin, title, headings, (headingText, line) => {
        navigateToHeading(plugin, ctx.sourcePath, headingText, line);
      });
      p.replaceWith(card);
    }
  });
}
