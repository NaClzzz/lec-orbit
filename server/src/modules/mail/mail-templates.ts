import { BadRequestException } from '@nestjs/common';
import type {
  MailBannerTheme,
  MailTemplateInfoRowDef,
  MailTemplateVariableDef,
} from './entities/mail-template.entity.js';
import type {
  BuiltinMailTemplateId,
  MailTemplateDescriptor,
  RenderedMailTemplate,
} from './mail.types.js';

export const MAIL_TEMPLATE_IDS: readonly BuiltinMailTemplateId[] = [
  'recruit-offer',
  'recruit-interview',
  'recruit-result',
  'studio-notice',
];

export type MailPresetBannerTheme = 'ocean' | 'cobalt' | 'emerald' | 'slate' | 'amber';

export const MAIL_BANNER_THEMES: Record<
  MailPresetBannerTheme,
  { label: string; css: string; fallbackColor: string }
> = {
  ocean: {
    label: '字节青蓝',
    css: 'linear-gradient(125deg,#18c8c5 0%,#1677ff 56%,#3556d4 100%)',
    fallbackColor: '#1677ff',
  },
  cobalt: {
    label: '深海品牌蓝',
    css: 'linear-gradient(125deg,#1d4ed8 0%,#2563eb 52%,#0284c7 100%)',
    fallbackColor: '#2563eb',
  },
  emerald: {
    label: '通过翡翠绿',
    css: 'linear-gradient(125deg,#059669 0%,#10b981 100%)',
    fallbackColor: '#059669',
  },
  slate: {
    label: '沉稳炭灰',
    css: 'linear-gradient(125deg,#334155 0%,#475569 100%)',
    fallbackColor: '#334155',
  },
  amber: {
    label: '活力暖橙',
    css: 'linear-gradient(125deg,#d97706 0%,#ea580c 100%)',
    fallbackColor: '#d97706',
  },
};

const HEX_COLOR_RE = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;
const SAFE_CSS_GRADIENT_RE =
  /^(?:linear|radial)-gradient\(\s*[a-zA-Z0-9#%,.\s()-]+\s*\)$/i;

function normalizeHex(raw: string): string | null {
  const t = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(t)) return t.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(t)) {
    return `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}`.toLowerCase();
  }
  return null;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** 从合法的 CSS 渐变或色值字符串中提取所有颜色（支持 HEX 与 rgb/rgba），用于推导老邮箱兜底色。 */
function extractColorsFromExpression(expr: string): string[] {
  const colors: string[] = [];
  const tokenRe =
    /(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})\b|rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)/gi;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(expr)) !== null) {
    if (m[1]) {
      const hex = normalizeHex(m[1]);
      if (hex) colors.push(hex);
    } else if (m[2] && m[3] && m[4]) {
      colors.push(rgbToHex(Number(m[2]), Number(m[3]), Number(m[4])));
    }
  }
  return colors;
}

