import { describe, expect, it } from 'bun:test';
import { parseMailBatchRecipients } from '../src/shared/mailBatchParser';

describe('parseMailBatchRecipients 招新批量名单解析', () => {
  it('支持逗号/中文逗号/Tab 分隔并自动跳过表头，同时兼容「姓名,邮箱」顺序', () => {
    const raw = [
      '邮箱,姓名,方向,备注',
      'Alice@QQ.com,张同学,后端开发,请周五前入群',
      '李同学，bob@163.com，算法方向',
      'carol@edu.cn\t王同学\t全栈方向\t带笔记本',
    ].join('\n');

    const res = parseMailBatchRecipients(raw);
    expect(res.skippedHeader).toBe(true);
    expect(res.invalidCount).toBe(0);
    expect(res.duplicateCount).toBe(0);
    expect(res.validRows).toHaveLength(3);
    expect(res.validRows[0]).toMatchObject({
      email: 'alice@qq.com',
      name: '张同学',
      extra1: '后端开发',
      extra2: '请周五前入群',
    });
    expect(res.validRows[1]).toMatchObject({
      email: 'bob@163.com',
      name: '李同学',
      extra1: '算法方向',
    });
    expect(res.validRows[2]).toMatchObject({
      email: 'carol@edu.cn',
      name: '王同学',
      extra1: '全栈方向',
      extra2: '带笔记本',
    });
  });

  it('准确拦截非法邮箱、缺少姓名与重复邮箱', () => {
    const raw = [
      'ok@qq.com,张同学',
      'bad-email,无邮箱同学',
      'only-email@qq.com',
      'OK@qq.com,重复同学',
    ].join('\n');

    const res = parseMailBatchRecipients(raw);
    expect(res.validRows).toHaveLength(1);
    expect(res.invalidCount).toBe(2);
    expect(res.duplicateCount).toBe(1);
  });

  it('按 CSV 表头中文名与英文变量键动态映射任意多列模板变量', () => {
    const raw = [
      '姓名,邮箱,录取方向,报到时间,reportLocation,引路学长',
      '陈同学,chen@qq.com,全栈方向,周日 19:00,明理楼 B305,张学长',
      '林同学,lin@163.com,AI 方向,周日 20:00,明理楼 B305,李学姐',
    ].join('\n');

    const res = parseMailBatchRecipients(raw, [
      { key: 'track', label: '录取方向', batchColumn: 'extra1' },
      { key: 'reportTime', label: '报到时间' },
      { key: 'reportLocation', label: '报到地点' },
      { key: 'mentor', label: '引路学长' },
    ]);

    expect(res.skippedHeader).toBe(true);
    expect(res.mappingMode).toBe('header');
    expect(res.matchedColumns.map((c) => c.varKey)).toEqual([
      'track',
      'reportTime',
      'reportLocation',
      'mentor',
    ]);
    expect(res.validRows).toHaveLength(2);
    expect(res.validRows[0].mappingMode).toBe('header');
    expect(res.validRows[0].extra1).toBe('');
    expect(res.validRows[0].extra2).toBe('');
    expect(res.validRows[0].mappedVars).toEqual({
      track: '全栈方向',
      reportTime: '周日 19:00',
      reportLocation: '明理楼 B305',
      mentor: '张学长',
    });
  });

  it('表头映射模式未含 extraNote 列或部分列留空时，不把非邮箱/姓名列塞入 extra1/extra2', () => {
    const raw = [
      '邮箱,候选人姓名,招新批次,录取方向,报到时间,报到地点',
      'alice@qq.com,陈同学,2026 秋招,全栈开发方向,周日 19:00,明理楼 B305',
      'bob@qq.com,李同学,2026 秋招,,周日 20:00,',
    ].join('\n');

    const res = parseMailBatchRecipients(raw, [
      { key: 'candidateName', label: '候选人姓名' },
      { key: 'season', label: '招新批次' },
      { key: 'track', label: '录取方向', batchColumn: 'extra1' },
      { key: 'reportTime', label: '报到时间' },
      { key: 'reportLocation', label: '报到地点' },
      { key: 'extraNote', label: '补充说明', batchColumn: 'extra2' },
    ]);

    expect(res.skippedHeader).toBe(true);
    expect(res.mappingMode).toBe('header');
    expect(res.validRows).toHaveLength(2);
    expect(res.validRows[0]).toMatchObject({
      email: 'alice@qq.com',
      name: '陈同学',
      extra1: '',
      extra2: '',
      mappingMode: 'header',
      mappedVars: {
        season: '2026 秋招',
        track: '全栈开发方向',
        reportTime: '周日 19:00',
        reportLocation: '明理楼 B305',
      },
    });
    expect(res.validRows[1]).toMatchObject({
      email: 'bob@qq.com',
      name: '李同学',
      extra1: '',
      extra2: '',
      mappingMode: 'header',
      mappedVars: {
        season: '2026 秋招',
        reportTime: '周日 20:00',
      },
    });
  });

  it('自动将模板声明的姓名变量列（含 studio-notice 称呼列与自定义必填姓名标签）识别为 row.name', () => {
    // 1. studio-notice 使用「复制表头模板」生成的表头
    const noticeRaw = [
      '邮箱,收件人称呼（选填）,通知主题,通知正文',
      'member1@qq.com,全体 25 级同学,例会提醒,今晚 19:00 准时开会',
      'member2@qq.com,,例会提醒,请提前到场',
    ].join('\n');

    const noticeRes = parseMailBatchRecipients(
      noticeRaw,
      [
        { key: 'recipientName', label: '收件人称呼（选填）' },
        { key: 'title', label: '通知主题' },
        { key: 'body', label: '通知正文' },
      ],
      { requireName: false },
    );

    expect(noticeRes.skippedHeader).toBe(true);
    expect(noticeRes.invalidCount).toBe(0);
    expect(noticeRes.matchedColumns.map((c) => c.varKey)).toEqual(['title', 'body']);
    expect(noticeRes.validRows[0]).toMatchObject({
      email: 'member1@qq.com',
      name: '全体 25 级同学',
      mappedVars: { title: '例会提醒', body: '今晚 19:00 准时开会' },
    });
    expect(noticeRes.validRows[1]).toMatchObject({
      email: 'member2@qq.com',
      name: '',
      mappedVars: { title: '例会提醒', body: '请提前到场' },
    });

    // 2. 自定义模板使用自定义必填姓名标签（如「成员称呼」）
    const customRaw = [
      '邮箱,成员称呼,活动主题',
      'dev@qq.com,王同学,技术沙龙',
    ].join('\n');

    const customRes = parseMailBatchRecipients(
      customRaw,
      [
        { key: 'candidateName', label: '成员称呼' },
        { key: 'topic', label: '活动主题' },
      ],
      { requireName: true },
    );

    expect(customRes.invalidCount).toBe(0);
    expect(customRes.validRows).toHaveLength(1);
    expect(customRes.matchedColumns.map((c) => c.varKey)).toEqual(['topic']);
    expect(customRes.validRows[0]).toMatchObject({
      email: 'dev@qq.com',
      name: '王同学',
      mappedVars: { topic: '技术沙龙' },
    });
  });
});
