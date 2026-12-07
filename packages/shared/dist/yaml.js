/**
 * YAML frontmatter 解析/序列化。依据 `02_YAML字段规范.md`。
 *
 * - 用 js-yaml 处理中文字段名（js-yaml 原生支持 Unicode key）
 * - 解析时保留注释顺序（js-yaml 不保留，但我们用固定字段映射重建）
 * - 序列化时按规范顺序输出（同步绑定→标签→编码→输入→日期→关键词→评分→索引→关联）
 */
import * as YAML from 'js-yaml';
/** frontmatter 分隔符。 */
const FM_DELIMITER = '---';
/** frontmatter 输出时的字段顺序。依据 `02_YAML字段规范.md` §一模板。 */
const FIELD_ORDER = [
    '协议版本',
    '文档ID',
    'feishu_id',
    'feishu_doc_id',
    'feishu_title',
    'sync_hash',
    'sync_time',
    'sync_meta_hash',
    '标签',
    '编码',
    '短编码',
    '输入',
    '日期',
    '日期索引',
    '关键词',
    '概述',
    '评分',
    '评分_显示',
    '状态',
    '索引_知识库',
    '索引_颜色',
    '索引_操作&反馈',
    '索引_块',
    '索引_风险',
    '关联项目',
    '关联文档',
    '关联人物',
];
/**
 * 新建或触碰文档时必须存在的 YAML 字段。
 *
 * 这些默认值只补“缺失”字段，不覆盖用户已有值；同步绑定和文档 ID
 * 仍由各自的事务流程负责生成，避免 shared 层引入运行时随机数。
 */
