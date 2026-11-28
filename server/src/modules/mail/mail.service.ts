import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, type EntityManager, Repository } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import {
  MailMessageEntity,
  type MailMessageStatus,
} from './entities/mail-message.entity.js';
import { MailTemplateEntity } from './entities/mail-template.entity.js';
import {
  buildMailTemplateDescriptor,
  DEFAULT_DISCLAIMER,
  getDefaultTagForTemplate,
  getSystemMailTemplate,
  renderDynamicMailTemplate,
  SYSTEM_MAIL_TEMPLATES,
} from './mail-templates.js';
import type {
  MailActor,
  MailMessageDetailDto,
  MailMessageSummaryDto,
  MailStatusCounts,
  MailTemplateDescriptor,
  MailTemplateId,
  RenderedMailTemplate,
  SaveMailTemplateInput,
} from './mail.types.js';
import { MAIL_PROVIDER, type MailProvider } from './providers/mail-provider.interface.js';

export interface EnqueueMailInput {
  idempotencyKey: string;
  templateId: MailTemplateId;
  toEmail: string;
  toName?: string;
  subjectOverride?: string;
  replyTo?: string;
  tagName?: string;
  vars: Record<string, unknown>;
  batchId?: string | null;
}

export interface EnqueueBatchRecipient {
  toEmail: string;
  toName?: string;
  idempotencyKey?: string;
  subjectOverride?: string;
  vars: Record<string, unknown>;
}

export interface EnqueueBatchInput {
  batchKey: string;
  templateId: MailTemplateId;
  replyTo?: string;
  tagName?: string;
  recipients: EnqueueBatchRecipient[];
}

export interface ListMailMessagesQuery {
  status?: MailMessageStatus;
  batchId?: string;
  templateId?: string;
  toEmail?: string;
  limit?: number;
  offset?: number;
}

export interface DispatchBatchReport {
  recoveredStale: number;
  claimed: number;
  sent: number;
  failed: number;
  dead: number;
}

interface RawMailRow {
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
  template_vars: Record<string, unknown> | null;
  status: MailMessageStatus;
  provider: string;
  provider_message_id: string;
  attempts: number;
  max_attempts: number;
  last_error: string;
  next_retry_at: Date | string;
  locked_at: Date | string | null;
  locked_by: string;
  sent_at: Date | string | null;
  created_by: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
}

function toDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  return value instanceof Date ? value : new Date(value);
}

