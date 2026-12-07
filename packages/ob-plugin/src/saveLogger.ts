/**
 * KnowFlow 4.6 日志抓取与保存（Audit & Save Logger）。
 *
 * 职责：
 * 1. 抓取并保存 Obsidian 插件的操作日志与保存日志；
 * 2. 确保保存行为、错误与事务日志可审计并记录到 `.feishu-sync/save.log` 与 `.feishu-sync/audit.log`；
 * 3. 支持快速检索与导出最近日志，方便问题排查与版本留存。
 */

export const SAVE_LOG_PATH = '.feishu-sync/save.log';
export const AUDIT_LOG_PATH = '.feishu-sync/audit.log';

export interface SaveLogEvent {
  time?: string;
  action: string;
  path: string;
  bytes?: number;
  details?: string;
  status?: 'success' | 'failed' | 'quarantined' | 'relocated';
}

export interface AuditLogEvent {
  time?: string;
  kind: string;
  operationId?: string;
  action: string;
  path?: string;
  details?: string;
  status: 'committed' | 'rolled_back' | 'failed' | 'blocked';
  errorCode?: string;
}

interface VaultAdapterLike {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  write(path: string, content: string): Promise<void>;
  mkdir?(path: string): Promise<void>;
}

let saveLogQueue: Promise<void> = Promise.resolve();
let auditLogQueue: Promise<void> = Promise.resolve();

async function appendLogLine(
  adapter: VaultAdapterLike,
  filePath: string,
  line: string,
): Promise<void> {
  if (adapter.mkdir && !(await adapter.exists('.feishu-sync'))) {
    await adapter.mkdir('.feishu-sync');
  }
  let current = '';
  if (await adapter.exists(filePath)) {
    try {
      current = await adapter.read(filePath);
    } catch {
      current = '';
    }
  }
  // 保留最近 5000 行，避免无限膨胀
  const lines = current ? current.split('\n').filter((l) => l.trim().length > 0) : [];
  if (lines.length > 5000) {
    lines.splice(0, lines.length - 4500);
  }
  lines.push(line);
  await adapter.write(filePath, lines.join('\n') + '\n');
}

export function logSaveEvent(
  adapter: VaultAdapterLike,
  event: SaveLogEvent,
): Promise<void> {
  const timestamp = event.time ?? new Date().toISOString();
  const status = event.status ?? 'success';
  const bytesPart = event.bytes !== undefined ? ` [${event.bytes}B]` : '';
  const detailsPart = event.details ? ` - ${event.details}` : '';
  const line = `[${timestamp}] [SAVE:${status.toUpperCase()}] [${event.action}] [${event.path}]${bytesPart}${detailsPart}`;

  saveLogQueue = saveLogQueue
    .catch(() => {})
    .then(() => appendLogLine(adapter, SAVE_LOG_PATH, line));
  return saveLogQueue;
}

export function logAuditEvent(
  adapter: VaultAdapterLike,
  event: AuditLogEvent,
): Promise<void> {
  const timestamp = event.time ?? new Date().toISOString();
  const opPart = event.operationId ? ` [op:${event.operationId.slice(0, 8)}]` : '';
  const pathPart = event.path ? ` [${event.path}]` : '';
  const errPart = event.errorCode ? ` [err:${event.errorCode}]` : '';
  const detailsPart = event.details ? ` - ${event.details}` : '';
  const line = `[${timestamp}] [AUDIT:${event.status.toUpperCase()}] [${event.kind}:${event.action}]${opPart}${pathPart}${errPart}${detailsPart}`;

  auditLogQueue = auditLogQueue
    .catch(() => {})
    .then(() => appendLogLine(adapter, AUDIT_LOG_PATH, line));
  return auditLogQueue;
}

export async function captureSaveLogs(
  adapter: VaultAdapterLike,
  maxLines = 200,
): Promise<string> {
  await saveLogQueue.catch(() => {});
  if (!(await adapter.exists(SAVE_LOG_PATH))) return '暂无保存日志。';
  try {
    const content = await adapter.read(SAVE_LOG_PATH);
    const lines = content.split('\n').filter(Boolean);
    return lines.slice(-maxLines).join('\n');
  } catch (error) {
    return `读取保存日志失败：${error instanceof Error ? error.message : String(error)}`;
  }
}

export async function captureAuditLogs(
  adapter: VaultAdapterLike,
  maxLines = 200,
): Promise<string> {
  await auditLogQueue.catch(() => {});
  if (!(await adapter.exists(AUDIT_LOG_PATH))) return '暂无审计日志。';
  try {
    const content = await adapter.read(AUDIT_LOG_PATH);
    const lines = content.split('\n').filter(Boolean);
    return lines.slice(-maxLines).join('\n');
  } catch (error) {
    return `读取审计日志失败：${error instanceof Error ? error.message : String(error)}`;
  }
}
