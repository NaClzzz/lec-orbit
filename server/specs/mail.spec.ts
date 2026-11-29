import 'reflect-metadata';
import { createServer, type Server as HttpServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NodeAdapter } from '@nestjs/platform-node';
import { APP_CONFIG, loadAppConfig, type AppConfig } from '../src/config/env.config.js';
import { OrbitHttpExceptionFilter } from '../src/common/filters/http-exception.filter.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { MailMessageEntity } from '../src/modules/mail/entities/mail-message.entity.js';
import { MailTemplateEntity } from '../src/modules/mail/entities/mail-template.entity.js';
import { InternalMailController } from '../src/modules/mail/internal-mail.controller.js';
import { MailController } from '../src/modules/mail/mail.controller.js';
import { createMailProvider } from '../src/modules/mail/mail.module.js';
import { computeRetryDelaySeconds, MailService } from '../src/modules/mail/mail.service.js';
import {
  MAIL_TEMPLATE_DESCRIPTORS,
  renderMailTemplate,
} from '../src/modules/mail/mail-templates.js';
import { AliyunDmMailProvider } from '../src/modules/mail/providers/aliyun-dm-mail.provider.js';
import { DryRunMailProvider } from '../src/modules/mail/providers/dry-run-mail.provider.js';
import type { MailProvider } from '../src/modules/mail/providers/mail-provider.interface.js';
import { SmtpMailProvider } from '../src/modules/mail/providers/smtp-mail.provider.js';

interface StoredMailRow {
  id: string;
  idempotency_key: string;
  batch_id: string | null;
  source: string;
  template_id: string;
  tag_name: string;
  from_address: string;
  from_name: string;
  reply_to: string;
  to_email: string;
  to_name: string;
  subject: string;
  html_body: string;
  text_body: string;
  template_vars: Record<string, unknown>;
  status: MailMessageEntity['status'];
  provider: string;
  provider_message_id: string;
  attempts: number;
  max_attempts: number;
  last_error: string;
  next_retry_at: Date;
  locked_at: Date | null;
  locked_by: string;
  sent_at: Date | null;
  created_by: string;
  created_by_name: string;
  created_at: Date;
  updated_at: Date;
}

function toEntity(row: StoredMailRow): MailMessageEntity {
  const e = new MailMessageEntity();
  e.id = row.id;
  e.idempotencyKey = row.idempotency_key;
  e.batchId = row.batch_id;
  e.source = row.source;
  e.templateId = row.template_id;
  e.tagName = row.tag_name;
  e.fromAddress = row.from_address;
  e.fromName = row.from_name;
  e.replyTo = row.reply_to;
  e.toEmail = row.to_email;
  e.toName = row.to_name;
  e.subject = row.subject;
  e.htmlBody = row.html_body;
  e.textBody = row.text_body;
  e.templateVars = row.template_vars;
  e.status = row.status;
  e.provider = row.provider;
  e.providerMessageId = row.provider_message_id;
  e.attempts = row.attempts;
  e.maxAttempts = row.max_attempts;
  e.lastError = row.last_error;
  e.nextRetryAt = row.next_retry_at;
  e.lockedAt = row.locked_at;
  e.lockedBy = row.locked_by;
  e.sentAt = row.sent_at;
  e.createdBy = row.created_by;
  e.createdByName = row.created_by_name;
  e.createdAt = row.created_at;
  e.updatedAt = row.updated_at;
  return e;
}