/** 校验自定义横幅配色表达式是否安全合法（杜绝 CSS/HTML 注入）。 */
export function isValidBannerThemeValue(theme: string): boolean {
  const trimmed = (theme ?? '').trim();
  if (!trimmed || trimmed.length > 256) return false;
  if (Object.prototype.hasOwnProperty.call(MAIL_BANNER_THEMES, trimmed)) return true;
  if (HEX_COLOR_RE.test(trimmed)) return true;

  // 多色 HEX 简写：如 #18c8c5,#1677ff,#3556d4（2~8 色）
  const parts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2 && parts.length <= 8 && parts.every((p) => HEX_COLOR_RE.test(p))) {
    return true;
  }

  // 标准 CSS linear-gradient(...) / radial-gradient(...)
  if (
    SAFE_CSS_GRADIENT_RE.test(trimmed) &&
    !/url\s*\(|expression\s*\(|[;"'<>\\]/i.test(trimmed)
  ) {
    const colors = extractColorsFromExpression(trimmed);
    return colors.length >= 2;
  }

  return false;
}

/**
 * 解析横幅背景色与老旧邮箱纯色兜底：
 * - 支持预设名、单色 `#RRGGBB`、多色 HEX 逗号列表、以及任意安全的 CSS `linear-gradient(...)` / `radial-gradient(...)`；
 * - 始终返回安全的 `fallbackColor`（用于 HTML `bgcolor` 与 `background-color` 兜底）。
 */
export function resolveMailBannerPaint(theme: string): {
  fallbackColor: string;
  gradientCss?: string;
} {
  const trimmed = (theme ?? '').trim();
  if (Object.prototype.hasOwnProperty.call(MAIL_BANNER_THEMES, trimmed)) {
    const preset = MAIL_BANNER_THEMES[trimmed as MailPresetBannerTheme];
    return { fallbackColor: preset.fallbackColor, gradientCss: preset.css };
  }
  const singleHex = normalizeHex(trimmed);
  if (singleHex) {
    return { fallbackColor: singleHex };
  }

  const parts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2 && parts.length <= 8 && parts.every((p) => HEX_COLOR_RE.test(p))) {
    const hexes = parts.map((p) => normalizeHex(p)!);
    const stops = hexes.map((hex, i) => `${hex} ${Math.round((i / (hexes.length - 1)) * 100)}%`);
    const mid = hexes[Math.floor(hexes.length / 2)];
    return {
      fallbackColor: mid,
      gradientCss: `linear-gradient(125deg,${stops.join(',')})`,
    };
  }

  if (
    SAFE_CSS_GRADIENT_RE.test(trimmed) &&
    !/url\s*\(|expression\s*\(|[;"'<>\\]/i.test(trimmed)
  ) {
    const colors = extractColorsFromExpression(trimmed);
    if (colors.length >= 2) {
      const mid = colors[Math.floor(colors.length / 2)];
      return {
        fallbackColor: mid,
        gradientCss: trimmed,
      };
    }
  }

  return {
    fallbackColor: MAIL_BANNER_THEMES.ocean.fallbackColor,
    gradientCss: MAIL_BANNER_THEMES.ocean.css,
  };
}

export const DEFAULT_DISCLAIMER =
  '本邮件包含乐程软件工作室（LEC Studio）招新及团队内部通知信息，仅限发送给上述收件人，请妥善保存。如您误收本邮件，请忽略或联系招新负责同学。';

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function assertSafeHttpUrl(url: string, fieldLabel: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BadRequestException(`${fieldLabel}必须是合法的 HTTP(S) 链接`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new BadRequestException(`${fieldLabel}仅允许使用 http 或 https 协议`);
  }
  return trimmed;
}

function trySafeHttpUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? trimmed : '';
  } catch {
    return '';
  }
}

const FORBIDDEN_VAR_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeStringValue(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (Array.isArray(raw)) {
    return raw
      .map((item) => String(item ?? '').replace(/\u0000/g, '').trim())
      .filter(Boolean)
      .join('\n\n');
  }
  if (typeof raw === 'boolean') return raw ? 'true' : 'false';
  return String(raw).replace(/\u0000/g, '').trim();
}

/** 构造完整的模板描述符，自动派生 requiredFields / optionalFields / sampleVars 供前后端兼容复用。 */
export function buildMailTemplateDescriptor(
  base: Omit<MailTemplateDescriptor, 'id' | 'requiredFields' | 'optionalFields' | 'sampleVars'>,
): MailTemplateDescriptor {
  const requiredFields = base.variables.filter((v) => v.required).map((v) => v.key);
  const optionalFields = base.variables.filter((v) => !v.required).map((v) => v.key);
  const sampleVars: Record<string, unknown> = {};
  for (const item of base.variables) {
    if (item.kind === 'boolean') {
      sampleVars[item.key] = item.sample !== 'false';
    } else {
      sampleVars[item.key] = item.sample;
    }
  }
  // 兼容 studio-notice 旧版调用方按 paragraphs 数组传参的示例
  if (base.code === 'studio-notice') {
    sampleVars.paragraphs = String(sampleVars.body ?? '')
      .split(/\n{2,}/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return {
    ...base,
    id: base.code,
    requiredFields,
    optionalFields,
    sampleVars,
  };
}

/**
 * 4 套系统内置官方模板（声明式定义）：
 * - 参照字节跳动 / 小红书正式 Offer 邮件的克制信函风格：顶部清爽品牌 Banner + 通透正文 + 【关键信息】条目；
 * - 队长可在「模板管理」中直接编辑覆盖它们（随时可一键恢复默认），也可基于它们复制或新建任意自定义模板。
 */
export const SYSTEM_MAIL_TEMPLATES: readonly MailTemplateDescriptor[] = [
  buildMailTemplateDescriptor({
    code: 'recruit-offer',
    name: '录用 Offer 函',
    description: '正式向通过招新考核的新同学发出乐程软件工作室录用邀请',
    defaultTag: 'lec-orbit-recruit',
    bannerTheme: 'ocean',
    bannerSubtitle: 'LEC STUDIO OFFER',
    bannerSlogan: '和有趣的人，做有挑战的事',
    subjectTemplate: '{{candidateName}}，欢迎你加入乐程软件工作室！',
    bodyTemplate: [
      '{{candidateName}}，',
      '你好，恭喜你顺利通过了 {{season}} · {{track}} 的全部招新考核。现邮件向你发出正式的录用通知，真诚地邀请你加入乐程软件工作室（LEC Studio）。',
      '在这里，我们倡导「热爱技术、动手实践、开放分享、彼此成就」的团队氛围，期待和优秀的你一起打磨真正有意思的产品与工程项目。',
      '{{#if confirmUrl}}请于截止时间前点击 [录用确认链接]({{confirmUrl}}) 完成入队确认。{{/if}}如有任何问题，欢迎随时与我们联系，期待你的加入！',
    ].join('\n\n'),
    infoRows: [
      { label: '录取方向', value: '{{track}}' },
      { label: '报到时间', value: '{{reportTime}}' },
      { label: '报到地点', value: '{{reportLocation}}' },
      { label: '新生 QQ 群', value: '{{qqGroup}}' },
      { label: '确认截止', value: '{{deadline}}' },
      { label: '入队说明', value: '{{onboardingNote}}' },
      { label: '补充说明', value: '{{extraNote}}' },
    ],
    signature: '乐程软件工作室招新组',
    disclaimer: DEFAULT_DISCLAIMER,
    isSystem: true,
    isCustomized: false,
    variables: [
      {
        key: 'candidateName',
        label: '候选人姓名',
        placeholder: '陈同学',
        sample: '陈同学',
        required: true,
      },
      {
        key: 'season',
        label: '招新批次',
        placeholder: '2026 秋季招新',
        sample: '2026 秋季招新',
        required: true,
      },
      {
        key: 'track',
        label: '录取方向',
        placeholder: '全栈开发方向 / C++ 算法方向',
        sample: '全栈开发方向',
        required: true,
        batchColumn: 'extra1',
      },
      {
        key: 'reportTime',
        label: '报到时间',
        placeholder: '2026-10-18（周日）19:00',
        sample: '2026-10-18（周日）19:00',
      },
      {
        key: 'reportLocation',
        label: '报到地点',
        placeholder: '明理楼 B305 乐程软件工作室',
        sample: '明理楼 B305 乐程软件工作室',
      },
      {
        key: 'qqGroup',
        label: '新生 QQ 群',
        placeholder: '群号（选填）',
        sample: '123456789',
      },
      {
        key: 'deadline',
        label: '确认截止时间',
        placeholder: '2026-10-18 22:00',
        sample: '2026-10-18 22:00',
        advanced: true,
      },
      {
        key: 'confirmUrl',
        label: '入队确认链接',
        placeholder: 'https://sso.lecspace.top',
        sample: 'https://sso.lecspace.top',
        kind: 'url',
        advanced: true,
      },
      {
        key: 'onboardingNote',
        label: '报到 / 破冰说明',
        placeholder: '可填写加群验证格式或首次见面会注意事项',
        sample: '',
        kind: 'textarea',
        advanced: true,
      },
      {
        key: 'extraNote',
        label: '个性化补充备注',
        placeholder: '单人或批量第 4 列专属备注',
        sample: '',
        advanced: true,
        batchColumn: 'extra2',
      },
    ],
  }),

  buildMailTemplateDescriptor({
    code: 'recruit-interview',
    name: '笔试 / 面试通知',
    description: '通知候选人笔试、机试或各轮面试的时间、地点与准备事项',
    defaultTag: 'lec-orbit-recruit',
    bannerTheme: 'cobalt',
    bannerSubtitle: 'LEC STUDIO RECRUIT',
    bannerSlogan: '{{season}} · {{stage}}',
    subjectTemplate: '【乐程软件工作室】{{season}} {{stage}}通知',
    bodyTemplate: [
      '{{candidateName}}，',
      '你好，感谢你报名参加乐程软件工作室 {{season}}。现诚挚邀请你参加本次「{{stage}}」，具体安排如下，请提前规划好时间准时参加。',
      '{{#if meetingUrl}}如为线上面试，请届时点击 [进入线上会议室]({{meetingUrl}}) 加入。{{/if}}',
      '如因课程冲突等特殊情况需要微调时间，请及时通过招新群联系负责同学。祝你发挥顺利！',
    ].join('\n\n'),
    infoRows: [
      { label: '考核环节', value: '{{stage}}' },
      { label: '报名方向', value: '{{track}}' },
      { label: '安排时间', value: '{{scheduledAt}}' },
      { label: '地点 / 方式', value: '{{location}}' },
      { label: '准备事项', value: '{{preparationNote}}' },
    ],
    signature: '乐程软件工作室招新组',
    disclaimer: DEFAULT_DISCLAIMER,
    isSystem: true,
    isCustomized: false,
    variables: [
      {
        key: 'candidateName',
        label: '候选人姓名',
        placeholder: '林同学',
        sample: '林同学',
        required: true,
      },
      {
        key: 'season',
        label: '招新批次',
        placeholder: '2026 秋季招新',
        sample: '2026 秋季招新',
        required: true,
      },
      {
        key: 'stage',
        label: '考核环节',
        placeholder: '机试 / 技术一面 / 终面',
        sample: '技术一面',
        required: true,
      },
      {
        key: 'scheduledAt',
        label: '安排时间',
        placeholder: '2026-10-12（周一）19:30',
        sample: '2026-10-12（周一）19:30',
        required: true,
        batchColumn: 'extra1',
      },
      {
        key: 'location',
        label: '地点 / 方式',
        placeholder: '明理楼 B305 乐程软件工作室',
        sample: '明理楼 B305 乐程软件工作室',
        required: true,
        batchColumn: 'extra2',
      },
      {
        key: 'track',
        label: '报名方向',
        placeholder: '前端 / 后端 / 算法',
        sample: '前端与移动端方向',
        advanced: true,
      },
      {
        key: 'meetingUrl',
        label: '线上会议链接',
        placeholder: 'https://meeting.tencent.com/...',
        sample: '',
        kind: 'url',
        advanced: true,
      },
      {
        key: 'preparationNote',
        label: '准备事项',
        placeholder: '例如：请携带个人笔记本电脑',
        sample: '请携带个人笔记本电脑，提前熟悉你的大作业或算法思路。',
        kind: 'textarea',
        advanced: true,
      },
    ],
  }),

  buildMailTemplateDescriptor({
    code: 'recruit-result',
    name: '阶段结果通知',
    description: '向候选人发送笔面试阶段通过通知或礼貌感谢信',
    defaultTag: 'lec-orbit-recruit',
    bannerTheme: 'emerald',
    bannerSubtitle: 'LEC STUDIO RECRUIT',
    bannerSlogan: '{{season}} · {{stage}}结果通知',
    subjectTemplate: '【乐程软件工作室】{{season}} {{stage}}结果通知',
    bodyTemplate: [
      '{{candidateName}}，',
      '{{summary}}',
      '再次感谢你对乐程软件工作室的关注与投入，祝你在接下来的学习与技术探索中一切顺利！',
    ].join('\n\n'),
    infoRows: [
      { label: '招新批次', value: '{{season}}' },
      { label: '考核环节', value: '{{stage}}' },
      { label: '后续安排', value: '{{nextStep}}' },
    ],
    signature: '乐程软件工作室招新组',
    disclaimer: DEFAULT_DISCLAIMER,
    isSystem: true,
    isCustomized: false,
    variables: [
      {
        key: 'candidateName',
        label: '候选人姓名',
        placeholder: '周同学',
        sample: '周同学',
        required: true,
      },
      {
        key: 'season',
        label: '招新批次',
        placeholder: '2026 秋季招新',
        sample: '2026 秋季招新',
        required: true,
      },
      {
        key: 'stage',
        label: '考核环节',
        placeholder: '初试考核 / 技术一面',
        sample: '初试考核',
        required: true,
        batchColumn: 'extra1',
      },
      {
        key: 'passed',
        label: '是否通过（关闭时自动切沉稳灰主题）',
        sample: 'true',
        kind: 'boolean',
      },
      {
        key: 'summary',
        label: '结果说明正文',
        placeholder: '填写对候选人的评估与通知正文',
        sample: '恭喜你顺利通过本轮考核！你在算法基础与工程实践上的表现获得了评审组一致认可。',
        required: true,
        kind: 'textarea',
      },
      {
        key: 'nextStep',
        label: '后续安排',
        placeholder: '下一轮通知时间或补充说明',
        sample: '下一轮面试安排将在 48 小时内另行通过邮件发送，请保持关注。',
        advanced: true,
        batchColumn: 'extra2',
      },
    ],
  }),

  buildMailTemplateDescriptor({
    code: 'studio-notice',
    name: '工作室正式通知',
    description: '面向成员或报名同学发送答辩、培训、赛事与团队公告邮件',
    defaultTag: 'lec-orbit-notice',
    bannerTheme: 'cobalt',
    bannerSubtitle: 'LEC STUDIO 正式通知',
    bannerSlogan: '{{title}}',
    subjectTemplate: '【乐程软件工作室】{{title}}',
    bodyTemplate: [
      '{{#if recipientName}}{{recipientName}}，{{/if}}',
      '{{body}}',
      '{{#if actionUrl}}点击 [{{#if actionLabel}}{{actionLabel}}{{/if}}{{#unless actionLabel}}查看详情{{/unless}}]({{actionUrl}}) 获取完整内容。{{/if}}',
    ].join('\n\n'),
    infoRows: [],
    signature: '乐程软件工作室',
    disclaimer: DEFAULT_DISCLAIMER,
    isSystem: true,
    isCustomized: false,
    variables: [
      {
        key: 'recipientName',
        label: '收件人称呼（选填）',
        placeholder: '各位同学 / 陈同学',
        sample: '各位同学',
      },
      {
        key: 'title',
        label: '通知标题',
        placeholder: '大一 C/C++ 大作业中期答辩安排',
        sample: '大一 C/C++ 大作业中期答辩安排',
        required: true,
      },
      {
        key: 'body',
        label: '正文内容（空行分段）',
        placeholder: '输入通知正文段落',
        sample:
          '本学期大作业中期答辩将于本周六下午 14:00 开始，请提前将代码推送至 GitHub 仓库并整理演示说明。\n\n具体答辩分组与顺序已同步至 Orbit 团队日程，请按时到场签到。',
        required: true,
        kind: 'textarea',
      },
      {
        key: 'actionLabel',
        label: '链接文字（选填）',
        placeholder: '查看工作室文档',
        sample: '查看工作室文档',
        advanced: true,
      },
      {
        key: 'actionUrl',
        label: '详情链接（选填）',
        placeholder: 'https://doc.lecspace.top',
        sample: 'https://doc.lecspace.top',
        kind: 'url',
        advanced: true,
      },
      {
        key: 'footerNote',
        label: '页脚附言（选填）',
        placeholder: '覆盖默认底部免责声明',
        sample: '',
        advanced: true,
      },
    ],
  }),
];

const SYSTEM_TEMPLATE_MAP = new Map<string, MailTemplateDescriptor>(
  SYSTEM_MAIL_TEMPLATES.map((tpl) => [tpl.code, tpl]),
);

export const MAIL_TEMPLATE_DESCRIPTORS: readonly MailTemplateDescriptor[] = SYSTEM_MAIL_TEMPLATES;

export function getSystemMailTemplate(code: string): MailTemplateDescriptor | undefined {
  return SYSTEM_TEMPLATE_MAP.get(code);
}

export function getDefaultTagForTemplate(templateId: string): string {
  return SYSTEM_TEMPLATE_MAP.get(templateId)?.defaultTag ?? 'lec-orbit-recruit';
}

/**
 * 轻量条件块展开：
 * - `{{#if key}}...{{/if}}`：当 key 对应值非空（且非 boolean false）时保留块内容；
 * - `{{#unless key}}...{{/unless}}`：当 key 对应值为空时保留块内容；
 * 从最内层循环展开，支持简单单层嵌套（如 confirmUrl 内嵌套 deadline）。
 */
function readVar(values: Record<string, string>, key: string): string {
  if (FORBIDDEN_VAR_KEYS.has(key)) return '';
  return Object.prototype.hasOwnProperty.call(values, key)
    ? (values[key] ?? '').replace(/\u0000/g, '')
    : '';
}

function resolveConditionalBlocks(
  template: string,
  values: Record<string, string>,
): string {
  let output = template;
  // 使用负向前瞻从最内层向最外层展开，防止嵌套 {{#if}} 跨块错配
  const ifRegex = /\{\{#if\s+([a-zA-Z0-9_]+)\}\}((?:(?!\{\{#(?:if|unless)\b)[\s\S])*?)\{\{\/if\}\}/g;
  const unlessRegex = /\{\{#unless\s+([a-zA-Z0-9_]+)\}\}((?:(?!\{\{#(?:if|unless)\b)[\s\S])*?)\{\{\/unless\}\}/g;

  for (let pass = 0; pass < 4; pass += 1) {
    let changed = false;
    const nextIf = output.replace(ifRegex, (_match, key: string, inner: string) => {
      changed = true;
      const val = readVar(values, key).trim();
      return val && val !== 'false' ? inner : '';
    });
    const nextUnless = nextIf.replace(unlessRegex, (_match, key: string, inner: string) => {
      changed = true;
      const val = readVar(values, key).trim();
      return !val || val === 'false' ? inner : '';
    });
    output = nextUnless;
    if (!changed) break;
  }
  return output;
}

function interpolateVarsOnly(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => readVar(values, key));
}

function interpolatePlain(template: string, values: Record<string, string>): string {
  const expanded = resolveConditionalBlocks(template, values);
  const linkRegex = /\[([^\]]+)\]\(([^)]*)\)/g;
  let result = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = linkRegex.exec(expanded)) !== null) {
    if (match.index > lastIndex) {
      result += interpolateVarsOnly(expanded.slice(lastIndex, match.index), values);
    }
    const label = interpolateVarsOnly(match[1], values);
    const url = interpolateVarsOnly(match[2], values);
    const safe = trySafeHttpUrl(url);
    result += safe ? `${label}（${safe}）` : label;
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < expanded.length) {
    result += interpolateVarsOnly(expanded.slice(lastIndex), values);
  }
  return result;
}

function interpolateParagraphHtml(paragraph: string, values: Record<string, string>): string {
  const expanded = resolveConditionalBlocks(paragraph, values);
  const linkRegex = /\[([^\]]+)\]\(([^)]*)\)/g;
  let result = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = linkRegex.exec(expanded)) !== null) {
    const before = expanded.slice(lastIndex, match.index);
    if (before) {
      result += escapeHtml(interpolateVarsOnly(before, values)).replace(/\r?\n/g, '<br />');
    }
    const label = escapeHtml(interpolateVarsOnly(match[1], values));
    const safeUrl = trySafeHttpUrl(interpolateVarsOnly(match[2], values));
    if (safeUrl) {
      result += `<a href="${escapeHtml(safeUrl)}" style="color:#1677ff;text-decoration:underline;font-weight:500;">${label}</a>`;
    } else {
      result += label;
    }
    lastIndex = match.index + match[0].length;
  }

  const tail = expanded.slice(lastIndex);
  if (tail) {
    result += escapeHtml(interpolateVarsOnly(tail, values)).replace(/\r?\n/g, '<br />');
  }
  return result;
}

