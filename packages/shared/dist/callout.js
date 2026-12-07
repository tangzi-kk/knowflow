/**
 * YAML ↔ 飞书 callout 双向转换。
 *
 * 依据：
 * - `03_飞书文档格式规范与OB映射.md` §三（callout 颜色映射）
 * - `02_YAML字段规范.md` §五（YAML→callout 映射表）
 * - §四（合并信息块设计：所有字段进一个 callout）
 *
 * 已知坑（03 文档 §十 + §3.3）：
 * - emoji 带 U+FE0F variation selector 飞书不认 → 写入前 strip
 * - `~` 被飞书转义成 `\~` → 回读时反转义
 */
import { TAG_NAMES, DOC_INFO_CALLOUT, OB_CALLOUT_TO_FEISHU, FEISHU_BG_TO_OB_CALLOUT, } from './types.js';
// ──────────────── emoji 清洗 ────────────────
/** 移除 emoji 的 U+FE0F variation selector。飞书不认带 VS 的 emoji（03 文档 §3.3）。 */
const VS_RE = /\uFE0F/gu;
export function stripVariationSelectors(s) {
    return s.replace(VS_RE, '');
}
// ──────────────── 波浪号转义 ────────────────
/** 飞书 md 把 `~` 转义成 `\~`，回读时反向。 */
export function unescapeFeishuTilde(s) {
    return s.replace(/\\~/g, '~');
}
/** 写入飞书前反转义（如果用户想用 `~` 删除线）。飞书 md 里 `~~~text~~~` 是删除线。 */
export function escapeFeishuTilde(s) {
    // 不主动转义，保持原样。仅在 overwrite 场景确认需要时手动处理。
    return s;
}
// ──────────────── 标签值格式化 ────────────────
function formatTagValue(tag) {
    if (!tag)
        return '';
    return `${TAG_NAMES[tag]} ${tag}`;
}
function parseTagValue(value) {
    const normalized = stripVariationSelectors(value).trim();
    const direct = normalized.match(/(?:^|\s)([SXLZQJD])(?:\s|$)/);
    const compact = normalized.match(/[SXLZQJD]/);
    const tag = (direct?.[1] ?? compact?.[0]);
    return tag && ['S', 'X', 'L', 'Z', 'Q', 'J', 'D'].includes(tag) ? tag : null;
}
function mapFeishuBgToObType(bgColor) {
    if (!bgColor)
        return 'tip';
    if (FEISHU_BG_TO_OB_CALLOUT[bgColor])
        return FEISHU_BG_TO_OB_CALLOUT[bgColor];
    const normalized = bgColor.replace(/\s+/g, '').toLowerCase();
    const rgbMap = {
        'rgb(255,245,235)': 'tip',
        'rgb(254,212,164)': 'tip',
        'rgba(255,246,122,0.8)': 'tip',
        'rgb(255,240,240)': 'warning',
        'rgb(242,243,245)': 'quote',
        'rgb(240,244,255)': 'info',
        'rgb(240,253,244)': 'success',
    };
    return rgbMap[normalized] ?? 'abstract';
}
function htmlBlockToTextLines(html) {
    const lines = [];
    const blockRe = /<(?:p|li)\b[^>]*>([\s\S]*?)<\/(?:p|li)>/g;
    let m;
    while ((m = blockRe.exec(html)) !== null) {
        const text = htmlToPlainText(m[1]);
        if (text)
            lines.push(...text.split('\n').map(line => line.trim()).filter(Boolean));
    }
    if (lines.length > 0)
        return lines;
    const fallback = htmlToPlainText(html);
    return fallback ? fallback.split('\n').map(line => line.trim()).filter(Boolean) : [];
}
function htmlToPlainText(html) {
    return html
        .replace(/<br\s*\/?>/g, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        // 飞书 Markdown 导出会把 callout 内的强调符号转义成 `\\**`、`\\*`。
        // 回到 Obsidian 前还原，避免同一正文仅因展示层转义而被判定为冲突。
        .replace(/\\([*_~`])/g, '$1')
        .trim();
}
function escapeXmlText(value) {
    return stripVariationSelectors(String(value ?? ''))
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;')
        .replace(/[\r\n]+/g, ' ')
        .trim();
}
function isBlankValue(value) {
    return value === undefined
        || value === null
        || value === ''
        || (Array.isArray(value) && value.length === 0);
}
function displayValue(value, fallback = '未设置') {
    if (isBlankValue(value))
        return fallback;
    if (Array.isArray(value)) {
        const values = value.map(item => String(item).trim()).filter(Boolean);
        return values.length > 0 ? values.join(' · ') : fallback;
    }
    return String(value).trim() || fallback;
}
function xmlListItem(label, value, fallback = '未设置') {
    return `<li><b>${escapeXmlText(label)}</b>：${escapeXmlText(displayValue(value, fallback))}</li>`;
}
function xmlSection(title, fields) {
    return [
        `<p><b>${escapeXmlText(title)}</b></p>`,
        '<ul>',
        ...fields.map(([label, value]) => xmlListItem(label, value)),
        '</ul>',
    ];
}
// ──────────────── OB→飞书：YAML→合并信息 callout XML ────────────────
/**
 * 将 OB 的 YAML 元数据字段渲染为飞书合并信息 callout XML。
 * 依据 `03_格式规范.md` §四（合并进一个 callout 高亮块）。
 *
 * @param meta 知识库元数据
 * @returns callout XML 字符串（含 strip VS）
 */
export function metaToCalloutXml(meta) {
    const score = !isBlankValue(meta.评分_显示) ? meta.评分_显示 : meta.评分;
    const primary = [
        ['标签', isBlankValue(meta.标签) ? undefined : formatTagValue(meta.标签)],
        ['状态', meta.状态],
        ['概述', meta.概述],
        ['关键词', meta.关键词],
        ['输入', meta.输入],
        ['日期', meta.日期],
        ['日期索引', meta.日期索引],
        ['评分', score],
        ['知识库索引', meta.索引_知识库],
        ['颜色索引', meta.索引_颜色],
        ['操作与反馈', meta['索引_操作&反馈']],
        ['块索引', meta.索引_块],
        ['风险索引', meta.索引_风险],
        ['关联项目', meta.关联项目],
        ['关联文档', meta.关联文档],
        ['关联人物', meta.关联人物],
    ];
    const system = [
        ['协议版本', meta.协议版本],
        ['文档ID', meta.文档ID],
        ['编码', meta.编码],
        ['短编码', meta.短编码],
    ];
    const { emoji, ...attrs } = DOC_INFO_CALLOUT;
    const attrStr = Object.entries(attrs)
        .map(([k, v]) => `${k}="${v}"`)
        .join(' ');
    const cleanEmoji = stripVariationSelectors(emoji);
    return [
        `<callout emoji="${cleanEmoji}" ${attrStr}>`,
        ...xmlSection('KnowFlow 元数据', primary),
        ...xmlSection('系统信息', system),
        `</callout>`,
        '',
    ].join('\n');
}
// ──────────────── 飞书→OB：解析合并信息 callout → YAML 字段 ────────────────
/**
 * 从飞书 XML 的头部信息 callout 中解析出 YAML 字段值。
 * 依据 `03_格式规范.md` §四：`<li><b>字段名</b>：值</li>` 格式。
 *
 * @param xml 飞书文档 XML 片段
 * @returns 解析到的元数据字段
 */
export function calloutXmlToMeta(xml) {
    const result = {};
    const calloutRe = /<callout\b[^>]*>[\s\S]*?<\/callout>/g;
    for (const match of xml.matchAll(calloutRe)) {
        const callout = match[0];
        const isMetaCallout = /<p><b>(?:KnowFlow 元数据|文档信息|元数据-精简)<\/b><\/p>/.test(callout)
            || /\*\*(?:KnowFlow 元数据|文档信息|元数据-精简)\*\*/.test(callout);
        if (!isMetaCallout)
            continue;
        const liRe = /<li>\s*<b>([^<]+)<\/b>\s*[：:]\s*([\s\S]*?)<\/li>/g;
        let item;
        let matchedHtml = false;
        while ((item = liRe.exec(callout)) !== null) {
            matchedHtml = true;
            const label = htmlToPlainText(item[1]);
            const value = unescapeFeishuTilde(htmlToPlainText(item[2]));
            applyCalloutField(label, value, result);
        }
        if (!matchedHtml) {
            for (const rawLine of callout.split(/\r?\n/)) {
                const mdMatch = rawLine.trim().match(/^-\s+(?:\*\*([^*\n]+)\*\*|([^：:\n]+))\s*[：:]\s*(.+)$/);
                if (!mdMatch)
                    continue;
                const label = (mdMatch[1] ?? mdMatch[2] ?? '').trim();
                const value = unescapeFeishuTilde(mdMatch[3].trim());
                applyCalloutField(label, value, result);
            }
        }
    }
    return result;
}
function arrayFieldValue(value) {
    if (!value || value === '未设置' || value === '—')
        return [];
    return value.split(/\s*·\s*|\s*[、,，]\s*|\n/).map(item => item.trim()).filter(Boolean);
}
function applyCalloutField(label, value, result) {
    if (!value || value === '未设置' || value === '—')
        return;
    if (label === '标签') {
        const tag = parseTagValue(value);
        if (tag)
            result.标签 = tag;
    }
    else if (label === '协议版本') {
        const version = Number(value);
        if (Number.isInteger(version))
            result.协议版本 = version;
    }
    else if (label === '文档ID') {
        result.文档ID = value;
    }
    else if (label === '编码') {
        result.编码 = value.replace(/^🔢\s*/, '').trim();
    }
    else if (label === '短编码') {
        result.短编码 = value.trim();
    }
    else if (label === '输入') {
        result.输入 = value.replace(/^📥\s*/, '').trim();
    }
    else if (label === '日期') {
        result.日期 = value.replace(/^📅\s*/, '').trim();
    }
    else if (label === '日期索引') {
        result.日期索引 = arrayFieldValue(value);
    }
    else if (label === '关键词') {
        result.关键词 = arrayFieldValue(value);
    }
    else if (label === '概述') {
        result.概述 = value;
    }
    else if (label === '状态') {
        result.状态 = value;
    }
    else if (label === '评分') {
        result.评分_显示 = stripVariationSelectors(value);
        const starCount = (value.match(/🌟/g) || []).length;
        const numeric = value.match(/(?:^|\D)([1-5])(?:\D|$)/)?.[1];
        const score = starCount >= 1 && starCount <= 5 ? starCount : Number(numeric);
        if (score >= 1 && score <= 5)
            result.评分 = score;
    }
    else if (label === '知识库索引' || label === '索引_知识库') {
        result.索引_知识库 = value;
    }
    else if (label === '颜色索引' || label === '索引_颜色') {
        result.索引_颜色 = value;
    }
    else if (label === '操作与反馈' || label === '索引_操作&反馈') {
        result['索引_操作&反馈'] = arrayFieldValue(value);
    }
    else if (label === '块索引' || label === '索引_块') {
        result.索引_块 = arrayFieldValue(value);
    }
    else if (label === '风险索引' || label === '索引_风险') {
        result.索引_风险 = arrayFieldValue(value);
    }
    else if (label === '关联项目') {
        result.关联项目 = arrayFieldValue(value);
    }
    else if (label === '关联文档') {
        result.关联文档 = arrayFieldValue(value);
    }
    else if (label === '关联人物') {
        result.关联人物 = arrayFieldValue(value);
    }
    else if (label === '索引') {
        // 兼容旧版把所有索引合并成一行的格式。
        parseIndexField(value, result);
    }
}
/**
 * 解析索引合并字段 "💰正财 · 🔵工作 · ✅完成 · 🎯具象 · ✅简单 · ❤️健康"
 * 回各索引子字段。
 */
function parseIndexField(value, result) {
    const parts = value.split(/[·\n]/).map(s => s.trim()).filter(Boolean);
    for (const part of parts) {
        const cleaned = stripVariationSelectors(part);
        // 知识库维度
        for (const kw of ['正财', '偏财', '正印', '偏印', '正宫', '伤官']) {
            if (cleaned.includes(kw)) {
                result.索引_知识库 = kw;
                break;
            }
        }
        // 颜色维度
        for (const kw of ['睡眠', '工作', '生活', '娱乐', '社交', '学习', '运动']) {
            if (cleaned.includes(kw)) {
                result.索引_颜色 = cleaned;
                break;
            }
        }
        // 操作维度
        for (const kw of ['想法', '规划', '执行', '受挫', '克服', '初稿', '审核', '修改', '完成', '复盘']) {
            if (cleaned.includes(kw)) {
                result['索引_操作&反馈'] = result['索引_操作&反馈'] ?? [];
                if (!result['索引_操作&反馈'].includes(kw))
                    result['索引_操作&反馈'].push(kw);
                break;
            }
        }
        // 块维度（多选）
        for (const kw of ['抽象', '具象', '简单', '困难']) {
            if (cleaned.includes(kw) && kw !== cleaned) {
                result.索引_块 = result.索引_块 ?? [];
                if (!result.索引_块.includes(kw))
                    result.索引_块.push(kw);
            }
        }
        // 风险维度（多选）
        for (const kw of ['行为', '管理', '健康', '知识', '社交', '家庭', '社会', '意外']) {
            if (cleaned.includes(kw) && kw !== cleaned) {
                result.索引_风险 = result.索引_风险 ?? [];
                if (!result.索引_风险.includes(kw))
                    result.索引_风险.push(kw);
            }
        }
    }
}
// ──────────────── 正文 callout 双向转换 ────────────────
/**
 * 飞书正文 callout XML → OB `> [!type]` callout。
 * 依据 `03_格式规范.md` §3.1。
 *
 * 输入单个 `<callout ...>content</callout>` 块，输出 OB markdown callout。
 * 多个 callout 块由调用方拆分后逐个调用。
 */
export function feishuCalloutToOB(xml) {
    const openMatch = xml.match(/<callout\b([^>]*)>/);
    if (!openMatch || openMatch.index === undefined)
        return xml;
    const contentStart = openMatch.index + openMatch[0].length;
    const closeIndex = xml.indexOf('</callout>', contentStart);
    const inner = closeIndex === -1 ? xml.slice(contentStart) : xml.slice(contentStart, closeIndex);
    return renderObCallout(openMatch[1], inner).text;
}
/** 元数据卡片小标题：整行仅含这些标题（可带 `**`）时视为元数据块。 */
const META_TITLE_RE = /^\**\s*(?:KnowFlow\s*元数据|文档信息|元数据-精简)\s*\**$/;
const SYSTEM_TITLE_RE = /^\**\s*系统信息\s*\**$/;
/** callout 内容以块级 HTML 开头时按 HTML 处理，否则按 Markdown 逐行保留。 */
const HTML_CONTENT_RE = /^\s*<(?:p|ul|ol|li|div|h[1-6]|blockquote)\b/i;
/**
 * 渲染单个飞书 callout（属性串 + 内部内容）为 OB callout 文本（不含前后空行）。
 */
function renderObCallout(attrs, inner) {
    const emoji = stripVariationSelectors(attrs.match(/emoji=["']([^"']+)["']/)?.[1] ?? '');
    const bgColor = attrs.match(/background-color=["']([^"']+)["']/)?.[1] ?? '';
    const isHtml = HTML_CONTENT_RE.test(inner);
    const lines = isHtml ? htmlBlockToTextLines(inner.trim()) : markdownCalloutLines(inner);
    const isMeta = lines.some(line => META_TITLE_RE.test(line.trim()));
    let title;
    let bodyLines;
    if (isMeta) {
        title = `> [!metadata]+ ${emoji || '📋'} 元数据-精简 · 系统信息`;
        // 卡片标题已含「元数据-精简 · 系统信息」，只去掉主标题行；小节标题保留为粗体行，避免丢数据。
        bodyLines = lines
            .filter(line => !META_TITLE_RE.test(line.trim()))
            .map(line => (isHtml && SYSTEM_TITLE_RE.test(line.trim()) ? '**系统信息**' : line));
    }
    else {
        title = `> [!${mapFeishuBgToObType(bgColor)}]${emoji ? ` ${emoji}` : ''}`;
        bodyLines = lines;
    }
    while (bodyLines.length > 0 && !bodyLines[0].trim())
        bodyLines.shift();
    const quoted = bodyLines.map((line) => {
        if (!line.trim())
            return '>';
        if (line.startsWith('>'))
            return `>${line}`;
        return `> ${line}`;
    });
    return { text: [title, ...quoted].join('\n'), isMeta };
}
/** Markdown 形态的 callout 内容：去首尾空行和行尾空白，还原飞书转义的强调符号。 */
function markdownCalloutLines(inner) {
    const lines = inner
        .split('\n')
        .map(line => line.replace(/\s+$/, '').replace(/\\([*_~`])/g, '$1'));
    while (lines.length > 0 && !lines[0].trim())
        lines.shift();
    while (lines.length > 0 && !lines[lines.length - 1].trim())
        lines.pop();
    // 合并连续空行，保持 callout 紧凑。
    return lines.filter((line, i) => line.trim() || (i > 0 && lines[i - 1].trim()));
}
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
const INLINE_CODE_RE = /(`+)[^`\n](?:[^\n]*?[^`\n])?\1(?!`)/g;
const CALLOUT_TAG_RE = /<callout\b[^>]*>|<\/callout>/g;
/**
 * 飞书富文本/HTML片段 → 纯净 Markdown。
 */
function htmlBlockToMarkdown(html) {
    let s = html;
    // 转换嵌套飞书 callout
    s = s.replace(/<callout\b([^>]*)>([\s\S]*?)<\/callout>/gi, (_, attrs, inner) => {
        const emoji = stripVariationSelectors((attrs.match(/emoji=["']([^"']+)["']/)?.[1] ?? '💡'));
        const bg = attrs.match(/background-color=["']([^"']+)["']/)?.[1] ?? '';
        const type = mapFeishuBgToObType(bg);
        const cleanInner = htmlBlockToMarkdown(inner).trim();
        const q = cleanInner.split('\n').map(l => (l.trim() ? `> ${l}` : '>')).join('\n');
        return `\n\n> [!${type}] ${emoji}\n${q}\n\n`;
    });
    // 标题
    s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl, txt) => {
        return `\n\n${'#'.repeat(Number(lvl))} ${txt.trim()}\n\n`;
    });
    s = s.replace(/<hr\s*\/?>/gi, '\n\n---\n\n');
    s = s.replace(/<br\s*\/?>/gi, '\n');
    s = s.replace(/<(?:b|strong)\b[^>]*>([\s\S]*?)<\/(?:b|strong)>/gi, '**$1**');
    s = s.replace(/<(?:i|em)\b[^>]*>([\s\S]*?)<\/(?:i|em)>/gi, '*$1*');
    s = s.replace(/<(?:s|del)\b[^>]*>([\s\S]*?)<\/(?:s|del)>/gi, '~~$1~~');
    s = s.replace(/<a\b[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)');
    s = s.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, item) => `- ${item.trim()}\n`);
    s = s.replace(/<\/?(?:ul|ol)\b[^>]*>/gi, '\n');
    s = s.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, '$1\n\n');
    s = s.replace(/<bookmark\b[^>]*name=["']([^"']*)["'][^>]*href=["']([^"']*)["'][^>]*>[\s\S]*?<\/bookmark>/gi, '[$1]($2)');
    s = s.replace(/<figure\b[^>]*><source\b[^>]*name=["']([^"']*)["'][^>]*\/>[\s\S]*?<\/figure>/gi, '📄 **$1**');
    s = s.replace(/<synced-source\b[^>]*>([\s\S]*?)<\/synced-source>/gi, '$1\n');
    s = s.replace(/<[^>]+>/g, '');
    s = s.replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&apos;|&#39;/g, "'");
    s = s.replace(/\\([*_~`])/g, '$1');
    return s;
}
/**
 * 格式化单个 column 的内容为 callout 内部行（带 >> 前缀）。
 */
function formatColumnToCalloutLines(content, type, defaultTitle) {
    let text = content;
    if (/<(?:p|ul|ol|li|div|h[1-6]|callout|hr|br|figure|bookmark|synced-source)\b/i.test(text)) {
        text = htmlBlockToMarkdown(text);
    }
    text = text.replace(/\\([*_~`])/g, '$1');
    let lines = text.split(/\r?\n/).map(l => l.trimEnd());
    while (lines.length > 0 && !lines[0].trim())
        lines.shift();
    while (lines.length > 0 && !lines[lines.length - 1].trim())
        lines.pop();
    lines = lines.filter((l, i) => l.trim() || (i > 0 && lines[i - 1].trim()));
    let title = defaultTitle;
    if (lines.length > 0) {
        const first = lines[0].trim();
        const titleMatch = first.match(/^(?:\*{2}|#{1,6}\s*)([^*#\n]+?)(?:\*{2})?$/);
        if (titleMatch && titleMatch[1].trim().length <= 50) {
            const candidate = titleMatch[1].trim();
            if (type === 'cue') {
                title = candidate;
                lines.shift();
            }
            else if (type === 'note' && /^(?:详细正文|正文|笔记)$/.test(candidate)) {
                title = '详细正文';
                lines.shift();
            }
        }
    }
    while (lines.length > 0 && !lines[0].trim())
        lines.shift();
    const quoted = lines.map(line => {
        if (!line.trim())
            return '>>';
        if (line.startsWith('>'))
            return `>>${line}`;
        return `>> ${line}`;
    });
    return [`>> [!${type}] ${title}`, ...quoted];
}
/**
 * 将 Markdown 中的 <grid><column ...>...</column></grid> 标签转换为 Obsidian 原生康奈尔 3:7 分栏 Callout。
 */
export function convertRawGridsInMarkdown(md) {
    if (!md.includes('<grid') || !md.includes('</grid>')) {
        return { content: md, converted: 0 };
    }
    const crlf = md.includes('\r\n');
    const normalized = crlf ? md.replace(/\r\n/g, '\n') : md;
    // 1. 找出所有在 <grid> 外部打开的代码块区间 [startOffset, endOffset]，保护代码教学块
    const codeRanges = [];
    const lines = normalized.split('\n');
    let offset = 0;
    let fence = null;
    let inGridDepth = 0;
    for (const line of lines) {
        const lineStart = offset;
        const lineEnd = offset + line.length;
        offset = lineEnd + 1; // +1 for \n
        if (fence) {
            const close = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
            if (close && close[1][0] === fence.char && close[1].length >= fence.size) {
                codeRanges.push([fence.startOffset, lineEnd]);
                fence = null;
            }
            continue;
        }
        if (line.includes('<grid')) {
            inGridDepth += (line.match(/<grid\b/g) || []).length;
        }
        if (line.includes('</grid>')) {
            inGridDepth = Math.max(0, inGridDepth - (line.match(/<\/grid>/g) || []).length);
        }
        if (inGridDepth === 0) {
            const open = line.match(FENCE_OPEN_RE);
            if (open) {
                fence = { char: open[1][0], size: open[1].length, startOffset: lineStart };
            }
        }
    }
    const isOffsetInCode = (pos) => codeRanges.some(([s, e]) => pos >= s && pos < e);
    // 2. 匹配并替换所有不在外部代码块中的 <grid>...</grid>
    let converted = 0;
    const gridRe = /<grid\b[^>]*>([\s\S]*?)<\/grid>/gi;
    const transformed = normalized.replace(gridRe, (fullMatch, inner, matchOffset) => {
        if (isOffsetInCode(matchOffset)) {
            return fullMatch;
        }
        const colRe = /<column\b([^>]*)>([\s\S]*?)<\/column>/gi;
        const columns = [];
        let m;
        while ((m = colRe.exec(inner)) !== null) {
            columns.push({ attrs: m[1], content: m[2] });
        }
        if (columns.length === 0)
            return fullMatch;
        converted++;
        let calloutType = 'cornell-37';
        let subCalls = [];
        if (columns.length === 2) {
            const cueLines = formatColumnToCalloutLines(columns[0].content, 'cue', '★闪记（要点｜总计）');
            const noteLines = formatColumnToCalloutLines(columns[1].content, 'note', '详细正文');
            subCalls = [cueLines, noteLines];
        }
        else if (columns.length === 3) {
            const cueLines = formatColumnToCalloutLines(columns[0].content, 'cue', '★闪记（要点｜总计）');
            const noteLines = formatColumnToCalloutLines(columns[1].content, 'note', '详细正文');
            const summaryLines = formatColumnToCalloutLines(columns[2].content, 'summary', '🎯 总结与落地闭环');
            subCalls = [cueLines, noteLines, summaryLines];
        }
        else {
            calloutType = 'col';
            subCalls = columns.map((col, idx) => {
                return formatColumnToCalloutLines(col.content, 'col-md-3', `栏目 ${idx + 1}`);
            });
        }
        const bodyParts = [];
        for (let cIdx = 0; cIdx < subCalls.length; cIdx++) {
            if (cIdx > 0)
                bodyParts.push('>');
            bodyParts.push(...subCalls[cIdx]);
        }
        return [
            '',
            `> [!${calloutType}]`,
            '>',
            ...bodyParts,
            '',
        ].join('\n');
    });
    return {
        content: crlf ? transformed.replace(/\n/g, '\r\n') : transformed,
        converted,
    };
}
/**
 * 把 Markdown 中飞书 lark-cli 导出的裸 `<callout>` / `<grid>` 标签转换为 Obsidian 原生 callout 与康奈尔分栏。
 *
 * - 跳过 ``` / ~~~ 代码块与行内代码；
 * - Markdown 内容逐行加 `> `，空行变 `>`，已有 `>` 变 `>>`；HTML 内容转纯文本行；
 * - 元数据卡片 → `> [!metadata]+`，其余按 background-color 映射类型（无则 tip）；
 * - 转换后的 callout 前后保证空行；嵌套 / 未闭合 / 非行首的标签保持原文；
 * - 幂等：转换结果不再含 `<callout` / `<grid`，二次运行 converted=0。
 */
export function convertRawCalloutsInMarkdown(md) {
    const result = {
        content: md,
        converted: 0,
        metadata: 0,
        grids: 0,
        skipped: { inCode: 0, unclosed: 0, nested: 0, inline: 0 },
    };
    let workingMd = md;
    if (workingMd.includes('<grid') && workingMd.includes('</grid>')) {
        const gridRes = convertRawGridsInMarkdown(workingMd);
        if (gridRes.converted > 0) {
            workingMd = gridRes.content;
            result.converted += gridRes.converted;
            result.grids = gridRes.converted;
            result.content = workingMd;
        }
    }
    if (!workingMd.includes('<callout'))
        return result;
    const crlf = workingMd.includes('\r\n');
    const lines = (crlf ? workingMd.replace(/\r\n/g, '\n') : workingMd).split('\n');
    // 切分为「普通文本段」与「代码块段」，只在普通文本段内转换。
    const out = [];
    let prose = [];
    let fence = null;
    const flushProse = () => {
        if (prose.length === 0)
            return;
        out.push(convertProseSegment(prose.join('\n'), result));
        prose = [];
    };
    const countInCode = (line) => {
        result.skipped.inCode += (line.match(/<callout\b/g) ?? []).length;
    };
    for (const line of lines) {
        if (fence) {
            countInCode(line);
            out.push(line);
            const close = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
            if (close && close[1][0] === fence.char && close[1].length >= fence.size)
                fence = null;
            continue;
        }
        const open = line.match(FENCE_OPEN_RE);
        if (open) {
            flushProse();
            countInCode(line);
            out.push(line);
            fence = { char: open[1][0], size: open[1].length };
            continue;
        }
        prose.push(line);
    }
    flushProse();
    if (result.converted === 0)
        return result;
    const joined = out.join('\n');
    result.content = crlf ? joined.replace(/\n/g, '\r\n') : joined;
    return result;
}
function convertProseSegment(text, result) {
    if (!text.includes('<callout'))
        return text;
    const codeRanges = [];
    for (const m of text.matchAll(INLINE_CODE_RE)) {
        codeRanges.push([m.index, m.index + m[0].length]);
    }
    const inCode = (pos) => codeRanges.some(([s, e]) => pos >= s && pos < e);
    const tags = [];
    for (const m of text.matchAll(CALLOUT_TAG_RE)) {
        const open = m[0] !== '</callout>';
        if (inCode(m.index)) {
            if (open)
                result.skipped.inCode++;
            continue;
        }
        tags.push({
            index: m.index,
            end: m.index + m[0].length,
            open,
            attrs: open ? m[0].slice('<callout'.length, -1) : '',
        });
    }
    let output = '';
    let cursor = 0;
    let i = 0;
    while (i < tags.length) {
        const tag = tags[i];
        if (!tag.open) {
            i++;
            continue;
        }
        // 找到配对的闭标签；中途出现新的开标签即为嵌套。
        let depth = 0;
        let j = i;
        let nested = false;
        for (; j < tags.length; j++) {
            depth += tags[j].open ? 1 : -1;
            if (tags[j].open && j > i)
                nested = true;
            if (depth === 0)
                break;
        }
        if (j >= tags.length) {
            result.skipped.unclosed++;
            i++;
            continue;
        }
        if (nested) {
            result.skipped.nested++;
            i = j + 1;
            continue;
        }
        const close = tags[j];
        const lineStart = text.lastIndexOf('\n', tag.index - 1) + 1;
        if (!/^ {0,3}$/.test(text.slice(lineStart, tag.index))) {
            result.skipped.inline++;
            i = j + 1;
            continue;
        }
        const rendered = renderObCallout(tag.attrs, text.slice(tag.end, close.index));
        result.converted++;
        if (rendered.isMeta)
            result.metadata++;
        // 前置空行：与上一段落分隔。
        let before = output + text.slice(cursor, lineStart);
        if (before && !/(?:^|\n)[ \t]*\n$/.test(before))
            before += before.endsWith('\n') ? '\n' : '\n\n';
        output = before + rendered.text;
        // 闭标签后：同行剩余文本另起段落；下一行非空则补空行。
        let after = close.end;
        const lineEnd = text.indexOf('\n', after);
        const restOfLine = text.slice(after, lineEnd === -1 ? text.length : lineEnd);
        if (restOfLine.trim()) {
            output += '\n\n';
            after += restOfLine.length - restOfLine.trimStart().length;
        }
        else if (lineEnd !== -1) {
            after = lineEnd + 1;
            output += '\n';
            const nextLineEnd = text.indexOf('\n', after);
            const nextLine = text.slice(after, nextLineEnd === -1 ? text.length : nextLineEnd);
            if (nextLine.trim())
                output += '\n';
        }
        else {
            after = text.length;
        }
        cursor = after;
        i = j + 1;
    }
    return output + text.slice(cursor);
}
/**
 * Markdown 笔记全文转换：保护头部 YAML frontmatter 不被改动，仅转换正文。
 */
export function convertRawCalloutsInNote(content) {
    const fm = content.match(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/);
    const head = fm ? fm[0] : '';
    const converted = convertRawCalloutsInMarkdown(content.slice(head.length));
    return { ...converted, content: head + converted.content };
}
/**
 * 批量将飞书 XML / Markdown 里的所有 callout 块转换为 OB callout。
 */
export function convertFeishuCalloutsToOB(xml) {
    return convertRawCalloutsInMarkdown(xml).content;
}
/**
 * OB `> [!type]` callout → 飞书 callout XML。
 * 依据 `03_格式规范.md` §3.2。
 *
 * 输入单个 OB callout 块（含 `> [!type]` 首行 + 子行）。
 * 多个 callout 由调用方拆分后逐个调用。
 */
export function obCalloutToFeishu(md) {
    const lines = md.split('\n').map(l => l.replace(/^>\s?/, ''));
    if (lines.length === 0)
        return md;
    // 解析首行 `> [!type]`
    const headerMatch = lines[0].match(/\[!(\w+)\]\s*(.*)/);
    if (!headerMatch)
        return md;
    const obType = headerMatch[1];
    let rest = stripVariationSelectors(headerMatch[2] ?? '').trim();
    const feishu = OB_CALLOUT_TO_FEISHU[obType];
    let emoji = feishu?.emoji ?? '💡';
    let bg = feishu?.bg ?? 'light-blue';
    let border = feishu?.border ?? 'blue';
    // 尝试从首行剩余内容提取用户写的 emoji，并从正文中移除。
    const emojiMatch = rest.match(/^(\p{Extended_Pictographic})\s*/u);
    if (emojiMatch) {
        emoji = emojiMatch[1];
        rest = rest.slice(emojiMatch[0].length).trimStart();
    }
    // 内容（首行去掉 emoji + 后续子行）
    const bodyLines = lines.slice(1);
    if (rest) {
        bodyLines.unshift(rest);
    }
    const contentHtml = bodyLines
        .filter(l => l.trim())
        .map(l => `<p>${l}</p>`)
        .join('\n');
    return [
        `<callout emoji="${emoji}" background-color="${bg}" border-color="${border}">`,
        contentHtml,
        `</callout>`,
    ].join('\n');
}
/**
 * 批量将 OB md 里的所有 `> [!type]` callout 转换为飞书 XML callout。
 */
export function convertOBCalloutsToFeishu(md) {
    // 匹配连续的 callout 块（以 > [! 开头的行，直到非 > 或空行）
    const calloutRe = /(?:^> \[!\w+\].*\n(?:^>.*\n?)*)/gm;
    return md.replace(calloutRe, (match) => obCalloutToFeishu(match));
}
//# sourceMappingURL=callout.js.map