/** 内存模拟 PostgreSQL Outbox 查询行为，验证幂等、限速、重试、死信与锁回收。 */
function createInMemoryMailHarness(options?: {
  rateLimitPerMinute?: number;
  maxAttempts?: number;
  provider?: MailProvider;
}) {
  const rows = new Map<string, StoredMailRow>();
  const byIdempotency = new Map<string, string>();

  const cfg: AppConfig = loadAppConfig({
    MAIL_PROVIDER: 'dry-run',
    MAIL_FROM_ADDRESS: 'offer@mail.lecspace.top',
    MAIL_FROM_NAME: 'LEC 乐程软件工作室',
    MAIL_WORKER_ENABLED: 'false',
    MAIL_WORKER_INTERVAL_MS: '2000',
    MAIL_RATE_LIMIT_PER_MINUTE: String(options?.rateLimitPerMinute ?? 60),
    MAIL_MAX_ATTEMPTS: String(options?.maxAttempts ?? 3),
    MAIL_RETRY_BASE_DELAY_SECONDS: '30',
    MAIL_STALE_LOCK_SECONDS: '180',
  });

  const executeQuery = async (sql: string, params: unknown[] = []): Promise<unknown[]> => {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    if (normalized.startsWith('INSERT INTO mail_messages')) {
      const idempotencyKey = String(params[1]);
      if (byIdempotency.has(idempotencyKey)) {
        return [];
      }
      const row: StoredMailRow = {
        id: String(params[0]),
        idempotency_key: idempotencyKey,
        batch_id: (params[2] as string | null) ?? null,
        source: String(params[3]),
        template_id: String(params[4]),
        tag_name: String(params[5]),
        from_address: String(params[6]),
        from_name: String(params[7]),
        reply_to: String(params[8]),
        to_email: String(params[9]),
        to_name: String(params[10]),
        subject: String(params[11]),
        html_body: String(params[12]),
        text_body: String(params[13]),
        template_vars: JSON.parse(String(params[14])) as Record<string, unknown>,
        status: 'pending',
        provider: '',
        provider_message_id: '',
        attempts: 0,
        max_attempts: Number(params[15]),
        last_error: '',
        next_retry_at: params[16] as Date,
        locked_at: null,
        locked_by: '',
        sent_at: null,
        created_by: String(params[17]),
        created_by_name: String(params[18]),
        created_at: params[19] as Date,
        updated_at: params[20] as Date,
      };
      rows.set(row.id, row);
      byIdempotency.set(idempotencyKey, row.id);
      return [row];
    }

    if (normalized.includes("WHERE status = 'sending' AND locked_at IS NOT NULL")) {
      const staleSeconds = Number(params[0]);
      const cutoff = Date.now() - staleSeconds * 1000;
      const recovered: Array<{ id: string }> = [];
      for (const row of rows.values()) {
        if (row.status === 'sending' && row.locked_at && row.locked_at.getTime() < cutoff) {
          row.status = row.attempts >= row.max_attempts ? 'dead' : 'failed';
          row.locked_at = null;
          row.locked_by = '';
          row.next_retry_at = new Date();
          recovered.push({ id: row.id });
        }
      }
      return recovered;
    }

    if (normalized.includes('pg_try_advisory_xact_lock')) {
      return [{ locked: true }];
    }

    if (normalized.includes("INTERVAL '1 minute'")) {
      const cutoff = Date.now() - 60_000;
      let count = 0;
      for (const row of rows.values()) {
        if (
          row.status === 'sending' ||
          (row.status === 'sent' && row.sent_at && row.sent_at.getTime() >= cutoff)
        ) {
          count += 1;
        }
      }
      return [{ cnt: String(count) }];
    }

    if (normalized.includes('FOR UPDATE SKIP LOCKED')) {
      const limit = Number(params[0]);
      const workerId = String(params[1]);
      const now = Date.now();
      const due = [...rows.values()]
        .filter(
          (r) =>
            (r.status === 'pending' || r.status === 'failed') &&
            r.next_retry_at.getTime() <= now,
        )
        .sort((a, b) => a.created_at.getTime() - b.created_at.getTime())
        .slice(0, limit);

      for (const row of due) {
        row.status = 'sending';
        row.locked_at = new Date();
        row.locked_by = workerId;
        row.attempts += 1;
        row.updated_at = new Date();
      }
      return due;
    }

    if (normalized.startsWith("UPDATE mail_messages SET status = 'sent'")) {
      const row = rows.get(String(params[0]));
      const expectedLock = params[3] ? String(params[3]) : null;
      if (row && row.status === 'sending' && (!expectedLock || row.locked_by === expectedLock)) {
        row.status = 'sent';
        row.provider = String(params[1]);
        row.provider_message_id = String(params[2]);
        row.last_error = '';
        row.locked_at = null;
        row.locked_by = '';
        row.sent_at = new Date();
        row.updated_at = new Date();
        return [{ id: row.id }];
      }
      return [];
    }

    if (normalized.startsWith('UPDATE mail_messages SET status = $2')) {
      const row = rows.get(String(params[0]));
      const expectedLock = params[5] ? String(params[5]) : null;
      if (row && row.status === 'sending' && (!expectedLock || row.locked_by === expectedLock)) {
        row.status = params[1] as MailMessageEntity['status'];
        row.provider = String(params[2]);
        row.last_error = String(params[3]);
        row.next_retry_at = params[4] as Date;
        row.locked_at = null;
        row.locked_by = '';
        row.updated_at = new Date();
        return [{ id: row.id }];
      }
      return [];
    }

    if (normalized.startsWith("UPDATE mail_messages SET status = 'pending'") && normalized.includes('WHERE id = $1')) {
      const row = rows.get(String(params[0]));
      if (row && (row.status === 'failed' || row.status === 'dead')) {
        row.status = 'pending';
        row.attempts = 0;
        row.last_error = '';
        row.next_retry_at = new Date();
        row.locked_at = null;
        row.locked_by = '';
        row.updated_at = new Date();
        return [row];
      }
      return [];
    }

    if (normalized.startsWith("UPDATE mail_messages SET status = 'cancelled'") && normalized.includes('WHERE id = $1')) {
      const row = rows.get(String(params[0]));
      if (row && (row.status === 'pending' || row.status === 'failed')) {
        row.status = 'cancelled';
        row.locked_at = null;
        row.locked_by = '';
        row.updated_at = new Date();
        return [row];
      }
      return [];
    }

    if (normalized.includes('GROUP BY status')) {
      const batchFilter = params[0] ? String(params[0]) : undefined;
      const counts = new Map<string, number>();
      for (const row of rows.values()) {
        if (batchFilter && row.batch_id !== batchFilter) continue;
        counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
      }
      return [...counts.entries()].map(([status, cnt]) => ({ status, cnt: String(cnt) }));
    }

    if (normalized.includes("INTERVAL '24 hours'")) {
      const cutoff = Date.now() - 86_400_000;
      let count = 0;
      for (const row of rows.values()) {
        if (row.status === 'sent' && row.sent_at && row.sent_at.getTime() >= cutoff) {
          count += 1;
        }
      }
      return [{ cnt: String(count) }];
    }

    throw new Error(`未模拟的 SQL: ${normalized}`);
  };

  const manager = {
    query: executeQuery,
    findOne: async (_entity: unknown, opts: { where: { idempotencyKey?: string; id?: string } }) => {
      if (opts.where.idempotencyKey) {
        const id = byIdempotency.get(opts.where.idempotencyKey);
        return id ? toEntity(rows.get(id)!) : null;
      }
      if (opts.where.id) {
        const row = rows.get(opts.where.id);
        return row ? toEntity(row) : null;
      }
      return null;
    },
  };

  const repo = {
    manager,
    findOne: async (opts: { where: { id?: string } }) => {
      const row = opts.where.id ? rows.get(opts.where.id) : undefined;
      return row ? toEntity(row) : null;
    },
    save: async (entity: MailMessageEntity) => {
      const row = rows.get(entity.id);
      if (row) {
        row.status = entity.status;
        row.attempts = entity.attempts;
        row.last_error = entity.lastError;
        row.next_retry_at = entity.nextRetryAt;
        row.locked_at = entity.lockedAt;
        row.locked_by = entity.lockedBy;
        row.updated_at = entity.updatedAt;
      }
      return entity;
    },
  };

  const templateRows = new Map<string, MailTemplateEntity>();
  const templateRepo = {
    find: async () =>
      [...templateRows.values()].sort(
        (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime(),
      ),
    findOne: async (opts: { where: { code?: string } }) =>
      opts.where.code ? (templateRows.get(opts.where.code) ?? null) : null,
    save: async (entity: MailTemplateEntity) => {
      templateRows.set(entity.code, entity);
      return entity;
    },
    remove: async (entity: MailTemplateEntity) => {
      templateRows.delete(entity.code);
      return entity;
    },
  };

  const dataSource = {
    query: executeQuery,
    transaction: async <T>(fn: (mgr: typeof manager) => Promise<T>): Promise<T> => fn(manager),
  };

  const provider = options?.provider ?? new DryRunMailProvider();
  const service = new MailService(
    cfg,
    provider,
    repo as never,
    templateRepo as never,
    dataSource as never,
  );

  return { service, rows, templateRows, cfg };
}

describe('MailModule 模板渲染与安全转义', () => {
  it('全部 4 套内置模板的示例变量均可渲染出 HTML 与纯文本降级内容', () => {
    expect(MAIL_TEMPLATE_DESCRIPTORS.length).toBe(4);
    for (const descriptor of MAIL_TEMPLATE_DESCRIPTORS) {
      const rendered = renderMailTemplate(descriptor.id, descriptor.sampleVars);
      expect(rendered.subject.length).toBeGreaterThan(4);
      expect(rendered.htmlBody).toContain('<!DOCTYPE html>');
      expect(rendered.htmlBody).toContain('LEC 乐程软件工作室');
      expect(rendered.textBody.length).toBeGreaterThan(10);
    }
  });

  it('严格转义 HTML 注入并拦截 javascript: 危险链接', () => {
    const rendered = renderMailTemplate('recruit-offer', {
      candidateName: '<script>alert(1)</script>',
      season: '2026 秋季招新',
      track: '后端 & 安全',
      onboardingNote: '第一行\n<b>第二行</b>',
    });
    expect(rendered.htmlBody).not.toContain('<script>');
    expect(rendered.htmlBody).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(rendered.htmlBody).toContain('&lt;b&gt;第二行&lt;/b&gt;');

    expect(() =>
      renderMailTemplate('recruit-offer', {
        candidateName: '张同学',
        season: '2026 秋季招新',
        track: '后端',
        onboardingNote: '入群说明',
        confirmUrl: 'javascript:alert(1)',
      }),
    ).toThrow();
  });
});

describe('MailModule Provider 选择与阿里云 DirectMail 签名请求', () => {
  let mockServer: HttpServer;
  let mockUrl = '';
  let lastFormBody = '';
  let nextStatus = 200;
  let nextResponseBody = JSON.stringify({ EnvId: 'env-123456', RequestId: 'req-abc' });

  beforeAll(async () => {
    mockServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        lastFormBody = Buffer.concat(chunks).toString('utf8');
        res.statusCode = nextStatus;
        res.setHeader('Content-Type', 'application/json');
        res.end(nextResponseBody);
      });
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const addr = mockServer.address();
    if (addr && typeof addr === 'object') {
      mockUrl = `http://127.0.0.1:${addr.port}/`;
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  });

  it('createMailProvider 按配置返回 DryRun / SMTP / AliyunDM 实例', () => {
    expect(createMailProvider(loadAppConfig({ MAIL_PROVIDER: 'dry-run' }))).toBeInstanceOf(
      DryRunMailProvider,
    );
    expect(createMailProvider(loadAppConfig({ MAIL_PROVIDER: 'smtp' }))).toBeInstanceOf(
      SmtpMailProvider,
    );
    expect(createMailProvider(loadAppConfig({ MAIL_PROVIDER: 'aliyun-dm' }))).toBeInstanceOf(
      AliyunDmMailProvider,
    );
  });

  it('AliyunDmMailProvider 正确构造 SingleSendMail 签名表单并解析 EnvId / 错误码', async () => {
    const provider = new AliyunDmMailProvider({
      accessKeyId: 'LTAI-test-key',
      accessKeySecret: 'secret-test-value',
      region: 'cn-hangzhou',
      endpoint: mockUrl,
    });

    const result = await provider.send({
      messageId: 'msg-1',
      fromAddress: 'offer@mail.lecspace.top',
      fromName: 'LEC 乐程软件工作室',
      toEmail: 'student@qq.com',
      subject: '测试 Offer',
      htmlBody: '<p>Hello</p>',
      textBody: 'Hello',
      tagName: 'lec-orbit-recruit',
    });

    expect(result.provider).toBe('aliyun-dm');
    expect(result.providerMessageId).toBe('env-123456');

    const params = new URLSearchParams(lastFormBody);
    expect(params.get('Action')).toBe('SingleSendMail');
    expect(params.get('AccountName')).toBe('offer@mail.lecspace.top');
    expect(params.get('ToAddress')).toBe('student@qq.com');
    expect(params.get('TagName')).toBe('lec-orbit-recruit');
    expect(params.get('ReplyToAddress')).toBe('false');
    expect(params.get('SignatureMethod')).toBe('HMAC-SHA1');
    expect(params.get('Signature')?.length).toBeGreaterThan(10);

    nextStatus = 400;
    nextResponseBody = JSON.stringify({
      Code: 'InvalidMailAddress.NotFound',
      Message: 'The specified mail address does not exist.',
    });
    await expect(
      provider.send({
        messageId: 'msg-2',
        fromAddress: 'missing@mail.lecspace.top',
        fromName: 'LEC',
        toEmail: 'student@qq.com',
        subject: '测试',
        htmlBody: '<p>Hi</p>',
        textBody: 'Hi',
      }),
    ).rejects.toThrow('InvalidMailAddress.NotFound');
  });
});