function sanitizeHeaderText(value: string | undefined): string {
  return (value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

/**
 * 计算失败重试的指数退避秒数（base * 2^(attempt-1)），单次最长封顶 1 小时，
 * 避免上游 SMTP/API 临时抖动时无限高频重试拖垮配额或触发风控。
 */
export function computeRetryDelaySeconds(attempt: number, baseDelaySeconds: number): number {
  const exponent = Math.max(0, attempt - 1);
  return Math.min(3600, baseDelaySeconds * Math.pow(2, exponent));
}

function mapRawRowToEntity(row: RawMailRow): MailMessageEntity {
  const entity = new MailMessageEntity();
  entity.id = row.id;
  entity.idempotencyKey = row.idempotency_key;
  entity.batchId = row.batch_id ?? null;
  entity.source = row.source;
  entity.templateId = row.template_id;
  entity.tagName = row.tag_name ?? '';
  entity.fromAddress = row.from_address;
  entity.fromName = row.from_name ?? '';
  entity.replyTo = row.reply_to ?? '';
  entity.toEmail = row.to_email;
  entity.toName = row.to_name ?? '';
  entity.subject = row.subject;
  entity.htmlBody = row.html_body;
  entity.textBody = row.text_body ?? '';
  entity.templateVars = row.template_vars ?? {};
  entity.status = row.status;
  entity.provider = row.provider ?? '';
  entity.providerMessageId = row.provider_message_id ?? '';
  entity.attempts = Number(row.attempts ?? 0);
  entity.maxAttempts = Number(row.max_attempts ?? 5);
  entity.lastError = row.last_error ?? '';
  entity.nextRetryAt = toDate(row.next_retry_at) ?? new Date();
  entity.lockedAt = toDate(row.locked_at);
  entity.lockedBy = row.locked_by ?? '';
  entity.sentAt = toDate(row.sent_at);
  entity.createdBy = row.created_by ?? '';
  entity.createdByName = row.created_by_name ?? '';
  entity.createdAt = toDate(row.created_at) ?? new Date();
  entity.updatedAt = toDate(row.updated_at) ?? new Date();
  return entity;
}

function toSummaryDto(entity: MailMessageEntity): MailMessageSummaryDto {
  return {
    id: entity.id,
    idempotencyKey: entity.idempotencyKey,
    batchId: entity.batchId,
    source: entity.source,
    templateId: entity.templateId,
    tagName: entity.tagName,
    fromAddress: entity.fromAddress,
    fromName: entity.fromName,
    replyTo: entity.replyTo,
    toEmail: entity.toEmail,
    toName: entity.toName,
    subject: entity.subject,
    status: entity.status,
    provider: entity.provider,
    providerMessageId: entity.providerMessageId,
    attempts: entity.attempts,
    maxAttempts: entity.maxAttempts,
    lastError: entity.lastError,
    nextRetryAt: entity.nextRetryAt.toISOString(),
    sentAt: entity.sentAt ? entity.sentAt.toISOString() : null,
    createdBy: entity.createdBy,
    createdByName: entity.createdByName,
    createdAt: entity.createdAt.toISOString(),
    updatedAt: entity.updatedAt.toISOString(),
  };
}

function toDetailDto(entity: MailMessageEntity): MailMessageDetailDto {
  return {
    ...toSummaryDto(entity),
    htmlBody: entity.htmlBody,
    textBody: entity.textBody,
    templateVars: entity.templateVars ?? {},
  };
}

function emptyCounts(): MailStatusCounts {
  return {
    pending: 0,
    sending: 0,
    sent: 0,
    failed: 0,
    dead: 0,
    cancelled: 0,
    total: 0,
  };
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly workerId = `orbit-mail-${process.pid}-${randomUUID().slice(0, 8)}`;
  private draining = false;

  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Inject(MAIL_PROVIDER) private readonly provider: MailProvider,
    @InjectRepository(MailMessageEntity)
    private readonly mailRepo: Repository<MailMessageEntity>,
    @InjectRepository(MailTemplateEntity)
    private readonly templateRepo: Repository<MailTemplateEntity>,
    private readonly dataSource: DataSource,
  ) {}

  private mapTemplateEntityToDescriptor(entity: MailTemplateEntity): MailTemplateDescriptor {
    const isSystem = Boolean(getSystemMailTemplate(entity.code)) || entity.isSystem;
    return buildMailTemplateDescriptor({
      code: entity.code,
      name: entity.name,
      description: entity.description ?? '',
      defaultTag: entity.defaultTag || 'lec-orbit-recruit',
      bannerTheme: entity.bannerTheme || 'ocean',
      bannerSubtitle: entity.bannerSubtitle || 'LEC STUDIO',
      bannerSlogan: entity.bannerSlogan || entity.name,
      subjectTemplate: entity.subjectTemplate,
      bodyTemplate: entity.bodyTemplate,
      infoRows: Array.isArray(entity.infoRows) ? entity.infoRows : [],
      signature: entity.signature || '乐程软件工作室',
      disclaimer: entity.disclaimer || DEFAULT_DISCLAIMER,
      variables: Array.isArray(entity.variables) ? entity.variables : [],
      isSystem,
      isCustomized: isSystem,
      updatedByName: entity.updatedByName || undefined,
      updatedAt: entity.updatedAt ? entity.updatedAt.toISOString() : undefined,
    });
  }

  /**
   * 获取全部可用模板：系统预设（若有 DB 覆盖则展示覆盖版本）在前，队长自定义模板按更新时间倒序在后。
   */
  async listTemplates(): Promise<MailTemplateDescriptor[]> {
    const stored = await this.templateRepo.find({
      order: { updatedAt: 'DESC' },
    });
    const storedByCode = new Map<string, MailTemplateEntity>(
      stored.map((item) => [item.code, item]),
    );

    const systemList = SYSTEM_MAIL_TEMPLATES.map((sys) => {
      const override = storedByCode.get(sys.code);
      return override ? this.mapTemplateEntityToDescriptor(override) : sys;
    });

    const customList = stored
      .filter((item) => !getSystemMailTemplate(item.code))
      .map((item) => this.mapTemplateEntityToDescriptor(item));

    return [...systemList, ...customList];
  }

  /** 按模板编码解析最新生效模板（优先 DB 定制/自定义版本，其次系统内置默认）。 */
  async resolveTemplate(code: string): Promise<MailTemplateDescriptor> {
    const normalizedCode = code.trim().toLowerCase();
    const stored = await this.templateRepo.findOne({ where: { code: normalizedCode } });
    if (stored) {
      return this.mapTemplateEntityToDescriptor(stored);
    }
    const builtin = getSystemMailTemplate(normalizedCode);
    if (builtin) {
      return builtin;
    }
    throw new NotFoundException(`未找到邮件模板：${normalizedCode}`);
  }

  private normalizeTemplateCode(rawCode: string | undefined, fallbackName: string): string {
    const candidate = (rawCode ?? '').trim().toLowerCase();
    if (candidate) {
      if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(candidate)) {
        throw new BadRequestException(
          '模板编码仅支持 2~64 位小写字母、数字、短横线或下划线，且需以字母或数字开头',
        );
      }
      return candidate;
    }
    const slugFromName = fallbackName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28);
    return `tpl-${slugFromName || 'custom'}-${randomUUID().slice(0, 6)}`;
  }

  private sanitizeTemplatePayload(input: SaveMailTemplateInput) {
    const seenKeys = new Set<string>();
    const variables = (input.variables ?? [])
      .map((v) => ({
        key: v.key.trim(),
        label: v.label.trim() || v.key.trim(),
        placeholder: v.placeholder?.trim() || undefined,
        sample: v.sample ?? '',
        required: Boolean(v.required),
        kind: v.kind ?? 'text',
        options:
          v.kind === 'select' && Array.isArray(v.options)
            ? v.options.map((o) => o.trim()).filter(Boolean).slice(0, 30)
            : undefined,
        advanced: Boolean(v.advanced),
        batchColumn: v.batchColumn,
      }))
      .filter((v) => {
        if (!/^[a-zA-Z0-9_]{1,40}$/.test(v.key) || seenKeys.has(v.key)) return false;
        seenKeys.add(v.key);
        return true;
      });

    const infoRows = (input.infoRows ?? [])
      .map((row) => ({
        label: row.label.trim(),
        value: row.value.trim(),
      }))
      .filter((row) => row.label && row.value);

    return {
      name: input.name.trim(),
      description: (input.description ?? '').trim(),
      defaultTag: (input.defaultTag ?? '').trim() || 'lec-orbit-recruit',
      bannerTheme: input.bannerTheme,
      bannerSubtitle: input.bannerSubtitle.trim() || 'LEC STUDIO',
      bannerSlogan: input.bannerSlogan.trim() || input.name.trim(),
      subjectTemplate: input.subjectTemplate.trim(),
      bodyTemplate: input.bodyTemplate.trim(),
      infoRows,
      signature: input.signature.trim() || '乐程软件工作室',
      disclaimer: (input.disclaimer ?? '').trim() || DEFAULT_DISCLAIMER,
      variables,
    };
  }

  async createTemplate(
    input: SaveMailTemplateInput,
    actor: MailActor,
  ): Promise<MailTemplateDescriptor> {
    const code = this.normalizeTemplateCode(input.code, input.name);
    if (getSystemMailTemplate(code)) {
      throw new ConflictException(`模板编码 ${code} 为系统保留编码，请换一个编码或直接编辑对应系统模板`);
    }
    const existed = await this.templateRepo.findOne({ where: { code } });
    if (existed) {
      throw new ConflictException(`模板编码 ${code} 已存在，请更换编码`);
    }

    const clean = this.sanitizeTemplatePayload(input);
    const now = new Date();
    const entity = new MailTemplateEntity();
    entity.id = randomUUID();
    entity.code = code;
    entity.name = clean.name;
    entity.description = clean.description;
    entity.defaultTag = clean.defaultTag;
    entity.bannerTheme = clean.bannerTheme;
    entity.bannerSubtitle = clean.bannerSubtitle;
    entity.bannerSlogan = clean.bannerSlogan;
    entity.subjectTemplate = clean.subjectTemplate;
    entity.bodyTemplate = clean.bodyTemplate;
    entity.infoRows = clean.infoRows;
    entity.signature = clean.signature;
    entity.disclaimer = clean.disclaimer;
    entity.variables = clean.variables;
    entity.isSystem = false;
    entity.updatedBy = actor.userId;
    entity.updatedByName = actor.displayName;
    entity.createdAt = now;
    entity.updatedAt = now;

    await this.templateRepo.save(entity);
    return this.mapTemplateEntityToDescriptor(entity);
  }

  async upsertTemplate(
    code: string,
    input: SaveMailTemplateInput,
    actor: MailActor,
  ): Promise<MailTemplateDescriptor> {
    const normalizedCode = this.normalizeTemplateCode(code, input.name);
    const isSystem = Boolean(getSystemMailTemplate(normalizedCode));
    const existing = await this.templateRepo.findOne({ where: { code: normalizedCode } });
    const clean = this.sanitizeTemplatePayload(input);
    const now = new Date();

    const entity = existing ?? new MailTemplateEntity();
    if (!existing) {
      entity.id = randomUUID();
      entity.code = normalizedCode;
      entity.createdAt = now;
    }
    entity.name = clean.name;
    entity.description = clean.description;
    entity.defaultTag = clean.defaultTag;
    entity.bannerTheme = clean.bannerTheme;
    entity.bannerSubtitle = clean.bannerSubtitle;
    entity.bannerSlogan = clean.bannerSlogan;
    entity.subjectTemplate = clean.subjectTemplate;
    entity.bodyTemplate = clean.bodyTemplate;
    entity.infoRows = clean.infoRows;
    entity.signature = clean.signature;
    entity.disclaimer = clean.disclaimer;
    entity.variables = clean.variables;
    entity.isSystem = isSystem;
    entity.updatedBy = actor.userId;
    entity.updatedByName = actor.displayName;
    entity.updatedAt = now;

    await this.templateRepo.save(entity);
    return this.mapTemplateEntityToDescriptor(entity);
  }

  async deleteOrResetTemplate(code: string): Promise<{
    code: string;
    action: 'deleted' | 'reset';
    template?: MailTemplateDescriptor;
  }> {
    const normalizedCode = code.trim().toLowerCase();
    const systemDefault = getSystemMailTemplate(normalizedCode);
    const existing = await this.templateRepo.findOne({ where: { code: normalizedCode } });

    if (systemDefault) {
      if (existing) {
        await this.templateRepo.remove(existing);
      }
      return {
        code: normalizedCode,
        action: 'reset',
        template: systemDefault,
      };
    }

    if (!existing) {
      throw new NotFoundException(`未找到自定义模板：${normalizedCode}`);
    }
    await this.templateRepo.remove(existing);
    return {
      code: normalizedCode,
      action: 'deleted',
    };
  }

  async previewTemplate(params: {
    templateId: MailTemplateId;
    vars: Record<string, unknown>;
    subjectOverride?: string;
  }): Promise<RenderedMailTemplate> {
    const template = await this.resolveTemplate(params.templateId);
    return renderDynamicMailTemplate(
      template,
      params.vars,
      sanitizeHeaderText(params.subjectOverride) || undefined,
    );
  }

  async getStatus(): Promise<{
    provider: string;
    configured: boolean;
    fromAddress: string;
    fromName: string;
    replyTo: string;
    workerEnabled: boolean;
    rateLimitPerMinute: number;
    maxAttempts: number;
    counts: MailStatusCounts;
    sentLast24Hours: number;
  }> {
    const [counts, sent24hRows] = await Promise.all([
      this.countByStatus(),
      this.dataSource.query<Array<{ cnt: string }>>(
        `SELECT COUNT(*)::text AS cnt FROM mail_messages WHERE status = 'sent' AND sent_at >= NOW() - INTERVAL '24 hours'`,
      ),
    ]);

    const configured = this.isProviderConfigured();

    return {
      provider: this.provider.kind,
      configured,
      fromAddress: this.cfg.mail.fromAddress,
      fromName: this.cfg.mail.fromName,
      replyTo: this.cfg.mail.replyTo,
      workerEnabled: this.cfg.mail.workerEnabled,
      rateLimitPerMinute: this.cfg.mail.rateLimitPerMinute,
      maxAttempts: this.cfg.mail.maxAttempts,
      counts,
      sentLast24Hours: Number(sent24hRows[0]?.cnt ?? 0),
    };
  }

  private isProviderConfigured(): boolean {
    switch (this.provider.kind) {
      case 'dry-run':
        return true;
      case 'smtp':
        return Boolean(
          this.cfg.mail.smtpHost && this.cfg.mail.smtpUser && this.cfg.mail.smtpPass,
        );
      case 'aliyun-dm':
        return Boolean(
          this.cfg.mail.aliyunAccessKeyId && this.cfg.mail.aliyunAccessKeySecret,
        );
      default:
        return false;
    }
  }

  async enqueue(
    input: EnqueueMailInput,
    actor: MailActor,
  ): Promise<{ deduplicated: boolean; message: MailMessageSummaryDto }> {
    const result = await this.insertOutboxRow(this.mailRepo.manager, input, actor);
    if (!result.deduplicated && this.cfg.mail.workerEnabled) {
      void this.processQueueBatch().catch((err) => {
        this.logger.warn(
          `触发即时发信失败（将由后台轮询兜底）: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
    return result;
  }

  async enqueueBatch(
    input: EnqueueBatchInput,
    actor: MailActor,
  ): Promise<{
    batchId: string;
    total: number;
    queued: number;
    deduplicated: number;
    items: Array<{ deduplicated: boolean; message: MailMessageSummaryDto }>;
  }> {
    if (input.recipients.length === 0) {
      throw new BadRequestException('收件人列表不能为空');
    }
    if (input.recipients.length > 1000) {
      throw new BadRequestException('单次批量发信最多支持 1000 位收件人');
    }

    const batchId = randomUUID();
    const batchKey = input.batchKey.trim();

    // 先在事务外完成全部模板校验与渲染，确保只要有一条参数错误就整体 400 拒绝，避免半截入队
    const prepared = input.recipients.map((recipient, idx) => {
      const toEmail = recipient.toEmail.trim().toLowerCase();
      const idempotencyKey =
        recipient.idempotencyKey?.trim() || `${batchKey}:${toEmail}`;
      if (!idempotencyKey) {
        throw new BadRequestException(`第 ${idx + 1} 位收件人缺少幂等键`);
      }
      return {
        idempotencyKey,
        templateId: input.templateId,
        toEmail,
        toName: sanitizeHeaderText(recipient.toName),
        subjectOverride: sanitizeHeaderText(recipient.subjectOverride) || undefined,
        replyTo: input.replyTo,
        tagName: input.tagName,
        vars: recipient.vars,
        batchId,
      };
    });

    const resolvedTemplate = await this.resolveTemplate(input.templateId);

    // 先预渲染校验所有收件人模板变量
    for (let i = 0; i < prepared.length; i += 1) {
      try {
        renderDynamicMailTemplate(
          resolvedTemplate,
          prepared[i].vars,
          prepared[i].subjectOverride,
        );
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new BadRequestException(
          `第 ${i + 1} 位收件人（${prepared[i].toEmail}）模板参数校验失败: ${reason}`,
        );
      }
    }

    const items = await this.dataSource.transaction(async (manager) => {
      const results: Array<{ deduplicated: boolean; message: MailMessageSummaryDto }> = [];
      for (const entry of prepared) {
        const res = await this.insertOutboxRow(manager, entry, actor, resolvedTemplate);
        results.push(res);
      }
      return results;
    });

    const queued = items.filter((item) => !item.deduplicated).length;
    const deduplicated = items.length - queued;

    if (queued > 0 && this.cfg.mail.workerEnabled) {
      void this.processQueueBatch().catch((err) => {
        this.logger.warn(
          `批量发信即时唤醒失败（将由后台轮询兜底）: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }

    return {
      batchId,
      total: items.length,
      queued,
      deduplicated,
      items,
    };
  }

  /**
   * 幂等写入发件箱表（Transactional Outbox）：
   * 借助 PostgreSQL UNIQUE(idempotency_key) + ON CONFLICT DO NOTHING 实现并发安全的去重；
   * 若幂等键已存在则直接返回原记录，确保重试或重复点击“发送 Offer”绝不重复外发。
   */
  private async insertOutboxRow(
    manager: EntityManager,
    input: EnqueueMailInput,
    actor: MailActor,
    preloadedTemplate?: MailTemplateDescriptor,
  ): Promise<{ deduplicated: boolean; message: MailMessageSummaryDto }> {
    const idempotencyKey = input.idempotencyKey.trim();
    if (!idempotencyKey) {
      throw new BadRequestException('必须提供 idempotencyKey 以防止重复发信');
    }

    const template = preloadedTemplate ?? (await this.resolveTemplate(input.templateId));
    const rendered = renderDynamicMailTemplate(
      template,
      input.vars,
      sanitizeHeaderText(input.subjectOverride) || undefined,
    );

    const now = new Date();
    const id = randomUUID();
    const toEmail = input.toEmail.trim().toLowerCase();
    const toName = sanitizeHeaderText(input.toName);
    const replyTo = (input.replyTo ?? this.cfg.mail.replyTo ?? '').trim().toLowerCase();
    const tagName =
      sanitizeHeaderText(input.tagName) ||
      this.cfg.mail.aliyunTagName ||
      template.defaultTag ||
      getDefaultTagForTemplate(input.templateId);

    const inserted = await manager.query<RawMailRow[]>(
      `
      INSERT INTO mail_messages (
        id, idempotency_key, batch_id, source, template_id, tag_name,
        from_address, from_name, reply_to, to_email, to_name,
        subject, html_body, text_body, template_vars,
        status, provider, provider_message_id,
        attempts, max_attempts, last_error, next_retry_at,
        locked_at, locked_by, sent_at,
        created_by, created_by_name, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11,
        $12, $13, $14, $15::jsonb,
        'pending', '', '',
        0, $16, '', $17,
        NULL, '', NULL,
        $18, $19, $20, $21
      )
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING *
      `,
      [
        id,
        idempotencyKey,
        input.batchId ?? null,
        actor.source,
        rendered.templateId,
        tagName,
        this.cfg.mail.fromAddress,
        sanitizeHeaderText(this.cfg.mail.fromName),
        replyTo,
        toEmail,
        toName,
        sanitizeHeaderText(rendered.subject),
        rendered.htmlBody,
        rendered.textBody,
        JSON.stringify(rendered.normalizedVars),
        this.cfg.mail.maxAttempts,
        now,
        actor.userId,
        actor.displayName,
        now,
        now,
      ],
    );

    if (inserted.length > 0) {
      return {
        deduplicated: false,
        message: toSummaryDto(mapRawRowToEntity(inserted[0])),
      };
    }

    const existing = await manager.findOne(MailMessageEntity, {
      where: { idempotencyKey },
    });
    if (!existing) {
      throw new Error(`幂等键 ${idempotencyKey} 冲突但未查询到既有记录`);
    }
    return {
      deduplicated: true,
      message: toSummaryDto(existing),
    };
  }

  async listMessages(query: ListMailMessagesQuery): Promise<{
    items: MailMessageSummaryDto[];
    counts: MailStatusCounts;
  }> {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const offset = Math.max(query.offset ?? 0, 0);

    const qb = this.mailRepo.createQueryBuilder('m');
    if (query.status) {
      qb.andWhere('m.status = :status', { status: query.status });
    }
    if (query.batchId) {
      qb.andWhere('m.batch_id = :batchId', { batchId: query.batchId });
    }
    if (query.templateId) {
      qb.andWhere('m.template_id = :templateId', { templateId: query.templateId });
    }
    if (query.toEmail) {
      qb.andWhere('m.to_email ILIKE :toEmail', { toEmail: `%${query.toEmail.trim()}%` });
    }

    qb.orderBy('m.created_at', 'DESC').take(limit).skip(offset);

    const [entities, counts] = await Promise.all([
      qb.getMany(),
      this.countByStatus(query.batchId),
    ]);

    return {
      items: entities.map(toSummaryDto),
      counts,
    };
  }

  async getMessage(id: string): Promise<MailMessageDetailDto> {
    const entity = await this.mailRepo.findOne({ where: { id } });
    if (!entity) {
      throw new NotFoundException('未找到对应邮件记录');
    }
    return toDetailDto(entity);
  }

  async getBatchSummary(batchId: string): Promise<{
    batchId: string;
    counts: MailStatusCounts;
    items: MailMessageSummaryDto[];
  }> {
    const [counts, entities] = await Promise.all([
      this.countByStatus(batchId),
      this.mailRepo.find({
        where: { batchId },
        order: { createdAt: 'ASC' },
        take: 1000,
      }),
    ]);

    if (counts.total === 0) {
      throw new NotFoundException('未找到对应发信批次');
    }

    return {
      batchId,
      counts,
      items: entities.map(toSummaryDto),
    };
  }

  async retryMessage(id: string): Promise<MailMessageSummaryDto> {
    const entity = await this.mailRepo.findOne({ where: { id } });
    if (!entity) {
      throw new NotFoundException('未找到对应邮件记录');
    }
    if (entity.status !== 'dead' && entity.status !== 'failed') {
      throw new BadRequestException(`当前状态为 ${entity.status}，仅失败或死信邮件允许重试`);
    }

    const now = new Date();
    entity.status = 'pending';
    entity.attempts = 0;
    entity.lastError = '';
    entity.nextRetryAt = now;
    entity.lockedAt = null;
    entity.lockedBy = '';
    entity.updatedAt = now;

    await this.mailRepo.save(entity);

    if (this.cfg.mail.workerEnabled) {
      void this.processQueueBatch().catch(() => undefined);
    }

    return toSummaryDto(entity);
  }

  async retryBatchFailed(batchId: string): Promise<{ batchId: string; retriedCount: number }> {
    const updated = await this.dataSource.query<Array<{ id: string }>>(
      `
      UPDATE mail_messages
      SET status = 'pending',
          attempts = 0,
          last_error = '',
          next_retry_at = NOW(),
          locked_at = NULL,
          locked_by = '',
          updated_at = NOW()
      WHERE batch_id = $1
        AND status IN ('failed', 'dead')
      RETURNING id
      `,
      [batchId],
    );

    if (updated.length > 0 && this.cfg.mail.workerEnabled) {
      void this.processQueueBatch().catch(() => undefined);
    }

    return {
      batchId,
      retriedCount: updated.length,
    };
  }

  async cancelMessage(id: string): Promise<MailMessageSummaryDto> {
    const entity = await this.mailRepo.findOne({ where: { id } });
    if (!entity) {
      throw new NotFoundException('未找到对应邮件记录');
    }
    if (entity.status !== 'pending' && entity.status !== 'failed') {
      throw new BadRequestException(`当前状态为 ${entity.status}，无法取消`);
    }

    entity.status = 'cancelled';
    entity.lockedAt = null;
    entity.lockedBy = '';
    entity.updatedAt = new Date();

    await this.mailRepo.save(entity);
    return toSummaryDto(entity);
  }

  /**
   * 后台投递主循环（单轮）：
   * 1. 回收超时失联的 sending 锁；
   * 2. 计算滑动 1 分钟发送预算，防止触发第三方并发/频率风控；
   * 3. 使用 PostgreSQL FOR UPDATE SKIP LOCKED 原子认领待发任务（多副本安全）；
   * 4. 逐封投递并写回 sent / 指数退避 failed / dead 状态。
   */
  async processQueueBatch(): Promise<DispatchBatchReport> {
    if (this.draining) {
      return { recoveredStale: 0, claimed: 0, sent: 0, failed: 0, dead: 0 };
    }

    this.draining = true;
    const report: DispatchBatchReport = {
      recoveredStale: 0,
      claimed: 0,
      sent: 0,
      failed: 0,
      dead: 0,
    };

    try {
      report.recoveredStale = await this.recoverStaleLocks();

      const remainingBudget = await this.getRemainingMinuteBudget();
      if (remainingBudget <= 0) {
        return report;
      }

      // 将每分钟限速平滑分摊到每次轮询，避免 1 秒内瞬时突发
      const ticksPerMinute = Math.max(1, Math.floor(60_000 / this.cfg.mail.workerIntervalMs));
      const smoothBatchCap = Math.max(
        1,
        Math.ceil(this.cfg.mail.rateLimitPerMinute / ticksPerMinute),
      );
      const claimLimit = Math.min(remainingBudget, smoothBatchCap, 20);

      const claimed = await this.claimDueMessages(claimLimit);
      report.claimed = claimed.length;

      for (const message of claimed) {
        const outcome = await this.dispatchClaimedMessage(message);
        if (outcome === 'sent') report.sent += 1;
        else if (outcome === 'dead') report.dead += 1;
        else report.failed += 1;
      }

      return report;
    } finally {
      this.draining = false;
    }
  }

  /**
   * 回收僵死投递锁：
   * 若某副本在 status='sending' 期间崩溃重启，超过 staleLockSeconds 后自动将其释放回队列（或达到重试上限转 dead）。
   */
  private async recoverStaleLocks(): Promise<number> {
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `
      UPDATE mail_messages
      SET status = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'failed' END,
          last_error = CASE
            WHEN attempts >= max_attempts THEN '投递任务超时中断且已达最大重试次数'
            ELSE '投递任务超时中断，已自动重新入队'
          END,
          next_retry_at = NOW(),
          locked_at = NULL,
          locked_by = '',
          updated_at = NOW()
      WHERE status = 'sending'
        AND locked_at IS NOT NULL
        AND locked_at < NOW() - ($1 * INTERVAL '1 second')
      RETURNING id
      `,
      [this.cfg.mail.staleLockSeconds],
    );
    if (rows.length > 0) {
      this.logger.warn(`回收 ${rows.length} 条超时未释放的邮件投递锁`);
    }
    return rows.length;
  }

  private async getRemainingMinuteBudget(): Promise<number> {
    const rows = await this.dataSource.query<Array<{ cnt: string }>>(
      `
      SELECT COUNT(*)::text AS cnt
      FROM mail_messages
      WHERE (status = 'sent' AND sent_at >= NOW() - INTERVAL '1 minute')
         OR status = 'sending'
      `,
    );
    const used = Number(rows[0]?.cnt ?? 0);
    return Math.max(0, this.cfg.mail.rateLimitPerMinute - used);
  }

  private async claimDueMessages(limit: number): Promise<MailMessageEntity[]> {
    if (limit <= 0) return [];
    const rows = await this.dataSource.query<RawMailRow[]>(
      `
      WITH candidate AS (
        SELECT id
        FROM mail_messages
        WHERE status IN ('pending', 'failed')
          AND next_retry_at <= NOW()
        ORDER BY next_retry_at ASC, created_at ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE mail_messages m
      SET status = 'sending',
          locked_at = NOW(),
          locked_by = $2,
          attempts = m.attempts + 1,
          updated_at = NOW()
      FROM candidate
      WHERE m.id = candidate.id
      RETURNING m.*
      `,
      [limit, this.workerId],
    );
    return rows.map(mapRawRowToEntity);
  }

  private async dispatchClaimedMessage(
    message: MailMessageEntity,
  ): Promise<'sent' | 'failed' | 'dead'> {
    try {
      const result = await this.provider.send({
        messageId: message.id,
        fromAddress: message.fromAddress,
        fromName: message.fromName,
        replyTo: message.replyTo || undefined,
        toEmail: message.toEmail,
        toName: message.toName || undefined,
        subject: message.subject,
        htmlBody: message.htmlBody,
        textBody: message.textBody,
        tagName: message.tagName || undefined,
      });

      await this.dataSource.query(
        `
        UPDATE mail_messages
        SET status = 'sent',
            provider = $2,
            provider_message_id = $3,
            last_error = '',
            locked_at = NULL,
            locked_by = '',
            sent_at = NOW(),
            updated_at = NOW()
        WHERE id = $1
        `,
        [message.id, result.provider, result.providerMessageId],
      );
      return 'sent';
    } catch (err) {
      const errorMessage = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
      const isDead = message.attempts >= message.maxAttempts;
      const delaySec = computeRetryDelaySeconds(
        message.attempts,
        this.cfg.mail.retryBaseDelaySeconds,
      );
      const nextRetryAt = new Date(Date.now() + delaySec * 1000);

      await this.dataSource.query(
        `
        UPDATE mail_messages
        SET status = $2,
            provider = $3,
            last_error = $4,
            next_retry_at = $5,
            locked_at = NULL,
            locked_by = '',
            updated_at = NOW()
        WHERE id = $1
        `,
        [
          message.id,
          isDead ? 'dead' : 'failed',
          this.provider.kind,
          errorMessage,
          nextRetryAt,
        ],
      );

      this.logger.warn(
        `邮件投递失败 id=${message.id} to=${message.toEmail} attempt=${message.attempts}/${message.maxAttempts} status=${isDead ? 'dead' : 'failed'} err=${errorMessage}`,
      );
      return isDead ? 'dead' : 'failed';
    }
  }

  private async countByStatus(batchId?: string): Promise<MailStatusCounts> {
    const counts = emptyCounts();
    const rows = batchId
      ? await this.dataSource.query<Array<{ status: MailMessageStatus; cnt: string }>>(
          `SELECT status, COUNT(*)::text AS cnt FROM mail_messages WHERE batch_id = $1 GROUP BY status`,
          [batchId],
        )
      : await this.dataSource.query<Array<{ status: MailMessageStatus; cnt: string }>>(
          `SELECT status, COUNT(*)::text AS cnt FROM mail_messages GROUP BY status`,
        );

    for (const row of rows) {
      const n = Number(row.cnt ?? 0);
      if (row.status in counts) {
        counts[row.status] = n;
      }
      counts.total += n;
    }
    return counts;
  }
}