export const YAML_METADATA_DEFAULTS = Object.freeze({
    协议版本: 1,
    标签: '',
    编码: '',
    短编码: '',
    输入: '',
    日期: '',
    日期索引: [],
    关键词: [],
    概述: '',
    评分: '',
    评分_显示: '',
    状态: '收集',
    索引_知识库: '',
    索引_颜色: '',
    '索引_操作&反馈': [],
    索引_块: [],
    索引_风险: [],
    关联项目: [],
    关联文档: [],
    关联人物: [],
});
const LEGACY_STATUS_MAP = Object.freeze({
    收集: '收集',
    整理中: '整理中',
    进行中: '整理中',
    已消化: '已消化',
    已完成: '已消化',
    完成: '已消化',
    应用中: '应用中',
    已归档: '已归档',
    归档: '已归档',
});
const COMPOSITE_TAG_RE = /(?:^|[#\s]|[^A-Za-z0-9_])([SXLZQJD])(?=$|[_·\s\u4e00-\u9fff])/u;
/**
 * 归一化知识库历史/复合 YAML 字段（如 `#🌐L_领域`、`飞书记录ID`、`来源`、`#进行中` 等）。
 * 仅在对应字段或别名存在时转换，不向无关自定义字典注入多余键。
 */
export function normalizeFrontmatterRecord(raw) {
    const fm = { ...raw };
    // 1. 中英/历史字段别名对齐
    if (isBlankField(fm.feishu_id) && typeof fm.飞书记录ID === 'string') {
        const val = fm.飞书记录ID.trim();
        if (val)
            fm.feishu_id = val;
    }
    delete fm.飞书记录ID;
    if (isBlankField(fm.输入) && typeof fm.来源 === 'string') {
        const val = fm.来源.trim();
        if (val)
            fm.输入 = val;
    }
    delete fm.来源;
    if (isBlankField(fm.sync_time) && typeof fm.最后同步时间 === 'string') {
        const val = fm.最后同步时间.trim();
        if (val)
            fm.sync_time = val;
    }
    delete fm.最后同步时间;
    if (isBlankField(fm.sync_hash) && typeof fm.同步哈希 === 'string') {
        const val = fm.同步哈希.trim();
        if (val)
            fm.sync_hash = val;
    }
    delete fm.同步哈希;
    if ('索引_操作' in fm || '索引_反馈' in fm) {
        if (isBlankField(fm['索引_操作&反馈'])) {
            const combined = [];
            for (const part of [fm.索引_操作, fm.索引_反馈]) {
                if (Array.isArray(part)) {
                    for (const item of part) {
                        const clean = String(item ?? '').trim().replace(/^#+/, '');
                        if (clean && !combined.includes(clean))
                            combined.push(clean);
                    }
                }
                else if (typeof part === 'string') {
                    const clean = part.trim().replace(/^#+/, '');
                    if (clean && !combined.includes(clean))
                        combined.push(clean);
                }
            }
            fm['索引_操作&反馈'] = combined;
        }
        delete fm.索引_操作;
        delete fm.索引_反馈;
    }
    // 2. 复合标签提取（如 "#🌐L_领域" -> "L"）
    if (typeof fm.标签 === 'string') {
        const trimmed = fm.标签.trim();
        const matched = trimmed.match(COMPOSITE_TAG_RE);
        if (matched?.[1]) {
            fm.标签 = matched[1];
        }
    }
    // 3. 状态枚举归一化（如 "#进行中" -> "整理中", "#归档" -> "已归档"）
    if (typeof fm.状态 === 'string') {
        const stripped = fm.状态.trim().replace(/^#+/, '').trim();
        if (stripped in LEGACY_STATUS_MAP) {
            fm.状态 = LEGACY_STATUS_MAP[stripped];
        }
    }
    // 4. 评分标量清洗（如 "#3" -> 3, "🌟🌟🌟" -> 3）
    if (typeof fm.评分 === 'string') {
        const trimmed = fm.评分.trim();
        const hashNum = trimmed.match(/^#+([1-5])$/);
        if (hashNum) {
            fm.评分 = Number(hashNum[1]);
        }
        else if (/^🌟+$/.test(trimmed)) {
            const stars = (trimmed.match(/🌟/g) ?? []).length;
            if (stars >= 1 && stars <= 5)
                fm.评分 = stars;
        }
    }
    // 5. 日期索引单值转数组（如 "#周日" -> ["#周日"]）
    if (typeof fm.日期索引 === 'string') {
        const trimmed = fm.日期索引.trim();
        fm.日期索引 = trimmed ? [trimmed] : [];
    }
    return fm;
}
function isBlankField(value) {
    if (value === undefined || value === null || value === '')
        return true;
    return Array.isArray(value) && value.length === 0;
}
/** 补齐规范字段；数组默认值每次复制，避免调用方互相污染。 */
export function withCompleteFrontmatter(fm) {
    const completed = normalizeFrontmatterRecord(fm);
    for (const [key, defaultValue] of Object.entries(YAML_METADATA_DEFAULTS)) {
        if (completed[key] !== undefined && completed[key] !== null)
            continue;
        completed[key] = Array.isArray(defaultValue) ? [...defaultValue] : defaultValue;
    }
    return completed;
}
/** 空值跳过集合：仅跳过未设置；空字符串/空数组用于规范字段占位。 */
function isEmpty(v) {
    if (v === undefined || v === null)
        return true;
    return false;
}
/**
 * 将 frontmatter 对象序列化为 YAML 字符串（含 `---` 分隔符）。
 * 按规范顺序输出，跳过空值。
 */
export function serializeFrontmatter(fm) {
    const completed = withCompleteFrontmatter(fm);
    const ordered = {};
    for (const key of FIELD_ORDER) {
        if (!isEmpty(completed[key])) {
            ordered[key] = completed[key];
        }
    }
    // 收尾：可能有多余字段不在 FIELD_ORDER 里（向后兼容）
    for (const [k, v] of Object.entries(completed)) {
        if (!(k in ordered) && !isEmpty(v)) {
            ordered[k] = v;
        }
    }
    const yamlStr = YAML.dump(ordered, {
        lineWidth: -1, // 不折行（表格等长行不破坏）
        quoteStyle: 'double', // 字符串用双引号（保留 emoji）
        forceQuotes: false,
        sortKeys: false, // 我们自己控制顺序
    });
    return `${FM_DELIMITER}\n${yamlStr}${FM_DELIMITER}`;
}
/**
 * 序列化自定义字典为纯净 YAML frontmatter（含 `---` 分隔符），不强制注入 SKR 默认元数据。
 * 用于数据表行卡片、Bitable 记录等轻量数据对象。
 */
export function dumpCustomFrontmatter(fm) {
    const yamlStr = YAML.dump(fm, {
        lineWidth: -1,
        quoteStyle: 'double',
        forceQuotes: false,
        sortKeys: false,
    });
    return `${FM_DELIMITER}\n${yamlStr}${FM_DELIMITER}`;
}
/**
 * 从 md 文件内容解析 frontmatter。
 * @param content 完整文件内容
 * @returns { frontmatter, body }，frontmatter 为 null 表示无 frontmatter
 */
export function parseFrontmatter(content) {
    const inspected = inspectFrontmatter(content);
    if (inspected.status === 'valid') {
        return { frontmatter: inspected.frontmatter, body: inspected.body };
    }
    if (inspected.status === 'invalid') {
        console.warn('[sync/shared] frontmatter parse failed:', inspected.error);
    }
    return { frontmatter: null, body: content };
}
const HEADER_FENCE_RE = /^((?:(?:#[^\r\n]+|<title>[^\r\n]*<\/title>)[ \t]*\r?\n)?(?:\r?\n)*)```(?:yaml|yml)[ \t]*\r?\n(?:---[ \t]*\r?\n)?([\s\S]*?)(?:\r?\n---[ \t]*)?\r?\n```[ \t]*(?:\r?\n|$)/i;
const HEADER_TITLED_DELIMITER_RE = /^((?:(?:#[^\r\n]+|<title>[^\r\n]*<\/title>)[ \t]*\r?\n)(?:\r?\n)*)---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
/**
 * 严格检查 frontmatter，区分“没有 frontmatter”和“存在但损坏”，并兼容：
 * 1. 标准首行 `--- ... ---`
 * 2. 文档头部（可选单行 `# 标题` 或 `<title>` 后）的 ````yaml ... ```` 代码块
 * 3. 文档头部单行标题后的 `--- ... ---`
 *
 * 按方案 A（Obsidian 原生标准），若前置存在 `# 标题` 或 `<title>`，提取后将其保留在
 * `body` 顶部并剥离 ````yaml```` 代码块外壳，后续 `assembleFile` 将在文件第 0 行写入标准 `---`。
 */
export function inspectFrontmatter(content) {
    const offset = content.charCodeAt(0) === 0xfeff ? 1 : 0;
    const lineEnding = content.includes('\r\n') ? '\r\n' : '\n';
    const base = {
        hasBom: offset === 1,
        lineEnding,
    };
    const stripped = content.slice(offset);
    // 模式 1：标准第 0 行 `---`
    if (stripped.startsWith(FM_DELIMITER)) {
        const rest = stripped.slice(FM_DELIMITER.length);
        const match = rest.match(/^\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
        if (!match) {
            return {
                ...base,
                status: 'invalid',
                frontmatter: null,
                body: content,
                error: 'frontmatter 分隔符未闭合',
            };
        }
        const yamlBlock = match[1];
        const bodyStart = offset + FM_DELIMITER.length + match[0].length;
        const body = content.slice(bodyStart).replace(/^(?:\r?\n)+/, '');
        return parseExtractedYamlBlock(yamlBlock, body, content, base);
    }
    // 模式 2：头部（含可选 `# 标题` / `<title>`）的 ```yaml 代码块
    const fenceMatch = stripped.match(HEADER_FENCE_RE);
    if (fenceMatch) {
        const prefixTitle = fenceMatch[1].trim();
        const yamlBlock = fenceMatch[2];
        const restBody = stripped.slice(fenceMatch[0].length).replace(/^(?:\r?\n)+/, '');
        const body = prefixTitle
            ? restBody
                ? `${prefixTitle}${lineEnding}${lineEnding}${restBody}`
                : `${prefixTitle}${lineEnding}`
            : restBody;
        return parseExtractedYamlBlock(yamlBlock, body, content, base);
    }
    // 模式 3：头部单行标题后的 `--- ... ---`（要求块内不含 Markdown 引用 `>` 或标题 `# `，防止吞入正文分割线）
    const titledDelimiterMatch = stripped.match(HEADER_TITLED_DELIMITER_RE);
    if (titledDelimiterMatch
        && /^[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_&\u4e00-\u9fff]*[ \t]*:/m.test(titledDelimiterMatch[2])
        && !/^[ \t]*(?:>|#{1,6}[ \t])/m.test(titledDelimiterMatch[2])) {
        const prefixTitle = titledDelimiterMatch[1].trim();
        const yamlBlock = titledDelimiterMatch[2];
        const restBody = stripped.slice(titledDelimiterMatch[0].length).replace(/^(?:\r?\n)+/, '');
        const body = prefixTitle
            ? restBody
                ? `${prefixTitle}${lineEnding}${lineEnding}${restBody}`
                : `${prefixTitle}${lineEnding}`
            : restBody;
        return parseExtractedYamlBlock(yamlBlock, body, content, base);
    }
    return {
        ...base,
        status: 'none',
        frontmatter: null,
        body: content,
    };
}
/**
 * 针对历史手工/AI 写入的宽松 YAML 语法做最小安全修复（仅在严格 YAML.load 失败时回退调用）：
 * 1. 未加引号的 `#标签` 标量（如 `状态: #收集` -> `状态: "#收集"`）
 * 2. 流式数组中未加引号的 `#词`（如 `[#古典, #词库]` -> `["#古典", "#词库"]`）
 * 3. 单行双引号字符串内部未转义的双引号（如 `概述: "a "b" c"` -> `概述: "a \"b\" c"`）
 */
function repairLooseYamlSyntax(yamlBlock) {
    return yamlBlock
        .split(/\r?\n/)
        .map((line) => {
        // 1. 修复流式数组中的裸 #标签：关键词: [#a, #b]
        if (/^[ \t]*[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_&\u4e00-\u9fff]*[ \t]*:[ \t]*\[.*#/.test(line)) {
            return line.replace(/([\[,][ \t]*)(#[^,\]\r\n"']+?)(?=[ \t]*[,\]])/g, '$1"$2"');
        }
        // 2. 修复标量值中的裸 #标签：状态: #收集
        const bareHashMatch = line.match(/^([ \t]*[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_&\u4e00-\u9fff]*[ \t]*:[ \t]*)(#[^\r\n"']+?)[ \t]*$/);
        if (bareHashMatch) {
            return `${bareHashMatch[1]}"${bareHashMatch[2].replace(/"/g, '\\"')}"`;
        }
        // 3. 修复单行双引号值内部未转义的引号：概述: "foo "bar" baz"
        const quotedLineMatch = line.match(/^([ \t]*[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_&\u4e00-\u9fff]*[ \t]*:[ \t]*)"(.*)"([ \t]*)$/);
        if (quotedLineMatch && /(?<!\\)"/.test(quotedLineMatch[2])) {
            const escapedInner = quotedLineMatch[2].replace(/(?<!\\)"/g, '\\"');
            return `${quotedLineMatch[1]}"${escapedInner}"${quotedLineMatch[3]}`;
        }
        return line;
    })
        .join('\n');
}
function parseExtractedYamlBlock(yamlBlock, body, originalContent, base) {
    let fm;
    try {
        fm = YAML.load(yamlBlock);
    }
    catch (firstError) {
        const repaired = repairLooseYamlSyntax(yamlBlock);
        if (repaired !== yamlBlock) {
            try {
                fm = YAML.load(repaired);
            }
            catch {
                return {
                    ...base,
                    status: 'invalid',
                    frontmatter: null,
                    body: originalContent,
                    error: firstError instanceof Error ? firstError.message : String(firstError),
                };
            }
        }
        else {
            return {
                ...base,
                status: 'invalid',
                frontmatter: null,
                body: originalContent,
                error: firstError instanceof Error ? firstError.message : String(firstError),
            };
        }
    }
    if (fm !== undefined && (fm === null || Array.isArray(fm) || typeof fm !== 'object')) {
        return {
            ...base,
            status: 'invalid',
            frontmatter: null,
            body: originalContent,
            error: 'frontmatter 顶层必须是对象',
        };
    }
    return {
        ...base,
        status: 'valid',
        frontmatter: normalizeFrontmatterRecord(fm ?? {}),
        body,
    };
}
/**
 * 将 frontmatter + body 拼成完整文件内容。
 */
export function assembleFile(fm, body, format) {
    const lineEnding = format?.lineEnding ?? '\n';
    const serialized = serializeFrontmatter(fm).replace(/\n/g, lineEnding);
    const bom = format?.hasBom ? '\uFEFF' : '';
    return `${bom}${serialized}${lineEnding}${lineEnding}${body}`;
}
//# sourceMappingURL=yaml.js.map