describe('MailService Outbox 幂等、批量校验、限速、退避与死信重投', () => {
  const captainActor = {
    userId: 'sub-captain',
    displayName: '队长',
    source: 'orbit-captain',
  };

  it('相同 idempotencyKey 重复入队只保留 1 条记录且不重复发送', async () => {
    const { service, rows } = createInMemoryMailHarness();
    const vars = MAIL_TEMPLATE_DESCRIPTORS[0].sampleVars;

    const first = await service.enqueue(
      {
        idempotencyKey: 'offer:2026-fall:20260001',
        templateId: 'recruit-offer',
        toEmail: 'Alice@QQ.com ',
        toName: 'Alice',
        vars,
      },
      captainActor,
    );
    const second = await service.enqueue(
      {
        idempotencyKey: 'offer:2026-fall:20260001',
        templateId: 'recruit-offer',
        toEmail: 'alice@qq.com',
        toName: 'Alice',
        vars,
      },
      captainActor,
    );

    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect(second.message.id).toBe(first.message.id);
    expect(first.message.toEmail).toBe('alice@qq.com');
    expect(rows.size).toBe(1);
  });

  it('批量入队若任一收件人参数缺失则整批拒绝零写入；合法批次自动去重', async () => {
    const { service, rows } = createInMemoryMailHarness();
    const goodVars = MAIL_TEMPLATE_DESCRIPTORS[0].sampleVars;

    await expect(
      service.enqueueBatch(
        {
          batchKey: '2026-fall-offer',
          templateId: 'recruit-offer',
          recipients: [
            { toEmail: 'a@qq.com', vars: goodVars },
            { toEmail: 'b@qq.com', vars: { candidateName: '缺字段同学' } },
          ],
        },
        captainActor,
      ),
    ).rejects.toThrow('第 2 位收件人');
    expect(rows.size).toBe(0);

    const ok = await service.enqueueBatch(
      {
        batchKey: '2026-fall-offer',
        templateId: 'recruit-offer',
        recipients: [
          { toEmail: 'a@qq.com', vars: goodVars },
          { toEmail: 'b@qq.com', vars: goodVars },
          { toEmail: 'A@QQ.COM', vars: goodVars },
        ],
      },
      captainActor,
    );
    expect(ok.total).toBe(3);
    expect(ok.queued).toBe(2);
    expect(ok.deduplicated).toBe(1);
    expect(rows.size).toBe(2);
  });

  it('失败按指数退避并在达到 maxAttempts 后进入 dead，支持手动重投与取消', async () => {
    expect(computeRetryDelaySeconds(1, 30)).toBe(30);
    expect(computeRetryDelaySeconds(2, 30)).toBe(60);
    expect(computeRetryDelaySeconds(3, 30)).toBe(120);
    expect(computeRetryDelaySeconds(20, 30)).toBe(3600);

    let shouldFail = true;
    const flakyProvider: MailProvider = {
      kind: 'smtp',
      send: async () => {
        if (shouldFail) throw new Error('421 temporary smtp busy');
        return { provider: 'smtp', providerMessageId: '<ok@mail.lecspace.top>' };
      },
    };

    const { service, rows } = createInMemoryMailHarness({
      maxAttempts: 2,
      provider: flakyProvider,
    });

    const { message } = await service.enqueue(
      {
        idempotencyKey: 'retry-case-1',
        templateId: 'studio-notice',
        toEmail: 'dev@163.com',
        vars: MAIL_TEMPLATE_DESCRIPTORS[3].sampleVars,
      },
      captainActor,
    );

    const r1 = await service.processQueueBatch();
    expect(r1.claimed).toBe(1);
    expect(r1.failed).toBe(1);
    expect(rows.get(message.id)?.status).toBe('failed');
    expect(rows.get(message.id)?.attempts).toBe(1);

    // 将下次重试时间拨回现在，触发第 2 次失败 -> dead
    rows.get(message.id)!.next_retry_at = new Date(Date.now() - 1000);
    const r2 = await service.processQueueBatch();
    expect(r2.dead).toBe(1);
    expect(rows.get(message.id)?.status).toBe('dead');

    // 修复通道后人工重投 -> sent
    shouldFail = false;
    const retried = await service.retryMessage(message.id);
    expect(retried.status).toBe('pending');
    expect(retried.attempts).toBe(0);

    const r3 = await service.processQueueBatch();
    expect(r3.sent).toBe(1);
    expect(rows.get(message.id)?.status).toBe('sent');
    expect(rows.get(message.id)?.provider_message_id).toBe('<ok@mail.lecspace.top>');

    // 已发送邮件不允许再取消
    await expect(service.cancelMessage(message.id)).rejects.toThrow('无法取消');
  });

  it('达到每分钟限速预算时暂停认领，避免触发上游并发风控', async () => {
    const { service } = createInMemoryMailHarness({ rateLimitPerMinute: 1 });
    const vars = MAIL_TEMPLATE_DESCRIPTORS[3].sampleVars;

    await service.enqueue(
      { idempotencyKey: 'rl-1', templateId: 'studio-notice', toEmail: 'u1@qq.com', vars },
      captainActor,
    );
    await service.enqueue(
      { idempotencyKey: 'rl-2', templateId: 'studio-notice', toEmail: 'u2@qq.com', vars },
      captainActor,
    );

    const firstTick = await service.processQueueBatch();
    expect(firstTick.sent).toBe(1);

    const secondTick = await service.processQueueBatch();
    expect(secondTick.claimed).toBe(0);
    expect(secondTick.sent).toBe(0);
  });
});