function wrapLetterLayout(params: {
  bannerFallbackColor: string;
  bannerGradientCss?: string;
  bannerSubtitle: string;
  bannerSlogan: string;
  bodyHtml: string;
  signature: string;
  disclaimer?: string;
}): string {
  const disclaimer = params.disclaimer?.trim() || DEFAULT_DISCLAIMER;
  const bgStyle = params.bannerGradientCss
    ? `background-color:${params.bannerFallbackColor};background-image:${params.bannerGradientCss};`
    : `background-color:${params.bannerFallbackColor};`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
</head>
<body style="margin:0;padding:0;background:#ffffff;color:#1f2329;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei','Helvetica Neue',Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:#ffffff;padding:20px 16px 32px;">
    <tr>
      <td align="center">
        <table role="presentation" cellpadding="0" cellspacing="0" width="580" style="max-width:580px;width:100%;">
          <tr>
            <td bgcolor="${params.bannerFallbackColor}" style="border-radius:10px;overflow:hidden;${bgStyle}padding:22px 20px;text-align:center;">
              <div style="font-size:11.5px;font-weight:600;letter-spacing:1.2px;color:rgba(255,255,255,0.88);margin-bottom:6px;">${escapeHtml(params.bannerSubtitle)}</div>
              <div style="font-size:17px;font-weight:700;letter-spacing:0.4px;color:#ffffff;line-height:1.4;">${escapeHtml(params.bannerSlogan)}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:26px 4px 16px;font-size:15px;line-height:1.85;color:#1f2329;">
              ${params.bodyHtml}
              <p style="margin:26px 0 0;font-weight:600;color:#1f2329;">${escapeHtml(params.signature)}</p>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 4px 0;border-top:1px solid #e5e7eb;font-size:12px;line-height:1.7;color:#86909c;">
              <div>${escapeHtml(disclaimer)}</div>
              <div style="margin-top:6px;">LEC 乐程软件工作室 · lecspace.top</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * 基于任意声明式模板定义（系统预设或队长自定义）执行严格变量校验与双格式渲染。
 */
const RICH_HTML_BODY_RE = /^\s*<(p|ul|ol|hr|div|blockquote|h[1-3])\b/i;

function extractSafeTextAlign(attrs: string): string {
  const match = attrs.match(/text-align\s*:\s*(left|center|right|justify)/i);
  return match ? `text-align:${match[1].toLowerCase()};` : '';
}

function decodeBasicHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function readAttr(attrs: string, name: string): string {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = attrs.match(re);
  return decodeBasicHtmlEntities(m?.[1] ?? m?.[2] ?? '');
}

/**
 * 服务端富文本邮件安全清洗与插值器（与前端 mailTemplates.ts 同构）：
 * 仅放行邮件安全白名单标签与对齐样式，支持 info-row 与 button 通用块组件，剥离脚本与事件属性。
 */
function renderSafeRichBodyHtml(rawHtml: string, values: Record<string, string>): string {
  // 先剔除输入自带的 NUL 字符，并用本次调用专属随机令牌前缀生成占位符，单遍还原彻底阻断占位符伪造注入
  const nonce = Math.random().toString(36).slice(2, 10);
  let html = resolveConditionalBlocks(rawHtml.replace(/\u0000/g, ''), values);
  html = html.replace(/<(script|style|iframe|object|embed|form)\b[\s\S]*?<\/\1>/gi, '');

  const blockPlaceholders: string[] = [];
  const varPlaceholders: string[] = [];
  html = html.replace(
    /<div\b([^>]*data-mail-block=["'](?:info-row|button)["'][^>]*)>(?:[\s\S]*?<\/div>)?/gi,
    (_m, attrs: string) => {
      const kind = readAttr(attrs, 'data-mail-block');
      let rendered = '';

      if (kind === 'info-row') {
        const label = readAttr(attrs, 'data-label').trim();
        const varKey = readAttr(attrs, 'data-var').trim();
        const rawText = readAttr(attrs, 'data-text').trim();
        const resolvedVal = varKey
          ? readVar(values, varKey).trim()
          : interpolatePlain(rawText, values).trim();
        if (label && resolvedVal) {
          rendered = `<p style="margin:0 0 10px;font-size:14.5px;line-height:1.75;color:#1f2329;"><strong style="color:#111827;">【${escapeHtml(label)}】</strong>${escapeHtml(resolvedVal).replace(/\r?\n/g, '<br />')}</p>`;
        }
      } else if (kind === 'button') {
        const label = readAttr(attrs, 'data-label').trim() || '查看详情';
        const urlVar = readAttr(attrs, 'data-url-var').trim();
        const rawHref = readAttr(attrs, 'data-href').trim();
        const alignRaw = readAttr(attrs, 'data-align').trim().toLowerCase();
        const align = alignRaw === 'center' || alignRaw === 'right' ? alignRaw : 'left';
        const candidateUrl = urlVar
          ? readVar(values, urlVar).trim()
          : interpolatePlain(rawHref, values).trim();
        const safeUrl = trySafeHttpUrl(candidateUrl);
        if (safeUrl) {
          rendered = `<div style="margin:18px 0;text-align:${align};"><a href="${escapeHtml(safeUrl)}" style="display:inline-block;padding:10px 22px;border-radius:8px;background:#1677ff;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;">${escapeHtml(label)}</a></div>`;
        }
      }

      const token = `\u0000MAILBLK_${nonce}_${blockPlaceholders.length}\u0000`;
      blockPlaceholders.push(rendered);
      return token;
    },
  );

  // 将原子变量芯片转为独立占位令牌，避免芯片插值结果中包含 {{otherVar}} 时被后续纯文本扫描二次插值
  html = html.replace(
    /<span\b[^>]*data-mail-var=["']([a-zA-Z0-9_]+)["'][^>]*>[\s\S]*?<\/span>/gi,
    (_m, key: string) => {
      const token = `\u0000MAILVAR_${nonce}_${varPlaceholders.length}\u0000`;
      varPlaceholders.push(escapeHtml(readVar(values, key)));
      return token;
    },
  );

  const tokenRegex = /(<\/?[a-zA-Z][a-zA-Z0-9]*\b[^>]*\/?>)|([^<]+)/g;
  const out: string[] = [];
  let skipAnchorCloseDepth = 0;

  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(html)) !== null) {
    if (match[2] !== undefined) {
      const decoded = decodeBasicHtmlEntities(match[2]);
      const interpolated = decoded.replace(
        /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
        (_m, key: string) => readVar(values, key),
      );
      out.push(escapeHtml(interpolated));
      continue;
    }

    const rawTag = match[1];
    const tagMatch = rawTag.match(/^<(\/?)([a-zA-Z][a-zA-Z0-9]*)([\s\S]*?)(\/?)>$/);
    if (!tagMatch) continue;

    const isClose = tagMatch[1] === '/';
    const tag = tagMatch[2].toLowerCase();
    const attrs = tagMatch[3] ?? '';

    if (tag === 'br') {
      out.push('<br />');
      continue;
    }
    if (tag === 'hr') {
      out.push('<hr style="border:none;border-top:1px solid #e5e7eb;margin:18px 0;" />');
      continue;
    }
    if (tag === 'a') {
      if (isClose) {
        if (skipAnchorCloseDepth > 0) skipAnchorCloseDepth -= 1;
        else out.push('</a>');
        continue;
      }
      const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const rawHref = decodeBasicHtmlEntities(hrefMatch?.[1] ?? hrefMatch?.[2] ?? '');
      const resolvedHref = rawHref.replace(
        /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
        (_m, key: string) => readVar(values, key),
      );
      const safeHref = trySafeHttpUrl(resolvedHref);
      if (safeHref) {
        out.push(
          `<a href="${escapeHtml(safeHref)}" style="color:#1677ff;text-decoration:underline;font-weight:500;">`,
        );
      } else {
        skipAnchorCloseDepth += 1;
      }
      continue;
    }
    if (tag === 'p') {
      out.push(isClose ? '</p>' : `<p style="margin:0 0 14px;${extractSafeTextAlign(attrs)}">`);
      continue;
    }
    if (tag === 'h2' || tag === 'h3') {
      if (isClose) {
        out.push(`</${tag}>`);
      } else {
        const size = tag === 'h2' ? '18px' : '16px';
        out.push(
          `<${tag} style="margin:18px 0 10px;font-size:${size};font-weight:700;${extractSafeTextAlign(attrs)}">`,
        );
      }
      continue;
    }
    if (tag === 'ul' || tag === 'ol') {
      out.push(
        isClose
          ? `</${tag}>`
          : `<${tag} style="margin:0 0 16px;padding-left:22px;line-height:1.8;">`,
      );
      continue;
    }
    if (tag === 'li') {
      out.push(isClose ? '</li>' : `<li style="margin:0 0 6px;${extractSafeTextAlign(attrs)}">`);
      continue;
    }
    if (tag === 'blockquote') {
      out.push(
        isClose
          ? '</blockquote>'
          : '<blockquote style="margin:14px 0;padding:8px 14px;border-left:3px solid #3b82f6;color:#4b5563;">',
      );
      continue;
    }
    if (['strong', 'b', 'em', 'i', 'u', 's', 'del'].includes(tag)) {
      out.push(isClose ? `</${tag}>` : `<${tag}>`);
    }
  }

  // 单遍还原变量与块占位符，避免第一遍插值产物伪造第二遍的占位令牌
  const restoreRegex = new RegExp(`\\u0000MAIL(VAR|BLK)_${nonce}_(\\d+)\\u0000`, 'g');
  return out.join('').replace(restoreRegex, (_m, kind: string, idxStr: string) => {
    const idx = Number(idxStr);
    return kind === 'VAR' ? (varPlaceholders[idx] ?? '') : (blockPlaceholders[idx] ?? '');
  });
}

function richHtmlToPlainText(renderedHtml: string): string {
  return decodeBasicHtmlEntities(
    renderedHtml
      .replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '$2（$1）')
      .replace(/<hr\b[^>]*\/?>/gi, '\n---\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li\b[^>]*>/gi, '• ')
      .replace(/<\/(p|div|h2|h3|li|blockquote)>/gi, '\n\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function renderDynamicMailTemplate(
  template: MailTemplateDescriptor,
  rawVars: Record<string, unknown>,
  subjectOverride?: string,
): RenderedMailTemplate {
  const inputVars: Record<string, unknown> = { ...(rawVars ?? {}) };

  // 向后兼容 studio-notice 旧版按 paragraphs: string[] 传参
  if (
    template.code === 'studio-notice' &&
    !inputVars.body &&
    Array.isArray(inputVars.paragraphs)
  ) {
    inputVars.body = normalizeStringValue(inputVars.paragraphs);
  }

  // 使用无原型对象存储变量值，杜绝 {{constructor}} / {{#if toString}} / __proto__ 污染
  const values: Record<string, string> = Object.create(null) as Record<string, string>;
  const normalizedVars: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

  for (const def of template.variables) {
    if (FORBIDDEN_VAR_KEYS.has(def.key)) continue;
    const raw = Object.prototype.hasOwnProperty.call(inputVars, def.key) ? inputVars[def.key] : undefined;
    if (def.kind === 'boolean') {
      const boolVal =
        typeof raw === 'boolean'
          ? raw
          : raw === undefined || raw === null
            ? def.sample !== 'false'
            : String(raw).toLowerCase() !== 'false';
      values[def.key] = boolVal ? 'true' : 'false';
      normalizedVars[def.key] = boolVal;
      continue;
    }

    const strVal = normalizeStringValue(raw);
    if (def.required && !strVal) {
      throw new BadRequestException(`缺少必填参数：${def.label}（${def.key}）`);
    }
    if (def.kind === 'url' && strVal) {
      const safe = assertSafeHttpUrl(strVal, def.label);
      values[def.key] = safe;
      normalizedVars[def.key] = safe;
    } else {
      values[def.key] = strVal;
      if (strVal) {
        normalizedVars[def.key] = strVal;
      }
    }
  }

  // 同时保留用户传入但未在变量表声明的额外键值（只转字符串并过滤原型链保留字与 NUL 字节，防止 jsonb 写入异常）
  for (const [k, v] of Object.entries(inputVars)) {
    if (FORBIDDEN_VAR_KEYS.has(k)) continue;
    if (Object.prototype.hasOwnProperty.call(values, k)) continue;
    if (v === null || v === undefined) continue;
    const strVal = normalizeStringValue(v);
    if (strVal) {
      values[k] = strVal;
      normalizedVars[k] = strVal;
    }
  }

  // recruit-result 未通过时自动切沉稳灰主题，保持克制尊重
  const effectiveTheme: MailBannerTheme =
    template.code === 'recruit-result' && normalizedVars.passed === false
      ? 'slate'
      : template.bannerTheme;

  const bannerPaint = resolveMailBannerPaint(effectiveTheme);
  const bannerSubtitle = interpolatePlain(template.bannerSubtitle, values).trim() || 'LEC STUDIO';
  const bannerSlogan = interpolatePlain(template.bannerSlogan, values).trim() || template.name;

  const subject =
    subjectOverride?.trim() || interpolatePlain(template.subjectTemplate, values).trim() || template.name;

  let bodyMainHtml = '';
  let bodyPlainText = '';

  if (RICH_HTML_BODY_RE.test(template.bodyTemplate)) {
    bodyMainHtml = renderSafeRichBodyHtml(template.bodyTemplate, values);
    bodyPlainText = richHtmlToPlainText(bodyMainHtml);
  } else {
    const rawParagraphs = resolveConditionalBlocks(template.bodyTemplate, values)
      .split(/\r?\n\s*\r?\n/)
      .map((p) => p.trim())
      .filter(Boolean);

    bodyMainHtml = rawParagraphs
      .map(
        (p, idx) =>
          `<p style="margin:${idx === 0 ? '0 0 18px' : '0 0 16px'};">${interpolateParagraphHtml(p, values)}</p>`,
      )
      .join('\n');

    bodyPlainText = rawParagraphs
      .map((p) => interpolatePlain(p, values).trim())
      .filter(Boolean)
      .join('\n\n');
  }

  // 渲染【关键信息】行（插值后值为空自动跳过）
  const renderedInfoRows = template.infoRows
    .map((row) => ({
      label: row.label.trim(),
      value: interpolatePlain(row.value, values).trim(),
    }))
    .filter((row) => row.label && row.value);

  const infoRowsHtml =
    renderedInfoRows.length > 0
      ? `<div style="margin:22px 0 0;">${renderedInfoRows
          .map(
            (row) =>
              `<p style="margin:0 0 10px;font-size:14.5px;line-height:1.75;color:#1f2329;"><strong style="color:#111827;">【${escapeHtml(row.label)}】</strong>${escapeHtml(row.value).replace(/\r?\n/g, '<br />')}</p>`,
          )
          .join('')}</div>`
      : '';

  const disclaimerOverride = values.footerNote?.trim() || template.disclaimer;
  const htmlBody = wrapLetterLayout({
    bannerFallbackColor: bannerPaint.fallbackColor,
    bannerGradientCss: bannerPaint.gradientCss,
    bannerSubtitle,
    bannerSlogan,
    bodyHtml: `${bodyMainHtml}${infoRowsHtml}`,
    signature: interpolatePlain(template.signature, values).trim() || '乐程软件工作室',
    disclaimer: disclaimerOverride,
  });

  const textLines = [
    ...(bodyPlainText ? [bodyPlainText] : []),
    ...(renderedInfoRows.length > 0
      ? ['', ...renderedInfoRows.map((row) => `【${row.label}】${row.value}`)]
      : []),
    '',
    interpolatePlain(template.signature, values).trim() || '乐程软件工作室',
  ];

  return {
    templateId: template.code,
    subject,
    htmlBody,
    textBody: textLines.join('\n'),
    normalizedVars,
  };
}

/**
 * 兼容既有调用的同步渲染入口（查找系统内置模板并调用统一渲染引擎）。
 */
export function renderMailTemplate(
  templateId: string,
  rawVars: Record<string, unknown>,
  subjectOverride?: string,
): RenderedMailTemplate {
  const tpl = SYSTEM_TEMPLATE_MAP.get(templateId);
  if (!tpl) {
    throw new BadRequestException(`不支持的邮件模板：${templateId}`);
  }
  return renderDynamicMailTemplate(tpl, rawVars, subjectOverride);
}
