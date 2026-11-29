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
    expect(res.matchedColumns.map((c) => c.varKey)).toEqual([
      'track',
      'reportTime',
      'reportLocation',
      'mentor',
    ]);
    expect(res.validRows).toHaveLength(2);
    expect(res.validRows[0].mappedVars).toEqual({
      track: '全栈方向',
      reportTime: '周日 19:00',
      reportLocation: '明理楼 B305',
      mentor: '张学长',
    });
  });
});
