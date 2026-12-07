import { run, getWikiNodeInfo } from './lark/cli.js';
import {
  buildRemoteDocument,
  buildFallbackRemoteDocument,
  type RemoteDocument,
} from './remoteCanonical.js';

export function fetchRemoteDocument(input: {
  nodeToken: string;
  spaceId?: string;
  objToken?: string;
}): RemoteDocument {
  let resolvedObjToken = input.objToken ?? '';
  let wikiInfo: ReturnType<typeof getWikiNodeInfo> | null = null;
  let rawMarkdown: string;

  try {
    rawMarkdown = fetchFormat(input.nodeToken, 'markdown');
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    const isUnsupportedDocType = /Unsupported document type/i.test(errMsg) || /3380002/.test(errMsg);

    wikiInfo = getWikiNodeInfo(input.nodeToken, input.spaceId);
    resolvedObjToken ||= wikiInfo?.obj_token ?? '';
    const objType = wikiInfo?.obj_type ?? '';

    // 若明确为多维表格 bitable 或非 docx 类型（或飞书 API 报错不支持的文档类型）
    if (objType === 'bitable' || /bitable/i.test(errMsg)) {
      return buildFallbackRemoteDocument({
        nodeToken: input.nodeToken,
        objToken: resolvedObjToken,
        title: wikiInfo?.title,
        objType: 'bitable',
      });
    }

    if (isUnsupportedDocType && objType && objType !== 'docx' && objType !== 'doc') {
      return buildFallbackRemoteDocument({
        nodeToken: input.nodeToken,
        objToken: resolvedObjToken,
        title: wikiInfo?.title,
        objType,
      });
    }

    if (!resolvedObjToken) {
      if (isUnsupportedDocType) {
        return buildFallbackRemoteDocument({
          nodeToken: input.nodeToken,
          objToken: '',
          title: wikiInfo?.title,
          objType: objType || 'bitable',
        });
      }
      throw error;
    }

    try {
      rawMarkdown = fetchFormat(resolvedObjToken, 'markdown');
    } catch (secondError) {
      const secondErrMsg = secondError instanceof Error ? secondError.message : String(secondError);
      if (
        /Unsupported document type/i.test(secondErrMsg) ||
        /bitable/i.test(secondErrMsg) ||
        /3380002/.test(secondErrMsg)
      ) {
        return buildFallbackRemoteDocument({
          nodeToken: input.nodeToken,
          objToken: resolvedObjToken,
          title: wikiInfo?.title,
          objType: objType || 'bitable',
        });
      }
      throw secondError;
    }
  }

  let xml = '';
  try {
    xml = fetchFormat(input.nodeToken, 'xml');
  } catch (error) {
    if (!resolvedObjToken) {
      wikiInfo ??= getWikiNodeInfo(input.nodeToken, input.spaceId);
      resolvedObjToken = wikiInfo?.obj_token ?? '';
    }
    if (resolvedObjToken && resolvedObjToken !== input.nodeToken) {
      try {
        xml = fetchFormat(resolvedObjToken, 'xml');
      } catch {
        console.warn('[sync/remote] xml fetch failed; image and callout metadata may be incomplete:', error);
      }
    } else {
      console.warn('[sync/remote] xml fetch failed; image and callout metadata may be incomplete:', error);
    }
  }

  return buildRemoteDocument(rawMarkdown, xml, input.nodeToken, resolvedObjToken);
}

function fetchFormat(token: string, format: 'markdown' | 'xml'): string {
  const args = ['docs', '+fetch', '--doc', token, '--doc-format', format];
  if (format === 'xml') args.push('--detail', 'with-ids');
  return run(args, { timeout: 60_000 });
}
