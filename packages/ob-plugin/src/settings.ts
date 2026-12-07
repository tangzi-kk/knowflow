/**
 * OB 插件设置接口 + 默认值。
 * 依据方案 §10（SettingsTab）。
 */

export interface FeishuSyncSettings {
  /** 持久化设置结构版本。 */
  schemaVersion: 1;
  /** 本地 HTTP server 端口（默认 4567）。 */
  port: number;
  /** 启动令牌（32 字节 hex，首次自动生成）。 */
  syncToken: string;
  /** lark-cli 路径（空=自动探测）。 */
  larkCliPath: string;
  /** 默认落地目录（相对 vault 根）。 */
  defaultDir: string;
  /**
   * 旧写通道兼容字段。4.1 运行时始终迁移为 false，禁止采集后静默编码。
   * @deprecated 使用 createProposalsAfterCapture。
   */
  autoRename: boolean;
  /** 4.1 安全迁移标记；运行时固定为 true，采集后必须生成待确认建议。 */
  createProposalsAfterCapture: boolean;
  /** 新建或修改 Markdown 后是否自动识别并编码；异常项仍需手动修正。 */
  automaticRecognition: boolean;
  /** 新建或重命名文件夹时跳过的相对 Vault 路径；子目录一并跳过。 */
  folderAutoEncodingWhitelist: string[];
  /** 图片缓存清理周期。 */
  cacheCleanup: 'daily' | 'weekly' | 'monthly' | 'never';
  /** 飞书知识库 space_id（目录映射用）。 */
  spaceId: string;
  /** 3.2.1 Lark Doc 的兼容目录字段。 */
  defaultNoteFolder: string;
  /** 是否隐藏同步使用的系统属性。 */
  hideSystemProperties: boolean;
  /** 容器重编码时默认联动重排内部 Markdown 文档编码与 YAML。 */
  containerReencodeIncludeDocs: boolean;
  /** 待精炼废话池目录（相对 Vault 根目录）。 */
  refinePoolDir: string;
  /** 废话/空文档识别的有效正文字数阈值（默认 35 字）。 */
  junkMinEffectiveChars: number;
  /** 禅模式开启时是否默认启用简易打字机音效（仅音效，不开启可视化舞台）。 */
  zenSimpleTypewriterSound: boolean;
  /** 正文 [TOC] 占位符展示模式：目录树 / 思维导图 / 隐藏。 */
  tocDisplayMode: 'outline' | 'mindmap' | 'hidden';
  /** 阅读视图是否将 [!metadata] 卡片渲染为胶囊化布局。 */
  enableMetadataPills: boolean;
  /** 最近活动，仅元数据，最多 50 条。 */
  recentActivity: RecentSync[];
  /** 升级时保留仍被运行版使用的未知字段。 */
  [legacyKey: string]: unknown;
}

export const DEFAULT_SETTINGS: FeishuSyncSettings = {
  schemaVersion: 1,
  port: 4567,
  syncToken: '',
  larkCliPath: '',
  defaultDir: '0️⃣输入',
  autoRename: false,
  createProposalsAfterCapture: true,
  cacheCleanup: 'weekly',
  spaceId: '',
  defaultNoteFolder: '3️⃣附件文件/Lark',
  hideSystemProperties: true,
  containerReencodeIncludeDocs: true,
  refinePoolDir: '0️⃣输入/🗑️待精炼废话池',
  junkMinEffectiveChars: 35,
  zenSimpleTypewriterSound: true,
  tocDisplayMode: 'outline',
  enableMetadataPills: true,
  recentActivity: [],
  automaticRecognition: true,
  folderAutoEncodingWhitelist: [],
};

/** 插件运行时状态（不持久化）。 */
export interface PluginState {
  /** lark-cli 实际路径（探测/设置后的绝对路径）。 */
  larkCliResolved: string;
  /** lark-cli 版本号（如 "1.0.52"）。 */
  larkCliVersion: string;
  /** HTTP server 是否正在运行。 */
  serverRunning: boolean;
  /** 最近同步记录（内存中，最多 50 条）。 */
  recentSyncs: RecentSync[];
}

export interface RecentSync {
  time: string;
  kind: 'fetch' | 'clip' | 'pushback' | 'deletion' | 'system';
  status: 'succeeded' | 'failed' | 'skipped';
  title?: string;
  path?: string;
  action?: string;
  errorCode?: string;
}
