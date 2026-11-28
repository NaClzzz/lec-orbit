import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { MailDispatchPayload, MailDispatchResult } from '../mail.types.js';
import type { MailProvider } from './mail-provider.interface.js';

/**
 * 本地开发与预演模式发信器：不真实外发邮件，仅记录脱敏投递日志并返回模拟回执 ID。
 */
export class DryRunMailProvider implements MailProvider {
  readonly kind = 'dry-run' as const;
  private readonly logger = new Logger(DryRunMailProvider.name);

  async send(payload: MailDispatchPayload): Promise<MailDispatchResult> {
    const providerMessageId = `dry-run-${randomUUID()}`;
    this.logger.log(
      `[dry-run] 模拟发送成功 messageId=${payload.messageId} to=${payload.toEmail} subject="${payload.subject}" ref=${providerMessageId}`,
    );
    return {
      provider: this.kind,
      providerMessageId,
    };
  }
}
