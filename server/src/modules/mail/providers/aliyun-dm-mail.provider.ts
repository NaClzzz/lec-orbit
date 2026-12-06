import { createHmac, randomUUID } from 'node:crypto';
import type { MailDispatchPayload, MailDispatchResult } from '../mail.types.js';
import { MailDeliveryUncertainError, type MailProvider } from './mail-provider.interface.js';

export interface AliyunDmProviderConfig {
  accessKeyId: string;
  accessKeySecret: string;
  region: string;
  endpoint?: string;
}

const CONNECTION_SETUP_ERROR_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ConnectionRefused', // Bun 在 macOS 上对明确的建连拒绝使用此错误码。
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/**
 * 判断单个底层错误（或 Node.js 双栈连接失败产生的 AggregateError）是否确认发生在建连之前：
 * - AggregateError 必须非空且所有子错误均为建连前失败，才允许重试，避免混入建连后断连错误。
 */
function isSingleConnectionSetupFailure(failure: unknown, depth = 0): boolean {
  if (!failure || typeof failure !== 'object' || depth > 4) return false;
  if (failure instanceof AggregateError) {
    return (
      Array.isArray(failure.errors) &&
      failure.errors.length > 0 &&
      failure.errors.every((inner) => isSingleConnectionSetupFailure(inner, depth + 1))
    );
  }
  const { code, syscall } = failure as { code?: string; syscall?: string };
  return (
    syscall === 'connect' ||
    syscall === 'getaddrinfo' ||
    CONNECTION_SETUP_ERROR_CODES.has(code ?? '')
  );
}

export function isConnectionSetupError(error: unknown): boolean {
  // Bun 通常直接返回 code，Node fetch 会将底层错误（含双栈 AggregateError）放入 cause。
  const cause = error instanceof Error ? error.cause : undefined;
  return [error, cause].some((failure) => isSingleConnectionSetupFailure(failure));
}

/**
 * 阿里云 RPC 1.0 签名专用 RFC 3986 百分号编码：
 * encodeURIComponent 不会转义 ! ' ( ) *，但阿里云验签严格要求把这 5 个字符一并转义，否则会返回 SignatureDoesNotMatch。
 */
function percentEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/!/g, '%21')
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\*/g, '%2A');
}

function resolveEndpoint(region: string, override?: string): string {
  if (override?.trim()) return override.trim();
  if (region === 'cn-hangzhou') return 'https://dm.aliyuncs.com/';
  return `https://dm.${region}.aliyuncs.com/`;
}

/**
 * 阿里云邮件推送（DirectMail）原生 HTTPS OpenAPI（SingleSendMail）适配器。
 * 零第三方 SDK 依赖，直接基于 Node 内置 crypto 计算 RPC HMAC-SHA1 签名，兼容 Bun 与 Node 24。
 */
export class AliyunDmMailProvider implements MailProvider {
  readonly kind = 'aliyun-dm' as const;
  readonly dispatchBudgetMs = 20_000;

  constructor(private readonly cfg: AliyunDmProviderConfig) {}

  async send(payload: MailDispatchPayload): Promise<MailDispatchResult> {
    if (!this.cfg.accessKeyId || !this.cfg.accessKeySecret) {
      throw new Error('阿里云邮件推送缺少 MAIL_ALIYUN_ACCESS_KEY_ID / MAIL_ALIYUN_ACCESS_KEY_SECRET');
    }

    // AddressType=1 表示使用阿里云后台预先配置的「发信地址」；
    // ReplyToAddress=true 时才启用 ReplyAddress 回信地址，未配置收信箱时传 false 避免 DirectMail 报错。
    const params: Record<string, string> = {
      AccessKeyId: this.cfg.accessKeyId,
      AccountName: payload.fromAddress,
      Action: 'SingleSendMail',
      AddressType: '1',
      Format: 'JSON',
      HtmlBody: payload.htmlBody,
      RegionId: this.cfg.region || 'cn-hangzhou',
      ReplyToAddress: payload.replyTo ? 'true' : 'false',
      SignatureMethod: 'HMAC-SHA1',
      SignatureNonce: randomUUID(),
      SignatureVersion: '1.0',
      Subject: payload.subject,
      TextBody: payload.textBody,
      Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      ToAddress: payload.toEmail,
      Version: '2015-11-23',
    };

    if (payload.fromName) {
      params.FromAlias = payload.fromName;
    }
    if (payload.tagName) {
      params.TagName = payload.tagName;
    }
    if (payload.replyTo) {
      params.ReplyAddress = payload.replyTo;
    }

    const canonicalQuery = Object.keys(params)
      .sort()
      .map((key) => `${percentEncode(key)}=${percentEncode(params[key])}`)
      .join('&');

    const stringToSign = `POST&${percentEncode('/')}&${percentEncode(canonicalQuery)}`;
    const signature = createHmac('sha1', `${this.cfg.accessKeySecret}&`)
      .update(stringToSign)
      .digest('base64');

    const formBody = `${canonicalQuery}&Signature=${percentEncode(signature)}`;
    const endpoint = resolveEndpoint(this.cfg.region || 'cn-hangzhou', this.cfg.endpoint);

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
      },
      body: formBody,
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    }).catch((err: unknown) => {
      if (isConnectionSetupError(err)) {
        throw new Error('DirectMail 建连失败，可重试', { cause: err });
      }
      throw new MailDeliveryUncertainError('DirectMail 请求未收到响应', { cause: err });
    });

    if (resp.status >= 500) {
      throw new MailDeliveryUncertainError(`DirectMail 网关未确认投递（HTTP ${resp.status}）`);
    }

    const rawText = await resp.text().catch((err: unknown) => {
      if (resp.ok) throw new MailDeliveryUncertainError('DirectMail 投递响应读取中断', { cause: err });
      return '';
    });
    let parsed: Record<string, unknown> = {};
    try {
      const decoded: unknown = JSON.parse(rawText);
      if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) {
        parsed = decoded as Record<string, unknown>;
      }
    } catch {
      // 保留原始文本用于报错
    }

    if (!resp.ok || parsed.Code) {
      const code = typeof parsed.Code === 'string' ? parsed.Code : `HTTP_${resp.status}`;
      const msg =
        typeof parsed.Message === 'string' ? parsed.Message : rawText.slice(0, 200) || resp.statusText;
      throw new Error(`阿里云 DirectMail 调用失败 [${code}]: ${msg}`);
    }

    const providerMessageId =
      (typeof parsed.EnvId === 'string' && parsed.EnvId) ||
      (typeof parsed.RequestId === 'string' && parsed.RequestId);
    if (!providerMessageId) {
      throw new MailDeliveryUncertainError('DirectMail 成功响应缺少投递回执');
    }

    return {
      provider: this.kind,
      providerMessageId,
    };
  }
}
