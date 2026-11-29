import { describe, expect, it } from 'bun:test';
import { parseMailBatchRecipients } from '../src/shared/mailBatchParser';
import {
  bodyTemplateToEditorHtml,
  buildServerVarsForTemplate,
  createBlankTemplateDraft,
  editorHtmlToSubjectTemplate,
  extractReferencedVariableKeys,
  isValidMailLink,
  mergeTemplateVariableValues,
  renderTemplatePreview,
  subjectTemplateToEditorHtml,
  SYSTEM_MAIL_TEMPLATES,
} from '../src/shared/mailTemplates';

describe('邮件编辑器链接校验', () => {
  it.each([
    'https://example.invalid/join',
    '{{baseUrl}}',
    '{{ baseUrl }}/join?code={{ code }}#details',
    '{{baseUrl}}?code={{code}}',
    'https://{{host}}/join/{{code}}',
  ])('接受完整或组合变量链接：%s', (href) => {
    expect(isValidMailLink(href)).toBe(true);
  });

  it.each(['', '/join?code={{code}}', '//{{host}}/join', 'javascript:{{code}}', 'data:text/plain,{{code}}', '{{}}/join']) (
    '拒绝无法展开为 HTTP(S) 链接的写法：%s',
    (href) => expect(isValidMailLink(href)).toBe(false),
  );
});

