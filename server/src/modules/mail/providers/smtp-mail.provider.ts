import { randomUUID } from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import type { MailDispatchPayload, MailDispatchResult } from '../mail.types.js';
import type { MailProvider } from './mail-provider.interface.js';

export interface SmtpProviderConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}

function formatAddress(email: string, name?: string): string {
  const cleanName = (name ?? '').replace(/[\r\n"]+/g, ' ').trim();
  if (!cleanName) return email;
  return `"${cleanName}" <${email}>`;
}

/**
 * 标准 SMTP 发信适配器（默认对接阿里云邮件推送 smtpdm.aliyun.com:465 SSL）。
 */
export class SmtpMailProvider implements MailProvider {
  readonly kind = 'smtp' as const;
  private transporter: Transporter | null = null;

  constructor(private readonly cfg: SmtpProviderConfig) {}

  private getTransporter(): Transporter {
    if (!this.cfg.host || !this.cfg.user || !this.cfg.pass) {
      throw new Error('SMTP 发信配置不完整，请检查 MAIL_SMTP_HOST / MAIL_SMTP_USER / MAIL_SMTP_PASS');
    }
    if (!this.transporter) {
      this.transporter = nodemailer.createTransport({
        host: this.cfg.host,
        port: this.cfg.port,
        secure: this.cfg.secure,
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

  async send(payload: MailDispatchPayload): Promise<MailDispatchResult> {
    const transporter = this.getTransporter();
    const info = await transporter.sendMail({
      from: formatAddress(payload.fromAddress, payload.fromName),
      to: formatAddress(payload.toEmail, payload.toName),
      ...(payload.replyTo ? { replyTo: payload.replyTo } : {}),
      subject: payload.subject,
      html: payload.htmlBody,
      text: payload.textBody,
      headers: {
        'X-LEC-Mail-Id': payload.messageId,
        ...(payload.tagName ? { 'X-LEC-Mail-Tag': payload.tagName } : {}),
      },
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
