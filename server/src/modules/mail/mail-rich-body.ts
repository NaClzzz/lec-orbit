import { Parser } from 'htmlparser2';

export const RICH_HTML_BODY_RE = /^\s*<(p|ul|ol|hr|div|blockquote|h[1-3])\b/i;

const OMIT_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'form', 'template']);
const INLINE_TAGS = new Set(['strong', 'b', 'em', 'i', 'u', 's', 'del']);
const VARIABLE_KEY = /^[a-zA-Z0-9_]+$/;

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function trySafeHttpUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? trimmed : '';
  } catch {
    return '';
  }
}

interface Interpolation {
  readVariable: (key: string) => string;
  interpolateVariables: (text: string) => string;
  interpolatePlain: (text: string) => string;
}

interface ElementFrame {
  name: string;
  attrs: Record<string, string>;
  content: Array<{ text: string } | string>;
  hidden: boolean;
}

// The parser may emit neighboring text chunks when it decodes an entity. Interpolate
// the complete text before escaping, while keeping already rendered children separate.
function renderContent(content: ElementFrame['content'], interpolate: Interpolation): string {
  let result = '';
  let text = '';
  for (const item of content) {
    if (typeof item === 'string') {
      result += escapeHtml(interpolate.interpolateVariables(text)) + item;
      text = '';
    } else {
      text += item.text;
    }
  }
  return result + escapeHtml(interpolate.interpolateVariables(text));
}

function renderElement(frame: ElementFrame, closed: boolean, interpolate: Interpolation): string {
  const { name, attrs, content } = frame;
  const children = renderContent(content, interpolate);
  const attr = (key: string) => (attrs[key] ?? '').trim();
  const aligned = attr('style').match(/(?:^|;)\s*text-align\s*:\s*(left|center|right|justify)\s*(?:;|$)/i);
  const textAlign = aligned ? `text-align:${aligned[1].toLowerCase()};` : '';

  if (name === 'span' && VARIABLE_KEY.test(attr('data-mail-var'))) {
    return escapeHtml(interpolate.readVariable(attr('data-mail-var')));
  }
  if (name === 'div' && attr('data-mail-block') === 'info-row') {
    const label = attr('data-label');
    const key = attr('data-var');
    const value = (key ? interpolate.readVariable(key) : interpolate.interpolatePlain(attr('data-text'))).trim();
    if (!label || !value) return '';
    return `<p style="margin:0 0 10px;font-size:14.5px;line-height:1.75;color:#1f2329;"><strong style="color:#111827;">【${escapeHtml(label)}】</strong>${escapeHtml(value).replace(/\r?\n/g, '<br />')}</p>`;
  }
  if (name === 'div' && attr('data-mail-block') === 'button') {
    const label = attr('data-label') || '查看详情';
    const key = attr('data-url-var');
    const url = trySafeHttpUrl(key ? interpolate.readVariable(key) : interpolate.interpolatePlain(attr('data-href')));
    if (!url) return '';
    const rawAlign = attr('data-align').toLowerCase();
    const align = rawAlign === 'center' || rawAlign === 'right' ? rawAlign : 'left';
    return `<div style="margin:18px 0;text-align:${align};"><a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 22px;border-radius:8px;background:#1677ff;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;">${escapeHtml(label)}</a></div>`;
  }
  if (name === 'a') {
    const href = closed ? trySafeHttpUrl(interpolate.interpolateVariables(attr('href'))) : '';
    return href
      ? `<a href="${escapeHtml(href)}" style="color:#1677ff;text-decoration:underline;font-weight:500;">${children}</a>`
      : children;
  }
  if (name === 'br') return '<br />';
  if (name === 'hr') return '<hr style="border:none;border-top:1px solid #e5e7eb;margin:18px 0;" />';
  if (name === 'p') return `<p style="margin:0 0 14px;${textAlign}">${children}</p>`;
  if (name === 'h2' || name === 'h3') {
    const size = name === 'h2' ? '18px' : '16px';
    return `<${name} style="margin:18px 0 10px;font-size:${size};font-weight:700;${textAlign}">${children}</${name}>`;
  }
  if (name === 'ul' || name === 'ol') {
    return `<${name} style="margin:0 0 16px;padding-left:22px;line-height:1.8;">${children}</${name}>`;
  }
  if (name === 'li') return `<li style="margin:0 0 6px;${textAlign}">${children}</li>`;
  if (name === 'blockquote') {
    return `<blockquote style="margin:14px 0;padding:8px 14px;border-left:3px solid #3b82f6;color:#4b5563;">${children}</blockquote>`;
  }
  return INLINE_TAGS.has(name) ? `<${name}>${children}</${name}>` : children;
}

/** 输出白名单 HTML。用户值在解析后插入，并始终以文本或已验证的链接输出。 */
export function renderSafeRichBodyHtml(html: string, interpolate: Interpolation): string {
  const root: ElementFrame = { name: '', attrs: {}, content: [], hidden: false };
  const stack = [root];
  const parser = new Parser({
    onopentag(name, attrs) {
      const parent = stack[stack.length - 1];
      stack.push({ name, attrs, content: [], hidden: parent.hidden || OMIT_CONTENT.has(name) });
    },
    ontext(text) {
      const frame = stack[stack.length - 1];
      if (!frame.hidden) frame.content.push({ text });
    },
    onclosetag(_name, implied) {
      const frame = stack.pop()!;
      if (!frame.hidden) {
        const parent = stack[stack.length - 1];
        parent.content.push(renderElement(frame, !implied, interpolate));
      }
    },
  });
  parser.end(html.replace(/\u0000/g, ''));
  return renderContent(root.content, interpolate);
}