describe('mailTemplates 同构声明式模板引擎与零延迟预览', () => {
  it('即使表单完全为空，4 套系统模板也能自动用示例值渲染出完整信函预览', () => {
    expect(SYSTEM_MAIL_TEMPLATES.length).toBe(4);
    for (const tpl of SYSTEM_MAIL_TEMPLATES) {
      const preview = renderTemplatePreview(tpl, {}, { useSampleFallback: true });
      expect(preview.usingPlaceholders).toBe(true);
      expect(preview.subject.length).toBeGreaterThan(4);
      expect(preview.htmlBody).toContain('乐程软件工作室');
      expect(preview.textBody.length).toBeGreaterThan(10);
    }
  });

  it('Offer 模板支持关键信息条目渲染，并严格拦截 XSS 与 javascript: 危险链接', () => {
    const offerTpl = SYSTEM_MAIL_TEMPLATES.find((t) => t.code === 'recruit-offer')!;
    const preview = renderTemplatePreview(
      offerTpl,
      {
        candidateName: '<script>alert(1)</script>张同学',
        season: '2026 春招',
        track: '前端方向',
        reportTime: '2026-09-10 19:00',
        reportLocation: '明理楼 C301',
        qqGroup: '123456789',
        confirmUrl: 'javascript:alert(1)',
      },
      { useSampleFallback: true },
    );

    expect(preview.usingPlaceholders).toBe(false);
    expect(preview.subject).toBe('<script>alert(1)</script>张同学，欢迎你加入乐程软件工作室！');
    expect(preview.htmlBody).toContain('&lt;script&gt;alert(1)&lt;/script&gt;张同学');
    expect(preview.htmlBody).not.toContain('<script>');
    expect(preview.htmlBody).not.toContain('javascript:alert(1)');
    expect(preview.htmlBody).toContain('【报到时间】');
    expect(preview.htmlBody).toContain('【报到地点】');
    expect(preview.htmlBody).toContain('【新生 QQ 群】');
  });

  it('buildServerVarsForTemplate 仅组装用户真实输入并合并收件人与批量列覆盖', () => {
    const offerTpl = SYSTEM_MAIL_TEMPLATES.find((t) => t.code === 'recruit-offer')!;
    const vars = buildServerVarsForTemplate(
      offerTpl,
      {
        season: '2026 秋招',
        track: '默认前端方向',
        reportTime: '2026-10-08 19:30',
      },
      '李同学',
      { extra1: 'AI 工程方向', extra2: '请携带笔记本电脑' },
    );

    expect(vars).toEqual({
      candidateName: '李同学',
      season: '2026 秋招',
      track: 'AI 工程方向',
      reportTime: '2026-10-08 19:30',
      extraNote: '请携带笔记本电脑',
    });

    const mappedVars = buildServerVarsForTemplate(
      offerTpl,
      { season: '2026 秋招', track: '默认方向' },
      '王同学',
      {
        mappedVars: {
          track: '后端方向',
          reportTime: '周六 14:00',
          reportLocation: '明理楼 B305',
        },
      },
    );
    expect(mappedVars).toEqual({
      candidateName: '王同学',
      season: '2026 秋招',
      track: '后端方向',
      reportTime: '周六 14:00',
      reportLocation: '明理楼 B305',
    });
  });

  it('表头映射模式未含 extraNote 或某列留空时，不回退 extra1/extra2 串列污染，且预览与实发变量合并完全一致', () => {
    const offerTpl = SYSTEM_MAIL_TEMPLATES.find((t) => t.code === 'recruit-offer')!;
    const offerBatch = parseMailBatchRecipients(
      [
        '邮箱,候选人姓名,招新批次,录取方向,报到时间,报到地点',
        'alice@qq.com,陈同学,2026 秋招,全栈开发方向,周日 19:00,明理楼 B305',
      ].join('\n'),
      offerTpl.variables,
    );
    const offerRow = offerBatch.validRows[0]!;
    const offerFormValues = { season: '默认批次', track: '默认方向' };
    const offerServerVars = buildServerVarsForTemplate(offerTpl, offerFormValues, offerRow.name, offerRow);
    const offerPreviewVars = mergeTemplateVariableValues(offerTpl, offerFormValues, offerRow.name, offerRow);

    expect(offerServerVars).toEqual(offerPreviewVars);
    expect(offerServerVars).toEqual({
      candidateName: '陈同学',
      season: '2026 秋招',
      track: '全栈开发方向',
      reportTime: '周日 19:00',
      reportLocation: '明理楼 B305',
    });
    // 未提供 extraNote 列时绝不把录取方向静默注入 extraNote
    expect(offerServerVars.extraNote).toBeUndefined();

    // 即使手动带入 extra1/extra2，只要 mappingMode === 'header' 也禁止回退覆写留空列
    const interviewTpl = SYSTEM_MAIL_TEMPLATES.find((t) => t.code === 'recruit-interview')!;
    const interviewBatch = parseMailBatchRecipients(
      [
        '邮箱,候选人姓名,招新批次,考核环节,安排时间,地点 / 方式',
        'bob@qq.com,李同学,2026 秋招,技术一面,,',
      ].join('\n'),
      interviewTpl.variables,
    );
    const interviewRow = interviewBatch.validRows[0]!;
    expect(interviewRow.mappingMode).toBe('header');
    expect(interviewRow.extra1).toBe('');
    expect(interviewRow.extra2).toBe('');
    const interviewFormValues = {
      season: '默认批次',
      stage: '默认环节',
      scheduledAt: '表单默认时间',
      location: '表单默认地点',
    };
    const interviewVars = buildServerVarsForTemplate(interviewTpl, interviewFormValues, interviewRow.name, {
      ...interviewRow,
      extra1: '不应注入的列1',
      extra2: '不应注入的列2',
    });
    expect(interviewVars).toEqual({
      candidateName: '李同学',
      season: '2026 秋招',
      stage: '技术一面',
      scheduledAt: '表单默认时间',
      location: '表单默认地点',
    });
  });

  it('extractReferencedVariableKeys 可自动识别主题、正文、条件块与信息行中的所有变量', () => {
    const draft = createBlankTemplateDraft();
    const keys = extractReferencedVariableKeys(draft);
    expect(keys).toEqual(expect.arrayContaining(['candidateName', 'topic', 'eventTime', 'eventLocation']));
  });

  it('支持 TipTap 富文本对齐、列表、原子变量芯片安全渲染，并剥离 script 与危险链接', () => {
    const offerTpl = SYSTEM_MAIL_TEMPLATES.find((t) => t.code === 'recruit-offer')!;
    const richTpl = {
      ...offerTpl,
      bodyTemplate:
        '<p style="text-align: center"><strong>你好 <span data-mail-var="candidateName">{{candidateName}}</span></strong></p><ul><li>方向：<span data-mail-var="track">{{track}}</span></li></ul><p><a href="{{extraNote}}/join">危险链接</a> <a href="{{confirmUrl}}/join?track={{track}}">确认链接</a></p><script>alert(1)</script>',
    };

    const preview = renderTemplatePreview(
      richTpl,
      {
        candidateName: '<b>陈同学</b>',
        season: '2026 秋招',
        track: '全栈方向',
        confirmUrl: 'https://sso.lecspace.top',
        extraNote: 'javascript:alert(1)',
      },
      { useSampleFallback: false },
    );

    expect(preview.htmlBody).toContain('text-align:center;');
    expect(preview.htmlBody).toContain('<strong>你好 &lt;b&gt;陈同学&lt;/b&gt;</strong>');
    expect(preview.htmlBody).toContain('<ul style="margin:0 0 16px;padding-left:22px;line-height:1.8;">');
    expect(preview.htmlBody).toContain('href="https://sso.lecspace.top/join?track=全栈方向"');
    expect(preview.htmlBody).toContain('危险链接');
    expect(preview.htmlBody).not.toContain('href="javascript:');
    expect(preview.htmlBody).not.toContain('<script>');
    expect(preview.textBody).toContain('• 方向：全栈方向');

    const subjHtml = subjectTemplateToEditorHtml('{{candidateName}}，欢迎加入！');
    expect(subjHtml).toContain('data-mail-var="candidateName"');
    expect(editorHtmlToSubjectTemplate(subjHtml)).toBe('{{candidateName}}，欢迎加入！');

    const bodyEditorHtml = bodyTemplateToEditorHtml('你好 {{candidateName}}', [
      { label: '报到时间', value: '{{reportTime}}' },
    ]);
    expect(bodyEditorHtml).toContain('data-mail-var="candidateName"');
    expect(bodyEditorHtml).toContain('data-mail-block="info-row"');
    expect(bodyEditorHtml).toContain('data-var="reportTime"');
  });

  it('通用块级组件 info-row 与 button 正常渲染并在变量为空时自动隐藏', () => {
    const offerTpl = SYSTEM_MAIL_TEMPLATES.find((t) => t.code === 'recruit-offer')!;
    const blockTpl = {
      ...offerTpl,
      infoRows: [],
      bodyTemplate: [
        '<p>你好 <span data-mail-var="candidateName">{{candidateName}}</span></p>',
        '<div data-mail-block="info-row" data-label="报到时间" data-var="reportTime" data-text=""></div>',
        '<div data-mail-block="info-row" data-label="新生群" data-var="qqGroup" data-text=""></div>',
        '<div data-mail-block="button" data-label="立即确认" data-url-var="confirmUrl" data-href="" data-align="center"></div>',
      ].join(''),
    };

    const preview = renderTemplatePreview(
      blockTpl,
      {
        candidateName: '陈同学',
        season: '2026 秋招',
        track: '全栈方向',
        reportTime: '周日 19:00',
        qqGroup: '',
        confirmUrl: 'https://sso.lecspace.top',
      },
      { useSampleFallback: false },
    );

    expect(preview.htmlBody).toContain('【报到时间】');
    expect(preview.htmlBody).toContain('周日 19:00');
    expect(preview.htmlBody).not.toContain('【新生群】');
    expect(preview.htmlBody).toContain('text-align:center;');
    expect(preview.htmlBody).toContain('立即确认');
    expect(preview.htmlBody).toContain('https://sso.lecspace.top');
  });

  it('先展开条件块，保留属性内大于号，并将未闭合链接降为文本', () => {
    const template = {
      ...SYSTEM_MAIL_TEMPLATES[0],
      variables: [{ key: 'show', label: '显示', sample: '' }],
      bodyTemplate: '{{#if show}}<div data-mail-block="info-row" data-label="得分 > 90" data-text="已通过 -> 下一步"></div>{{/if}}' +
        '<p><a href="https://lecspace.top">未闭合链接</p><p>后续正文</p>',
    };
    const preview = renderTemplatePreview(template, { show: 'true' }, { useSampleFallback: false });
    expect(preview.htmlBody).toContain('得分 &gt; 90');
    expect(preview.htmlBody).toContain('已通过 -&gt; 下一步');
    expect(preview.htmlBody).toContain('未闭合链接</p>');
    expect(preview.htmlBody).not.toContain('href="https://lecspace.top"');
    expect(preview.textBody).toContain('后续正文');
  });

  it('预览保留正式渲染支持的未声明页脚变量并安全转义', () => {
    const template = { ...SYSTEM_MAIL_TEMPLATES[0], variables: [], bodyTemplate: '{{footerNote}}' };
    const preview = renderTemplatePreview(template, { footerNote: '追加 <说明>\u0000' });
    expect(preview.htmlBody).toContain('追加 &lt;说明&gt;');
    expect(preview.textBody).toContain('追加 <说明>');
    expect(preview.htmlBody).not.toContain('\u0000');
  });

  it('预览忽略空扩展变量，并保留未填写字段的示例和默认值', () => {
    const template = {
      ...SYSTEM_MAIL_TEMPLATES[0],
      disclaimer: '默认页脚',
      bodyTemplate: '{{visible}} {{label}} {{extraNote}}',
      variables: [
        { key: 'visible', label: '显示', kind: 'boolean' as const, sample: 'false' },
        { key: 'label', label: '名称', sample: '示例名称' },
      ],
    };
    const preview = renderTemplatePreview(template, {
      visible: null as never,
      footerNote: undefined as never,
      extraNote: null as never,
    });
    expect(preview.htmlBody).toContain('默认页脚');
    expect(preview.textBody).toContain('false 示例名称');
    expect(preview.textBody).not.toContain('null');
    expect(preview.htmlBody).not.toContain('undefined');
  });

  it('头封输出 bgcolor 与 background-color 兼容兜底，并支持多色渐变与完整 CSS 渐变安全解析', () => {
    const offerTpl = SYSTEM_MAIL_TEMPLATES.find((t) => t.code === 'recruit-offer')!;

    const solidPreview = renderTemplatePreview(
      { ...offerTpl, bannerTheme: '#2563eb' },
      {},
      { useSampleFallback: true },
    );
    expect(solidPreview.htmlBody).toContain('bgcolor="#2563eb"');
    expect(solidPreview.htmlBody).toContain('background-color:#2563eb;');
    expect(solidPreview.htmlBody).not.toContain('background-image:');

    const multiStopPreview = renderTemplatePreview(
      { ...offerTpl, bannerTheme: '#ec4899,#6366f1,#06b6d4' },
      {},
      { useSampleFallback: true },
    );
    expect(multiStopPreview.htmlBody).toContain('bgcolor="#6366f1"');
    expect(multiStopPreview.htmlBody).toContain(
      'background-image:linear-gradient(125deg,#ec4899 0%,#6366f1 50%,#06b6d4 100%);',
    );

    const rawCssExpr = 'linear-gradient(135deg, #18c8c5 0%, #1677ff 56%, #3556d4 100%)';
    const cssGradPreview = renderTemplatePreview(
      { ...offerTpl, bannerTheme: rawCssExpr },
      {},
      { useSampleFallback: true },
    );
    expect(cssGradPreview.htmlBody).toContain('bgcolor="#1677ff"');
    expect(cssGradPreview.htmlBody).toContain(`background-image:${rawCssExpr};`);

    // 恶意 CSS 注入被拦截回落默认配色
    const maliciousPreview = renderTemplatePreview(
      { ...offerTpl, bannerTheme: 'linear-gradient(90deg,#000,#fff);background:url(javascript:alert(1))' },
      {},
      { useSampleFallback: true },
    );
    expect(maliciousPreview.htmlBody).not.toContain('javascript:');
  });

  it('studio-notice 进画板编辑器转为原生动作按钮块，保留「查看详情」且不裸露 {{actionLabel}} 源码', () => {
    const noticeTpl = SYSTEM_MAIL_TEMPLATES.find((t) => t.code === 'studio-notice')!;
    const editorHtml = bodyTemplateToEditorHtml(noticeTpl.bodyTemplate, noticeTpl.infoRows);
    expect(editorHtml).not.toContain('{{#if');
    expect(editorHtml).not.toContain('{{#unless');
    expect(editorHtml).not.toContain('{{actionLabel}}');
    expect(editorHtml).toContain('data-mail-block="button"');
    expect(editorHtml).toContain('data-label="查看详情"');
    expect(editorHtml).toContain('data-url-var="actionUrl"');

    // 保存编辑态 HTML 后，有 actionUrl 时渲染「查看详情」按钮，为空时自动隐藏
    const editedTpl = { ...noticeTpl, bodyTemplate: editorHtml };
    const withUrl = renderTemplatePreview(editedTpl, {
      title: '测试通知',
      body: '正文内容',
      actionUrl: 'https://lecspace.top/docs',
    });
    expect(withUrl.htmlBody).toContain('查看详情');
    expect(withUrl.htmlBody).toContain('https://lecspace.top/docs');

    const withoutUrl = renderTemplatePreview(editedTpl, {
      title: '测试通知',
      body: '正文内容',
      actionUrl: '',
    });
    expect(withoutUrl.htmlBody).not.toContain('查看详情');
  });

  it('富文本模板中多行 textarea 变量保留换行符，且不误把模板 HTML 自身缩进换行转为 <br />', () => {
    const noticeTpl = SYSTEM_MAIL_TEMPLATES.find((t) => t.code === 'studio-notice')!;
    const richMultilineTpl = {
      ...noticeTpl,
      bodyTemplate: [
        '<p>\n  芯片形式：<span data-mail-var="body">{{body}}</span>\n</p>',
        '<p>\n  插值形式：{{body}}\n</p>',
      ].join('\n'),
    };
    const rendered = renderTemplatePreview(
      richMultilineTpl,
      {
        title: '例会通知',
        body: '<b>第一段</b>\n\n第二段\r\n第三行',
      },
      { useSampleFallback: false },
    );

    expect(rendered.htmlBody).toContain(
      '<p style="margin:0 0 14px;">\n  芯片形式：&lt;b&gt;第一段&lt;/b&gt;<br /><br />第二段<br />第三行\n</p>',
    );
    expect(rendered.htmlBody).toContain(
      '<p style="margin:0 0 14px;">\n  插值形式：&lt;b&gt;第一段&lt;/b&gt;<br /><br />第二段<br />第三行\n</p>',
    );
    // 模板标签间的排版换行不能被误转换为 <br />
    expect(rendered.htmlBody).not.toContain('</p><br /><p');
    expect(rendered.htmlBody).not.toContain('<p style="margin:0 0 14px;"><br />');
    expect(rendered.textBody).toContain('<b>第一段</b>\n\n第二段\n第三行');
  });

  it('isValidMailLink 允许变量与固定路径/域名/参数组合，拦截危险协议与无效相对路径', () => {
    // 合法静态地址、单变量、以及组合变量模板链接
    expect(isValidMailLink('https://lecspace.top/join')).toBe(true);
    expect(isValidMailLink('http://localhost:3000/confirm?a=1')).toBe(true);
    expect(isValidMailLink('{{confirmUrl}}')).toBe(true);
    expect(isValidMailLink('{{baseUrl}}/join')).toBe(true);
    expect(isValidMailLink('{{baseUrl}}/join?token={{token}}#top')).toBe(true);
    expect(isValidMailLink('{{baseUrl}}?code={{code}}')).toBe(true);
    expect(isValidMailLink('https://{{tenant}}.lecspace.top/invite/{{id}}')).toBe(true);
    expect(isValidMailLink('https://lecspace.top/join?token={{token}}')).toBe(true);

    // 危险协议、非 HTTP(S) 协议与相对路径必须拒绝
    expect(isValidMailLink('')).toBe(false);
    expect(isValidMailLink('javascript:alert(1)')).toBe(false);
    expect(isValidMailLink('javascript:{{payload}}')).toBe(false);
    expect(isValidMailLink('data:text/html,{{payload}}')).toBe(false);
    expect(isValidMailLink('vbscript:{{code}}')).toBe(false);
    expect(isValidMailLink('mailto:{{email}}')).toBe(false);
    expect(isValidMailLink('{{scheme}}:alert(1)')).toBe(false);
    expect(isValidMailLink('/join/{{id}}')).toBe(false);
    expect(isValidMailLink('//evil.com/{{id}}')).toBe(false);
    expect(isValidMailLink('{{baseUrl}} extra')).toBe(false);

    // 组合变量链接在渲染阶段展开后再由 trySafeHttpUrl 二次校验
    const noticeTpl = SYSTEM_MAIL_TEMPLATES.find((t) => t.code === 'studio-notice')!;
    const comboTpl = {
      ...noticeTpl,
      bodyTemplate: '<p><a href="{{baseUrl}}/join?token={{token}}">立即加入</a></p>',
    };
    const safeRendered = renderTemplatePreview(
      comboTpl,
      { title: '邀请', body: '内容', baseUrl: 'https://lecspace.top', token: 'abc123' },
      { useSampleFallback: false },
    );
    expect(safeRendered.htmlBody).toContain('href="https://lecspace.top/join?token=abc123"');

    const unsafeRendered = renderTemplatePreview(
      comboTpl,
      { title: '邀请', body: '内容', baseUrl: 'javascript:alert(1)', token: 'abc123' },
      { useSampleFallback: false },
    );
    expect(unsafeRendered.htmlBody).not.toContain('javascript:');
    expect(unsafeRendered.htmlBody).not.toContain('href=');
  });
});
