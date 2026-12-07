import {
  bodyHash,
  calloutXmlToMeta,
  convertFeishuCalloutsToOB,
  extractImgTokensFromXml,
  rewriteImagesToFeishuProto,
} from '@sync/shared';

export interface RemoteDocument {
  rawMarkdown: string;
  body: string;
  hash: string;
  title: string;
  objToken: string;
  meta: Record<string, unknown>;
  objType?: string;
}

export function buildFallbackRemoteDocument(input: {
  nodeToken: string;
  objToken?: string;
  title?: string;
  objType?: string;
}): RemoteDocument {
  const objType = input.objType || 'bitable';
  const title = input.title?.trim() || input.nodeToken;
  const resolvedObjToken = input.objToken || '';

  const body = [
    `# ${title}`,
    '',
    `类型说明：飞书多维表格（仅生成索引卡片）`,
    '',
    `[打开飞书原文](https://feishu.cn/wiki/${input.nodeToken})`,
    '',
    `> [!bitable] 📊 飞书多维表格`,
    `> - 节点 Token: \`${input.nodeToken}\``,
    ...(resolvedObjToken ? [`> - 数据表 Token: \`${resolvedObjToken}\``] : []),
    `> - 说明: 飞书多维表格不支持直接转为纯文本 Markdown，已保留云端双向绑定卡片。`,
    '',
  ].join('\n');

  return {
    rawMarkdown: body,
    body,
    hash: bodyHash(body),
    title,
    objToken: resolvedObjToken,
    meta: {
      feishu_type: objType,
      feishu_url: `https://feishu.cn/wiki/${input.nodeToken}`,
    },
    objType,
  };
}

export function buildRemoteDocument(
  rawMarkdown: string,
  xml: string,
  nodeToken: string,
  objToken = '',
): RemoteDocument {
  const resolvedObjToken = objToken
    || xml.match(/<title[^>]*\bid="([A-Za-z0-9_-]+)"/)?.[1]
    || '';
  const imageTokens = new Set(extractImgTokensFromXml(xml));
  let body = rewriteImagesToFeishuProto(rawMarkdown, imageTokens);
  // YAML 元数据在飞书侧是展示卡片，不属于正文事实。
  // 回写后若把这张卡片继续算入正文 hash，会导致每次拉取都被误判为冲突。
  body = stripMetadataCallouts(body);
  // 无论是否拿到 XML，正文里残留的裸 <callout> 都转为 OB 原生 callout。
  body = convertFeishuCalloutsToOB(body);
  const title = body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? nodeToken;

  return {
    rawMarkdown,
    body,
    hash: bodyHash(body),
    title,
    objToken: resolvedObjToken,
    meta: xml ? calloutXmlToMeta(xml) : {},
  };
}

function stripMetadataCallouts(markdown: string): string {
  return markdown.replace(/<callout\b[^>]*>[\s\S]*?<\/callout>\s*/gi, (block) => {
    return /(?:KnowFlow\s+元数据|文档信息|元数据-精简)/i.test(block) ? '' : block;
  });
}