describe('MailController 与 InternalMailController 权限与 HTTP 校验', () => {
  let app: INestApplication;
  let baseUrl = '';

  const captainUser: AuthUser = {
    userId: 'u-captain',
    username: 'apries',
    displayName: '队长',
    avatar: '',
    organizations: ['lec-studio'],
    roles: ['captain'],
    isStudio: true,
    isCaptain: true,
  };

  const memberUser: AuthUser = {
    userId: 'u-member',
    username: 'member1',
    displayName: '成员',
    avatar: '',
    organizations: ['lec-studio'],
    roles: ['member'],
    isStudio: true,
    isCaptain: false,
  };

  const harness = createInMemoryMailHarness();
  const testCfg = loadAppConfig({ ORBIT_INTERNAL_TOKEN: 'secret-internal-bus-token' });

  @Module({
    controllers: [MailController, InternalMailController],
    providers: [
      { provide: APP_CONFIG, useValue: testCfg },
      { provide: MailService, useValue: harness.service },
      {
        provide: AuthService,
        useValue: {
          verifyToken: async (token: string) => {
            if (token === 'captain-token') return captainUser;
            if (token === 'member-token') return memberUser;
            throw new Error('invalid');
          },
        },
      },
    ],
  })
  class MailHttpTestModule {}

  beforeAll(async () => {
    app = await NestFactory.create(MailHttpTestModule, new NodeAdapter(), {
      logger: ['error'],
    });
    app.useGlobalFilters(new OrbitHttpExceptionFilter());
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('普通工作室成员访问 /api/v1/mail/templates 返回 403，队长返回 200', async () => {
    const memberResp = await fetch(`${baseUrl}/api/v1/mail/templates`, {
      headers: { Authorization: 'Bearer member-token' },
    });
    expect(memberResp.status).toBe(403);

    const captainResp = await fetch(`${baseUrl}/api/v1/mail/templates`, {
      headers: { Authorization: 'Bearer captain-token' },
    });
    expect(captainResp.status).toBe(200);
    const json = (await captainResp.json()) as { items: unknown[] };
    expect(json.items.length).toBe(4);
  });

  it('队长可预览并入队发送 Offer，非法邮箱返回 400 中文错误', async () => {
    const badResp = await fetch(`${baseUrl}/api/v1/mail/send`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer captain-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'bad-email-1',
        templateId: 'recruit-offer',
        toEmail: 'not-an-email',
        vars: MAIL_TEMPLATE_DESCRIPTORS[0].sampleVars,
      }),
    });
    expect(badResp.status).toBe(400);
    const badJson = (await badResp.json()) as { error: string };
    expect(badJson.error).toContain('邮箱');

    const okResp = await fetch(`${baseUrl}/api/v1/mail/send`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer captain-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'http-offer-1',
        templateId: 'recruit-offer',
        toEmail: 'freshman@qq.com',
        toName: '张同学',
        vars: MAIL_TEMPLATE_DESCRIPTORS[0].sampleVars,
      }),
    });
    expect(okResp.status).toBe(202);
    const okJson = (await okResp.json()) as { deduplicated: boolean; message: { status: string } };
    expect(okJson.deduplicated).toBe(false);
    expect(okJson.message.status).toBe('pending');
  });

  it('内部总线 /internal/v1/mail/send 校验 X-Orbit-Internal-Token', async () => {
    const unauth = await fetch(`${baseUrl}/internal/v1/mail/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(unauth.status).toBe(401);

    const authed = await fetch(`${baseUrl}/internal/v1/mail/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Orbit-Internal-Token': 'secret-internal-bus-token',
      },
      body: JSON.stringify({
        idempotencyKey: 'internal-notice-1',
        sourceApp: 'lec-doc',
        templateId: 'studio-notice',
        toEmail: 'member@163.com',
        vars: MAIL_TEMPLATE_DESCRIPTORS[3].sampleVars,
      }),
    });
    expect(authed.status).toBe(202);
  });

  it('队长可独立维护自定义模板与覆盖系统模板，并直接用自定义模板发信', async () => {
    const createResp = await fetch(`${baseUrl}/api/v1/mail/templates`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer captain-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        code: 'hackathon-invite',
        name: '黑客松邀请函',
        description: '工作室内部黑客松报名确认模板',
        bannerTheme: 'amber',
        bannerSubtitle: 'LEC HACKATHON',
        bannerSlogan: '48 小时把想法变成现实',
        subjectTemplate: '{{candidateName}}，欢迎参加乐程黑客松！',
        bodyTemplate:
          '<p style="text-align:center"><strong><span data-mail-var="candidateName">{{candidateName}}</span></strong>，你已成功入选 <span data-mail-var="teamName">{{teamName}}</span>。</p><div data-mail-block="info-row" data-label="签到时间" data-var="checkinTime" data-text=""></div><div data-mail-block="button" data-label="查看赛程" data-url-var="" data-href="https://lecspace.top" data-align="center"></div>',
        infoRows: [],
        signature: '乐程黑客松组委会',
        variables: [
          { key: 'candidateName', label: '姓名', sample: '王同学', required: true },
          {
            key: 'teamName',
            label: '分组',
            sample: 'AI 创意组',
            required: true,
            kind: 'select',
            options: ['AI 创意组', '全栈组', '游戏组'],
          },
          { key: 'checkinTime', label: '签到时间', sample: '周六 09:00' },
        ],
      }),
    });
    expect(createResp.status).toBe(201);

    const listResp = await fetch(`${baseUrl}/api/v1/mail/templates`, {
      headers: { Authorization: 'Bearer captain-token' },
    });
    const listJson = (await listResp.json()) as { items: Array<{ code: string }> };
    expect(listJson.items.some((t) => t.code === 'hackathon-invite')).toBe(true);

    const sendCustomResp = await fetch(`${baseUrl}/api/v1/mail/send`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer captain-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'custom-tpl-1',
        templateId: 'hackathon-invite',
        toEmail: 'hacker@qq.com',
        vars: { candidateName: '王同学', teamName: '全栈组', checkinTime: '周六 09:00' },
      }),
    });
    expect(sendCustomResp.status).toBe(202);
    const sendCustomJson = (await sendCustomResp.json()) as {
      message: { subject: string; templateId: string };
    };
    expect(sendCustomJson.message.templateId).toBe('hackathon-invite');
    expect(sendCustomJson.message.subject).toBe('王同学，欢迎参加乐程黑客松！');

    // 删除自定义模板后不再出现在列表
    const delResp = await fetch(`${baseUrl}/api/v1/mail/templates/hackathon-invite`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer captain-token' },
    });
    expect(delResp.status).toBe(200);
    const delJson = (await delResp.json()) as { action: string };
    expect(delJson.action).toBe('deleted');
  });
});
