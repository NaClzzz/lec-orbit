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

const BEFORE_DATA_COMMAND = /^(?:EHLO|HELO|LHLO|STARTTLS|AUTH|MAIL|RCPT)\b/;
const CONNECT_FAILURES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH']);

function isUncertainSmtpDelivery(err: unknown): boolean {
  const failure = err as {
    code?: string; command?: string; originalCode?: string;
    timeoutType?: string; responseCode?: number; syscall?: string;
  } | null;
  if (!failure || failure.responseCode) return false;
  if (BEFORE_DATA_COMMAND.test(failure.command ?? '') ||
      CONNECT_FAILURES.has(failure.originalCode ?? failure.code ?? '') ||
      failure.syscall === 'connect' || failure.syscall === 'getaddrinfo' ||
      ['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT'].includes(failure.timeoutType ?? '')) {
    return false;
  }
  // Nodemailer 会将已发出 DATA 终止符后的断连也标为 CONN。
  return ['ESOCKET', 'ECONNECTION', 'ETIMEDOUT', 'EABORT'].includes(failure.code ?? '');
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
      signal: AbortSignal.timeout(this.dispatchBudgetMs),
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
      if (isUncertainSmtpDelivery(err)) {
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
