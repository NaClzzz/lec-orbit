import { describe, expect, it } from 'bun:test';
import {
  parseBodyToCanvasBlocks,
  serializeCanvasBlocksToBody,
  tokenizeTemplateInline,
} from '../src/shared/mailCanvasBlocks';
import { SYSTEM_MAIL_TEMPLATES } from '../src/shared/mailTemplates';

describe('mailCanvasBlocks 画板段落块无损双向转换与内联芯片解析', () => {
  it('能够无损拆分与还原 Offer 模板中的条件段落与普通段落', () => {
    const offerBody = SYSTEM_MAIL_TEMPLATES.find((t) => t.code === 'recruit-offer')!.bodyTemplate;
    const blocks = parseBodyToCanvasBlocks(offerBody);

    expect(blocks.length).toBeGreaterThanOrEqual(4);
    expect(blocks[0].text).toBe('{{candidateName}}，');

    const withCondition = parseBodyToCanvasBlocks(
      '第一段\n\n{{#if confirmUrl}}请点击确认{{/if}}\n\n第三段',
    );
    expect(withCondition[1].conditionVar).toBe('confirmUrl');
    expect(serializeCanvasBlocksToBody(withCondition)).toBe(
      '第一段\n\n{{#if confirmUrl}}请点击确认{{/if}}\n\n第三段',
    );

    const serialized = serializeCanvasBlocksToBody(blocks);
    expect(serialized).toBe(offerBody);
  });

  it('将文本中的 {{变量}} 与 [链接](url) 准确切分为内联芯片片段', () => {
    const segments = tokenizeTemplateInline(
      '你好 {{candidateName}}，点击 [录用确认链接]({{confirmUrl}}) 完成确认。',
    );
    expect(segments).toEqual([
      { type: 'text', value: '你好 ' },
      { type: 'var', key: 'candidateName' },
      { type: 'text', value: '，点击 ' },
      { type: 'link', label: '录用确认链接', urlExpr: '{{confirmUrl}}' },
      { type: 'text', value: ' 完成确认。' },
    ]);
  });
});
