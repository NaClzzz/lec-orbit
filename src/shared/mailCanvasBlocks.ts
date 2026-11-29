/**
 * 邮件画板（WYSIWYG Canvas）块级段落与声明式 `bodyTemplate` 的无损双向转换器：
 * - 让队长在画板上像 lec-doc / Notion 一样按段落块直观编辑，无需手写 `{{#if key}}...{{/if}}`；
 * - 保存时还原为标准声明式 `bodyTemplate` 字符串，与后端 `MailModule` 渲染引擎 100% 兼容。
 */

export interface MailCanvasBlock {
  id: string;
  /** 段落文本内容（支持 {{varKey}} 与 [链接文案]({{urlKey}})）。 */
  text: string;
  /** 若设置，则该段仅在对应变量非空时展示（序列化为 {{#if key}}...{{/if}}）。 */
  conditionVar?: string;
}

let blockSeq = 0;

export function createCanvasBlock(text = '', conditionVar?: string): MailCanvasBlock {
  blockSeq += 1;
  return {
    id: `blk_${Date.now().toString(36)}_${blockSeq}`,
    text,
    ...(conditionVar ? { conditionVar } : {}),
  };
}

/**
 * 将 `bodyTemplate` 按空行拆分为可编辑的画板段落块；
 * 若整段被单一 `{{#if varKey}}...{{/if}}` 包裹，自动提取为块级条件 `conditionVar`，让界面以直观徽标展示。
 */
export function parseBodyToCanvasBlocks(bodyTemplate: string): MailCanvasBlock[] {
  const rawParagraphs = bodyTemplate
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (rawParagraphs.length === 0) {
    return [createCanvasBlock('')];
  }

  return rawParagraphs.map((paragraph) => {
    const outerIf = paragraph.match(/^\{\{#if\s+([a-zA-Z0-9_]+)\}\}([\s\S]*)\{\{\/if\}\}$/);
    if (outerIf) {
      const inner = outerIf[2];
      // 确认外层 if 是成对闭合而非两个并列 if 块（若内部没有失衡的 {{/if}} 再提取）
      const openCount = (inner.match(/\{\{#if\s+/g) ?? []).length;
      const closeCount = (inner.match(/\{\{\/if\}\}/g) ?? []).length;
      if (openCount === closeCount) {
        return createCanvasBlock(inner.trim(), outerIf[1]);
      }
    }
    return createCanvasBlock(paragraph);
  });
}

/** 将画板段落块序列化回标准 `bodyTemplate` 字符串。 */
export function serializeCanvasBlocksToBody(blocks: readonly MailCanvasBlock[]): string {
  return blocks
    .map((block) => {
      const text = block.text.trim();
      if (!text) return '';
      if (block.conditionVar?.trim()) {
        return `{{#if ${block.conditionVar.trim()}}}${text}{{/if}}`;
      }
      return text;
    })
    .filter(Boolean)
    .join('\n\n');
}

export type InlineTokenSegment =
  | { type: 'text'; value: string }
  | { type: 'var'; key: string }
  | { type: 'link'; label: string; urlExpr: string };

/**
 * 将一段模板文本切分为普通文本、{{变量}} 芯片与 [文案](链接) 片段，
 * 用于画板在非聚焦态渲染彩色变量胶囊（类似 Resend / lec-doc / 飞书招聘视觉）。
 */
export function tokenizeTemplateInline(text: string): InlineTokenSegment[] {
  const segments: InlineTokenSegment[] = [];
  const regex = /(\[([^\]]+)\]\(([^)]+)\)|\{\{\s*([a-zA-Z0-9_]+)\s*\}\})/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      segments.push({ type: 'text', value: text.slice(lastIdx, match.index) });
    }
    if (match[4]) {
      segments.push({ type: 'var', key: match[4] });
    } else if (match[2] && match[3]) {
      segments.push({ type: 'link', label: match[2], urlExpr: match[3] });
    }
    lastIdx = match.index + match[0].length;
  }

  if (lastIdx < text.length) {
    segments.push({ type: 'text', value: text.slice(lastIdx) });
  }
  return segments;
}
