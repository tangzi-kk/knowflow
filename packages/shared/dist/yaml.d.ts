/**
 * 新建或触碰文档时必须存在的 YAML 字段。
 *
 * 这些默认值只补“缺失”字段，不覆盖用户已有值；同步绑定和文档 ID
 * 仍由各自的事务流程负责生成，避免 shared 层引入运行时随机数。
 */
export declare const YAML_METADATA_DEFAULTS: Readonly<Record<string, unknown>>;
/**
 * 归一化知识库历史/复合 YAML 字段（如 `#🌐L_领域`、`飞书记录ID`、`来源`、`#进行中` 等）。
 * 仅在对应字段或别名存在时转换，不向无关自定义字典注入多余键。
 */
export declare function normalizeFrontmatterRecord(raw: Record<string, unknown>): Record<string, unknown>;
/** 补齐规范字段；数组默认值每次复制，避免调用方互相污染。 */
export declare function withCompleteFrontmatter(fm: Record<string, unknown>): Record<string, unknown>;
/**
 * 将 frontmatter 对象序列化为 YAML 字符串（含 `---` 分隔符）。
 * 按规范顺序输出，跳过空值。
 */
export declare function serializeFrontmatter(fm: Record<string, unknown>): string;
/**
 * 序列化自定义字典为纯净 YAML frontmatter（含 `---` 分隔符），不强制注入 SKR 默认元数据。
 * 用于数据表行卡片、Bitable 记录等轻量数据对象。
 */
export declare function dumpCustomFrontmatter(fm: Record<string, unknown>): string;
/**
 * 从 md 文件内容解析 frontmatter。
 * @param content 完整文件内容
 * @returns { frontmatter, body }，frontmatter 为 null 表示无 frontmatter
 */
export declare function parseFrontmatter(content: string): {
    frontmatter: Record<string, unknown> | null;
    body: string;
};
export interface FrontmatterInspection {
    status: 'none' | 'valid' | 'invalid';
    frontmatter: Record<string, unknown> | null;
    body: string;
    hasBom: boolean;
    lineEnding: '\n' | '\r\n';
    error?: string;
}
/**
 * 严格检查 frontmatter，区分“没有 frontmatter”和“存在但损坏”，并兼容：
 * 1. 标准首行 `--- ... ---`
 * 2. 文档头部（可选单行 `# 标题` 或 `<title>` 后）的 ````yaml ... ```` 代码块
 * 3. 文档头部单行标题后的 `--- ... ---`
 *
 * 按方案 A（Obsidian 原生标准），若前置存在 `# 标题` 或 `<title>`，提取后将其保留在
 * `body` 顶部并剥离 ````yaml```` 代码块外壳，后续 `assembleFile` 将在文件第 0 行写入标准 `---`。
 */
export declare function inspectFrontmatter(content: string): FrontmatterInspection;
/**
 * 将 frontmatter + body 拼成完整文件内容。
 */
export declare function assembleFile(fm: Record<string, unknown>, body: string, format?: {
    hasBom?: boolean;
    lineEnding?: '\n' | '\r\n';
}): string;
//# sourceMappingURL=yaml.d.ts.map