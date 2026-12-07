/**
 * 自动补齐可确定的知识元数据。
 *
 * 这不是 AI 提案器，也不分配编码：只从标题、正文、目标目录以及已刷新的
 * 飞书知识库映射中提取稳定事实。无法确定的枚举字段保持空值，避免把目录
 * 猜测成用户意图。
 */
import type { MappingCache } from './metadataMapping.js';

const KNOWLEDGE_INDEXES = ['正财', '偏财', '正印', '偏印', '正宫', '伤官'] as const;
const COLOR_INDEXES: Array<{ test: string[]; value: string }> = [
  { test: ['工作'], value: '#📂索引/🎨颜色索引/🔵蓝色工作' },
  { test: ['合作'], value: '#📂索引/🎨颜色索引/🟡黄色社交' },
  { test: ['亲密关系'], value: '#📂索引/🎨颜色索引/🟢深绿生活' },
];

const STOP_WORDS = new Set([
  '这是', '一个', '用于', '进行', '关于', '以及', '可以', '需要', '如果', '我们',
  '当前', '内容', '文档', '资料', '记录', '相关', '说明', '测试', '这里', '没有',
  '通过', '方式', '问题', '部分', '以及', '之后', '本地', '飞书',
]);

const KNOWN_TERMS = [
  'KnowFlow', 'Obsidian', '飞书', '知识库', '同步', '回写', '编码', '目录', '容器',
  '项目', '需求', '里程碑', '交付', '迭代', '图片', '附件', '格式互通', '验收',
  '提示词', '自动化', '编程', '重命名', '冲突', '索引',
];

export interface AutomaticMetadataInput {
  path: string;
  title: string;
  body: string;
  frontmatter: Record<string, unknown>;
  mapping?: MappingCache | null;
}

/** 返回只应写入空字段的自动元数据。 */
export function buildAutomaticMetadata(input: AutomaticMetadataInput): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const parentPath = input.path.replace(/\/[^/]+\.md$/i, '');
  const context = collectContext(input.path, input.mapping);
  const searchable = `${input.title}\n${input.body}\n${context.join('\n')}`;

  if (isBlank(input.frontmatter.输入)) {
    const legacySource = typeof input.frontmatter.来源 === 'string' ? input.frontmatter.来源.trim() : '';
    if (legacySource) {
      result.输入 = legacySource;
    } else if (parentPath) {
      result.输入 = parentPath;
    }
  }
  if (isBlank(input.frontmatter.关键词)) {
    result.关键词 = extractKeywords(input.title, input.body);
  }
  if (isBlank(input.frontmatter.概述)) {
    result.概述 = extractOverview(input.title, input.body);
  }
  if (isBlank(input.frontmatter.title) && input.title.trim()) {
    result.title = input.title.trim();
  }
  if (isBlank(input.frontmatter.日期索引) && typeof input.frontmatter.日期 === 'string') {
    const m = input.frontmatter.日期.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) {
      const weekday = ['#周日', '#周一', '#周二', '#周三', '#周四', '#周五', '#周六'][
        new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay()
      ];
      if (weekday) result.日期索引 = [weekday];
    }
  }
  if (isBlank(input.frontmatter.索引_知识库)) {
    const index = KNOWLEDGE_INDEXES.find((value) => searchable.includes(value));
    if (index) {
      result.索引_知识库 = index;
    } else if (input.path.startsWith('0️⃣输入')) {
      result.索引_知识库 = '输入';
    } else if (input.path.startsWith('1️⃣')) {
      result.索引_知识库 = '知识池';
    } else if (input.path.startsWith('2️⃣输出')) {
      result.索引_知识库 = '输出';
    } else if (input.path.startsWith('🧭导引') || input.path.startsWith('🪧导引')) {
      result.索引_知识库 = '导引';
    }
  }
  if (isBlank(input.frontmatter.索引_颜色)) {
    const color = COLOR_INDEXES.find((candidate) => candidate.test.some((term) => searchable.includes(term)));
    if (color) result.索引_颜色 = color.value;
  }
  return result;
}

function collectContext(path: string, mapping?: MappingCache | null): string[] {
  const normalized = path.replace(/^\/+|\/+$/g, '');
  const parent = normalized.replace(/\/[^/]+\.md$/i, '');
  const values = parent.split('/').filter(Boolean);
  if (!mapping) return values;
  const mapped = mapping.mappings
    .filter((entry) => parent === entry.obPath || parent.startsWith(`${entry.obPath}/`))
    .sort((left, right) => left.obPath.length - right.obPath.length)
    .map((entry) => entry.feishuTitle)
    .filter(Boolean);
  return [...values, ...mapped];
}

function extractKeywords(title: string, body: string): string[] {
  const source = `${title}\n${stripMarkdown(body).slice(0, 12000)}`;
  const scores = new Map<string, { score: number; order: number }>();
  let order = 0;
  const add = (candidate: string, score: number) => {
    const value = candidate.trim();
    if (!value || value.length < 2 || STOP_WORDS.has(value) || /^\d[\d_\-.]+$/.test(value)) return;
    const current = scores.get(value);
    scores.set(value, {
      score: (current?.score ?? 0) + score,
      order: current?.order ?? order++,
    });
  };

  for (const term of KNOWN_TERMS) {
    if (source.toLocaleLowerCase('zh-CN').includes(term.toLocaleLowerCase('zh-CN'))) {
      add(term, title.includes(term) ? 8 : 3);
    }
  }
  for (const token of tokenize(title)) add(token, 7);
  for (const token of tokenize(stripMarkdown(body).slice(0, 6000))) add(token, 2);

  return [...scores.entries()]
    .sort((left, right) => right[1].score - left[1].score || left[1].order - right[1].order)
    .map(([value]) => value)
    .slice(0, 7);
}

function tokenize(value: string): string[] {
  const tokens: string[] = [];
  const parts = value.split(/[\s,，。；;：:！？!?、|/\\()[\]{}<>《》【】「」“”"'`~·—_-]+/);
  for (const part of parts) {
    if (!part) continue;
    const latin = part.match(/[A-Za-z][A-Za-z0-9.+#-]{1,40}/g) ?? [];
    latin.forEach((token) => tokens.push(token));
    const chinese = part.match(/[\u4e00-\u9fff]{2,12}/g) ?? [];
    chinese.forEach((token) => {
      if (token.length <= 6) tokens.push(token);
      else {
        for (let index = 0; index < token.length; index += 4) {
          const chunk = token.slice(index, index + 4);
          if (chunk.length >= 2) tokens.push(chunk);
        }
      }
    });
  }
  return tokens;
}

function extractOverview(title: string, body: string): string {
  const lines = stripMarkdown(body)
    .split(/\n{2,}|\n/)
    .map((line) => line.replace(/^[-*+>\s]+/, '').trim())
    .filter((line) => line.length >= 12 && !/^\d+[.)]/.test(line));
  const first = lines[0] || title.trim();
  return first.slice(0, 160);
}

function stripMarkdown(body: string): string {
  return body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[*_~#>`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isBlank(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true;
  return Array.isArray(value) ? value.length === 0 : false;
}
