import { randomUUID } from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import type { MailDispatchPayload, MailDispatchResult } from '../mail.types.js';
import { MailDeliveryUncertainError, type MailProvider } from './mail-provider.interface.js';

export interface SmtpProviderConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}

function toMailboxAddress(email: string, name?: string): string | { name: string; address: string } {
  const cleanName = (name ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (!cleanName) return email;
  // 直接传对象由 nodemailer 内部执行 RFC 5322 安全编码，防止引号或反斜杠逃逸
  return { name: cleanName, address: email };
}

/**
 * 标准 SMTP 发信适配器（默认对接阿里云邮件推送 smtpdm.aliyun.com:465 SSL）。
 */
export class SmtpMailProvider implements MailProvider {
  readonly kind = 'smtp' as const;
  readonly dispatchBudgetMs = 50_000;
  private transporter: Transporter | null = null;

  constructor(private readonly cfg: SmtpProviderConfig) {}

  private getTransporter(): Transporter {
    if (!this.cfg.host || !this.cfg.user || !this.cfg.pass) {
      throw new Error('SMTP 发信配置不完整，请检查 MAIL_SMTP_HOST / MAIL_SMTP_USER / MAIL_SMTP_PASS');
    }
    if (!this.transporter) {
      this.transporter = nodemailer.createTransport({
        pool: true,
        maxConnections: 1,
        maxRequeues: 0, // 发件箱负责重试，SMTP 连接中断时不能由连接池隐式重发。
        host: this.cfg.host,
        port: this.cfg.port,
        secure: this.cfg.secure,
        // 587 STARTTLS 场景强制升级 TLS，防止明文降级
        requireTLS: !this.cfg.secure && this.cfg.port === 587,
        auth: {
          user: this.cfg.user,
          pass: this.cfg.pass,
        },
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 20_000,
      });
    }
    return this.transporter;
  }

  close(): void {
    this.transporter?.close();
    this.transporter = null;
  }

  async send(payload: MailDispatchPayload): Promise<MailDispatchResult> {
    const transporter = this.getTransporter();
    const info = await transporter.sendMail({
      from: toMailboxAddress(payload.fromAddress, payload.fromName),
      to: toMailboxAddress(payload.toEmail, payload.toName),
      ...(payload.replyTo ? { replyTo: payload.replyTo } : {}),
      subject: payload.subject,
      html: payload.htmlBody,
      text: payload.textBody,
      headers: {
        'X-LEC-Mail-Id': payload.messageId,
        ...(payload.tagName ? { 'X-LEC-Mail-Tag': payload.tagName } : {}),
      },
    }).catch((err: unknown) => {
      const failure = err as { code?: string; timeoutType?: string; responseCode?: number } | null;
      if (!failure?.responseCode && (failure?.code === 'ECONNECTION' || failure?.timeoutType === 'SOCKET_TIMEOUT')) {
        throw new MailDeliveryUncertainError('SMTP 连接在确认投递前中断', { cause: err });
      }
      throw err;
    });

    return {
      provider: this.kind,
      providerMessageId:
        typeof info.messageId === 'string' && info.messageId.trim()
          ? info.messageId.trim()
          : `smtp-${randomUUID()}`,
    };
  }
}
