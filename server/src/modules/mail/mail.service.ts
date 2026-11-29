import { createHash, randomUUID } from 'node:crypto';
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
import { MAIL_PROVIDER, MailDeliveryUncertainError, type MailProvider } from './providers/mail-provider.interface.js';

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

const UNCERTAIN_DELIVERY_PREFIX = '投递状态未知';

function toDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  return value instanceof Date ? value : new Date(value);
}

function sanitizeHeaderText(value: string | undefined): string {
  return (value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function sanitizeMailTag(value: string): string {
  const tag = value.trim();
  if (tag && !/^[A-Za-z0-9_-]{1,64}$/.test(tag)) {
    throw new BadRequestException('邮件标签仅支持字母、数字、下划线及短横线，最多 64 字符');
  }
  return tag;
}

/**
 * 基于模板编码与 batchKey 派生确定性 UUID v5 作为批次编号：
 * 相同模板与批次幂等前缀在重复提交、追加收件人或并发重试时恒定映射到同一 batchId，
 * 避免全量去重后返回不存在任何记录的空 batchId 导致前端查询进度 404。
 */
export function deriveStableBatchId(templateCode: string, batchKey: string): string {
  const bytes = createHash('sha256')
    .update(`lec-orbit:mail-batch:v1:${templateCode}:${batchKey}`)
    .digest()
    .subarray(0, 16);
  // 写入 RFC 4122 UUID v5 版本位与变体位，确保满足 PostgreSQL UUID 与 Zod uuid() 校验
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

interface PendingSentWrite {
  id: string;
  provider: string;
  providerMessageId: string;
  maskedTo: string;
  sentAt: Date;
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
    retryable: (entity.status === 'failed' || entity.status === 'dead') &&
      !entity.lastError.startsWith(UNCERTAIN_DELIVERY_PREFIX),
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
  private stopping = false;
  private activeDrainPromise: Promise<DispatchBatchReport> | null = null;
  private lastImmediateWakeAt = 0;
  /** 外发成功但数据库写回 sent 遇瞬断时暂存待补写记录，在下一轮巡检和停机前优先落库，杜绝重发。 */
  private readonly pendingSentWrites = new Map<string, PendingSentWrite>();

  private get dispatchBudgetMs(): number {
    return (this.provider.dispatchBudgetMs ?? 20_000) + 5_000;
  }

  private get leaseSeconds(): number {
    return Math.max(this.cfg.mail.staleLockSeconds, Math.ceil(this.dispatchBudgetMs / 1000) + 1);
  }

  /** 优雅停机：阻止认领新任务并等待在途发信落库。 */
  async beginShutdown(): Promise<void> {
    this.stopping = true;
    if (this.activeDrainPromise) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      await Promise.race([
        this.activeDrainPromise.catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.dispatchBudgetMs);
          timer.unref?.();
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
    this.provider.close?.();
    if (this.pendingSentWrites.size > 0) {
      await this.flushPendingSentWrites();
      if (this.pendingSentWrites.size > 0) {
        this.logger.error(`停机时仍有 ${this.pendingSentWrites.size} 条发信回执未落库，投递状态待核对`);
      }
    }
  }

  /** 对立即唤醒投递做 500ms 节流，防止短时多次批量入队击穿每分钟限速预算。 */
  private scheduleImmediateWake(): void {
    if (this.stopping || !this.cfg.mail.workerEnabled) return;
    const now = Date.now();
    if (now - this.lastImmediateWakeAt < 500) return;
    this.lastImmediateWakeAt = now;
    void this.processQueueBatch().catch((err) => {
      this.logger.warn(
        `邮件队列即时唤醒失败（将由后台轮询兜底）: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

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
    if (Object.values(input).some((value) => typeof value === 'string' && value.includes('\0')) ||
        input.variables?.some((variable) => Object.values(variable).some((value) =>
          typeof value === 'string' ? value.includes('\0') :
            Array.isArray(value) && value.some((option) => option.includes('\0'))
        )) ||
        input.infoRows?.some((row) => row.label.includes('\0') || row.value.includes('\0'))) {
      throw new BadRequestException('邮件模板不能包含空字节');
    }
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
      defaultTag: sanitizeMailTag(input.defaultTag ?? '') || 'lec-orbit-recruit',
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
    entity.updatedBy = actor.userId.slice(0, 64);
    entity.updatedByName = actor.displayName.slice(0, 64);
    entity.createdAt = now;
    entity.updatedAt = now;

    try {
      await this.templateRepo.save(entity);
    } catch (err) {
      const pgCode =
        (err as { code?: string; driverError?: { code?: string } })?.code ??
        (err as { driverError?: { code?: string } })?.driverError?.code;
      if (pgCode === '23505') {
        throw new ConflictException(`模板编码 ${code} 已存在，请更换编码`);
      }
      throw err;
    }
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
    entity.updatedBy = actor.userId.slice(0, 64);
    entity.updatedByName = actor.displayName.slice(0, 64);
    entity.updatedAt = now;

    try {
      await this.templateRepo.save(entity);
    } catch (err) {
      const pgCode = (err as { code?: string; driverError?: { code?: string } })?.code ??
        (err as { driverError?: { code?: string } })?.driverError?.code;
      if (!existing && pgCode === '23505') {
        throw new ConflictException('模板已被其他请求创建，请刷新后再编辑');
      }
      throw err;
    }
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
    const [counts, sentLast24Hours] = await Promise.all([
      this.countByStatus(),
      this.mailRepo
        .createQueryBuilder('m')
        .where('m.status = :status', { status: 'sent' })
        .andWhere("m.sent_at >= NOW() - INTERVAL '24 hours'")
        .getCount(),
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
      sentLast24Hours,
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
    const template = await this.resolveTemplate(input.templateId);
    const entry = this.prepareOutboxRow(input, actor, template);
    const [inserted] = await this.insertOutboxRows(this.mailRepo.manager, [entry]);
    const existing = inserted
      ? mapRawRowToEntity(inserted)
      : await this.mailRepo.findOne({ where: { idempotencyKey: entry.idempotencyKey } });
    if (!existing) throw new Error('幂等键冲突后未查询到原邮件记录');
    const result = { deduplicated: !inserted, message: toSummaryDto(existing) };
    if (!result.deduplicated && this.cfg.mail.workerEnabled) {
      this.scheduleImmediateWake();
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

    const batchKey = input.batchKey.trim();
    if (!batchKey || batchKey.includes('\0')) throw new BadRequestException('批次幂等前缀无效');

    // 在事务外完成模板校验与渲染，任何无效收件人都会整批拒绝。
    const template = await this.resolveTemplate(input.templateId);
    const stableBatchId = deriveStableBatchId(template.code, batchKey);
    const keyPrefix = `${template.code}:${batchKey}:`;
    const prepared = input.recipients.map((recipient, index) => {
      const toEmail = recipient.toEmail.trim().toLowerCase();
      try {
        return this.prepareOutboxRow({
          ...recipient,
          idempotencyKey: recipient.idempotencyKey?.trim() || keyPrefix + toEmail,
          templateId: template.code,
          replyTo: input.replyTo,
          tagName: input.tagName,
        }, actor, template);
      } catch (err) {
        if (!(err instanceof BadRequestException)) throw err;
        throw new BadRequestException(`第 ${index + 1} 位收件人参数校验失败：${err.message}`);
      }
    });

    const unique = new Map<string, (typeof prepared)[number]>();
    for (const entry of prepared) {
      const existing = unique.get(entry.idempotencyKey);
      if (existing && existing.toEmail !== entry.toEmail) {
        throw new ConflictException('同一个幂等键不能用于不同收件人');
      }
      if (!existing) unique.set(entry.idempotencyKey, entry);
    }
    const keys = [...unique.keys()].sort();

    const { batchId, items } = await this.dataSource.transaction(async (manager) => {
      // 批次合并涵盖共享自定义幂等键和历史批次，串行决定归属，单封发信仍可独立入队。
      await manager.query('SELECT pg_advisory_xact_lock(73910422)');
      const batchRows = await manager.query<Array<{ batch_id: string }>>(
        `SELECT DISTINCT batch_id FROM mail_messages
         WHERE batch_id IS NOT NULL AND (
           batch_id = $1 OR idempotency_key = ANY($2::text[])
           OR (template_id = $3 AND idempotency_key = $4 || to_email)
         )`,
        [stableBatchId, keys, template.code, keyPrefix],
      );
      if (batchRows.length > 1) {
        throw new ConflictException('这些邮件已分属不同批次，请分别提交');
      }
      const batchId = batchRows[0]?.batch_id ?? stableBatchId;
      const newRows = new Map<string, RawMailRow>();
      for (let i = 0; i < keys.length; i += 200) {
        const chunk = keys.slice(i, i + 200).map((key) => ({ ...unique.get(key)!, batchId }));
        const inserted = await this.insertOutboxRows(manager, chunk);
        for (const row of inserted) newRows.set(row.idempotency_key, row);
      }

      const deduplicatedKeys = keys.filter((key) => !newRows.has(key));
      const oldRows = deduplicatedKeys.length === 0 ? [] : await manager.query<RawMailRow[]>(
        'SELECT * FROM mail_messages WHERE idempotency_key = ANY($1::text[])',
        [deduplicatedKeys],
      );
      const rows = new Map(newRows);
      const adoptIds: string[] = [];
      for (const row of oldRows) {
        if (
          row.template_id !== template.code ||
          row.to_email !== unique.get(row.idempotency_key)?.toEmail ||
          (row.batch_id !== null && row.batch_id !== batchId)
        ) {
          throw new ConflictException('幂等键已被其他模板、收件人或批次使用');
        }
        if (row.batch_id === null) {
          adoptIds.push(row.id);
          row.batch_id = batchId;
        }
        rows.set(row.idempotency_key, row);
      }
      if (adoptIds.length > 0) {
        await manager.query('UPDATE mail_messages SET batch_id = $1 WHERE batch_id IS NULL AND id = ANY($2::uuid[])',
          [batchId, adoptIds]);
      }
      const items = prepared.map(({ idempotencyKey }) => {
        const row = rows.get(idempotencyKey);
        if (!row) throw new Error('幂等键冲突后未查询到原邮件记录');
        return {
          deduplicated: !newRows.delete(idempotencyKey),
          message: toSummaryDto(mapRawRowToEntity(row)),
        };
      });
      return { batchId, items };
    });

    const queued = items.filter((item) => !item.deduplicated).length;
    if (queued > 0) this.scheduleImmediateWake();
    return { batchId, total: items.length, queued, deduplicated: items.length - queued, items };
  }

  private prepareOutboxRow(input: EnqueueMailInput, actor: MailActor, template: MailTemplateDescriptor) {
    const idempotencyKey = input.idempotencyKey.trim();
    if (!idempotencyKey || idempotencyKey.includes('\0')) {
      throw new BadRequestException('必须提供有效的 idempotencyKey 以防止重复发信');
    }
    const toEmail = input.toEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(toEmail) || /[\r\n\0]/.test(toEmail)) {
      throw new BadRequestException('收件人邮箱格式不合法');
    }
    const replyTo = (input.replyTo ?? this.cfg.mail.replyTo ?? '').trim().toLowerCase();
    if (replyTo && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyTo) || /[\r\n\0]/.test(replyTo))) {
      throw new BadRequestException('回复邮箱（replyTo）格式不合法');
    }
    if ([input.toName, input.subjectOverride, actor.userId, actor.displayName, actor.source, ...Object.keys(input.vars)]
      .some((value) => value?.includes('\0'))) {
      throw new BadRequestException('邮件字段不能包含空字节');
    }
    const rendered = renderDynamicMailTemplate(
      template, input.vars, sanitizeHeaderText(input.subjectOverride) || undefined,
    );
    const subject = sanitizeHeaderText(rendered.subject).slice(0, 240);
    if (!subject) throw new BadRequestException('渲染后的邮件主题不能为空');

    const tagName = sanitizeMailTag(
      input.tagName || this.cfg.mail.aliyunTagName || template.defaultTag || getDefaultTagForTemplate(input.templateId),
    );
    const now = new Date();
    return {
      id: randomUUID(), idempotencyKey, batchId: input.batchId ?? null, source: actor.source,
      templateId: rendered.templateId, tagName, fromAddress: this.cfg.mail.fromAddress,
      fromName: sanitizeHeaderText(this.cfg.mail.fromName), replyTo, toEmail,
      toName: sanitizeHeaderText(input.toName).slice(0, 120), subject, htmlBody: rendered.htmlBody,
      textBody: rendered.textBody, vars: JSON.stringify(rendered.normalizedVars),
      maxAttempts: this.cfg.mail.maxAttempts, now, actor,
    };
  }

  private insertOutboxRows(
    manager: EntityManager,
    entries: Array<ReturnType<MailService['prepareOutboxRow']>>,
  ): Promise<RawMailRow[]> {
    const params: unknown[] = [];
    const tuples = entries.map((m) => {
      const fields = [
        m.id, m.idempotencyKey, m.batchId, m.source, m.templateId, m.tagName, m.fromAddress,
        m.fromName, m.replyTo, m.toEmail, m.toName, m.subject, m.htmlBody, m.textBody, m.vars,
        m.maxAttempts, m.now, m.actor.userId, m.actor.displayName, m.now, m.now,
      ];
      const p = fields.map((_, i) => `$${params.length + i + 1}`);
      params.push(...fields);
      return `(${p.slice(0, 14).join(', ')}, ${p[14]}::jsonb,
        'pending', '', '', 0, ${p[15]}, '', ${p[16]}, NULL, '', NULL,
        ${p.slice(17).join(', ')})`;
    });
    return manager.query<RawMailRow[]>(
      `INSERT INTO mail_messages (
        id, idempotency_key, batch_id, source, template_id, tag_name,
        from_address, from_name, reply_to, to_email, to_name,
        subject, html_body, text_body, template_vars, status, provider, provider_message_id,
        attempts, max_attempts, last_error, next_retry_at, locked_at, locked_by, sent_at,
        created_by, created_by_name, created_at, updated_at
      ) VALUES ${tuples.join(', ')}
      ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
      params,
    );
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
      const literal = query.toEmail.trim().replace(/[\\%_]/g, '\\$&');
      qb.andWhere('m.to_email ILIKE :toEmail', { toEmail: `%${literal}%` });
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

  /** 原子条件重试：仅当记录仍处于 failed / dead 时才重置为 pending，消除与并发 Worker 写回 sent 之间的 TOCTOU 竞态。 */
  async retryMessage(id: string): Promise<MailMessageSummaryDto> {
    const res = await this.mailRepo
      .createQueryBuilder()
      .update(MailMessageEntity)
      .set({
        status: 'pending',
        attempts: 0,
        lastError: '',
        nextRetryAt: () => 'NOW()',
        lockedAt: null,
        lockedBy: '',
        updatedAt: () => 'NOW()',
      })
      .where('id = :id AND status IN (:...allowed)', { id, allowed: ['failed', 'dead'] })
      .andWhere('NOT starts_with(last_error, :uncertain)', { uncertain: UNCERTAIN_DELIVERY_PREFIX })
      .returning('*')
      .execute();
    const updated = (res.raw as RawMailRow[]) ?? [];

    if (updated.length === 0) {
      const existing = await this.mailRepo.findOne({ where: { id } });
      if (!existing) {
        throw new NotFoundException('未找到对应邮件记录');
      }
      if (existing.lastError.startsWith(UNCERTAIN_DELIVERY_PREFIX)) {
        throw new ConflictException('投递状态待核对，请先核实服务商的投递记录');
      }
      throw new BadRequestException(`当前状态为 ${existing.status}，仅失败或死信邮件允许重试`);
    }

    this.scheduleImmediateWake();
    return toSummaryDto(mapRawRowToEntity(updated[0]));
  }

  async retryBatchFailed(batchId: string): Promise<{ batchId: string; retriedCount: number }> {
    const res = await this.mailRepo
      .createQueryBuilder()
      .update(MailMessageEntity)
      .set({
        status: 'pending',
        attempts: 0,
        lastError: '',
        nextRetryAt: () => 'NOW()',
        lockedAt: null,
        lockedBy: '',
        updatedAt: () => 'NOW()',
      })
      .where('batch_id = :batchId AND status IN (:...allowed)', {
        batchId,
        allowed: ['failed', 'dead'],
      })
      .andWhere('NOT starts_with(last_error, :uncertain)', { uncertain: UNCERTAIN_DELIVERY_PREFIX })
      .returning('id')
      .execute();
    const updated = (res.raw as Array<{ id: string }>) ?? [];

    if (updated.length > 0) {
      this.scheduleImmediateWake();
    }

    return {
      batchId,
      retriedCount: updated.length,
    };
  }

  /** 原子条件取消：仅当记录仍处于 pending / failed 时允许取消，防止覆盖已进入 sending / sent 的邮件。 */
  async cancelMessage(id: string): Promise<MailMessageSummaryDto> {
    const res = await this.mailRepo
      .createQueryBuilder()
      .update(MailMessageEntity)
      .set({
        status: 'cancelled',
        lockedAt: null,
        lockedBy: '',
        updatedAt: () => 'NOW()',
      })
      .where('id = :id AND status IN (:...allowed)', { id, allowed: ['pending', 'failed'] })
      .returning('*')
      .execute();
    const updated = (res.raw as RawMailRow[]) ?? [];

    if (updated.length === 0) {
      const existing = await this.mailRepo.findOne({ where: { id } });
      if (!existing) {
        throw new NotFoundException('未找到对应邮件记录');
      }
      throw new BadRequestException(`当前状态为 ${existing.status}，无法取消`);
    }

    return toSummaryDto(mapRawRowToEntity(updated[0]));
  }

  /**
   * 后台投递主循环（单轮）：
   * 1. 回收超时失联的 sending 锁；
   * 2. 计算滑动 1 分钟发送预算，防止触发第三方并发/频率风控；
   * 3. 使用 PostgreSQL FOR UPDATE SKIP LOCKED 原子认领待发任务（多副本安全），单批数量受租约安全上限约束；
   * 4. 逐封投递并携带租约围栏（AND status='sending' AND locked_by=$workerId）写回结果；停机时归还未发送任务。
   */
  async processQueueBatch(): Promise<DispatchBatchReport> {
    if (this.draining || this.stopping) {
      return { recoveredStale: 0, claimed: 0, sent: 0, failed: 0, dead: 0 };
    }

    this.draining = true;
    const run = (async (): Promise<DispatchBatchReport> => {
      const report: DispatchBatchReport = {
        recoveredStale: 0,
        claimed: 0,
        sent: 0,
        failed: 0,
        dead: 0,
      };

      let claimed: MailMessageEntity[] = [];
      let nextIndex = 0;

      try {
        // 先补写此前外发成功但因 DB 瞬断未落库的 sent 记录，避免随后被僵死锁回收误判为状态未知
        await this.flushPendingSentWrites();
        if (this.stopping) return report;

        report.recoveredStale = await this.recoverStaleLocks();
        if (this.stopping) return report;

        const remainingBudget = await this.getRemainingMinuteBudget();
        if (remainingBudget <= 0) {
          return report;
        }

        const ticksPerMinute = Math.max(1, Math.floor(60_000 / this.cfg.mail.workerIntervalMs));
        const smoothBatchCap = Math.max(
          1,
          Math.ceil(this.cfg.mail.rateLimitPerMinute / ticksPerMinute),
        );
        const leaseSafeCap = Math.max(1, Math.floor((this.leaseSeconds * 1000) / this.dispatchBudgetMs));
        const claimLimit = Math.min(remainingBudget, smoothBatchCap, leaseSafeCap, 20);

        const claimStartedAt = Date.now();
        claimed = await this.claimDueMessages(claimLimit);
        report.claimed = claimed.length;

        for (let i = 0; i < claimed.length; i += 1) {
          if (
            this.stopping ||
            Date.now() - claimStartedAt + this.dispatchBudgetMs >= this.leaseSeconds * 1000 ||
            !(await this.renewDispatchLease(claimed[i].id))
          ) {
            break;
          }
          if (this.stopping) break;
          nextIndex = i + 1;
          const outcome = await this.dispatchClaimedMessage(claimed[i]);
          if (outcome === 'sent') report.sent += 1;
          else if (outcome === 'dead') report.dead += 1;
          else report.failed += 1;
        }

        return report;
      } finally {
        // 无论是停机中断还是中途异常，统一将尚未开始外发的剩余已认领邮件归还队列，避免等待 staleLockSeconds
        if (nextIndex < claimed.length) {
          const remainingIds = claimed.slice(nextIndex).map((item) => item.id);
          try {
            await this.releaseClaimedMessages(remainingIds);
          } catch (releaseErr) {
            this.logger.warn(
              `归还未投递邮件锁失败 count=${remainingIds.length} err=${releaseErr instanceof Error ? releaseErr.message : String(releaseErr)}`,
            );
          }
        }
        this.draining = false;
        this.activeDrainPromise = null;
      }
    })();

    this.activeDrainPromise = run;
    return run;
  }

  /** 在调用服务商之前确认当前副本仍持有有效租约，并给本次投递续租。 */
  private async renewDispatchLease(id: string): Promise<boolean> {
    const result = await this.mailRepo
      .createQueryBuilder()
      .update(MailMessageEntity)
      .set({ lockedAt: () => 'NOW()' })
      .where("id = :id AND status = 'sending' AND locked_by = :workerId", {
        id, workerId: this.workerId,
      })
      .andWhere("locked_at >= NOW() - (:leaseSeconds * INTERVAL '1 second')", {
        leaseSeconds: this.leaseSeconds,
      })
      .returning('id')
      .execute();
    return (result.raw as Array<{ id: string }>).length > 0;
  }

  private async releaseClaimedMessages(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.mailRepo
      .createQueryBuilder()
      .update(MailMessageEntity)
      .set({
        status: 'pending',
        attempts: () => 'GREATEST(0, attempts - 1)',
        lockedAt: null,
        lockedBy: '',
        updatedAt: () => 'NOW()',
      })
      .where('id IN (:...ids) AND status = :sending AND locked_by = :workerId', {
        ids,
        sending: 'sending',
        workerId: this.workerId,
      })
      .execute();
  }

  /**
   * 回收僵死投递锁：
   * 若某副本在 status='sending' 期间崩溃或写回超时，因外部邮件投递不可逆、无法排除上游已发出，
   * 一律收敛为 dead（待人工核对）而绝不自动回退为 failed 重新入队，彻底杜绝重复向正式收件人发信。
   */
  private async recoverStaleLocks(): Promise<number> {
    const res = await this.mailRepo
      .createQueryBuilder()
      .update(MailMessageEntity)
      .set({
        status: 'dead',
        lastError:
          `${UNCERTAIN_DELIVERY_PREFIX}（可能已发出但写回超时或进程中断），请通过发信服务商核对投递记录`,
        lockedAt: null,
        lockedBy: '',
        updatedAt: () => 'NOW()',
      })
      .where(
        "status = :sending AND locked_at IS NOT NULL AND locked_at < NOW() - (:staleSeconds * INTERVAL '1 second')",
        { sending: 'sending', staleSeconds: this.leaseSeconds },
      )
      .returning('id')
      .execute();
    const rows = (res.raw as Array<{ id: string }>) ?? [];
    if (rows.length > 0) {
      this.logger.warn(
        `回收 ${rows.length} 条超时未释放的邮件投递锁（已转入 dead 待人工核对，禁止自动重发）`,
      );
    }
    return rows.length;
  }

  /**
   * 持续补偿写回「外发已成功但数据库短暂不可用未写回 sent」的记录：
   * 只要数据库恢复，优先将记录收敛为 sent（即便已被超时回收至 dead 也可修正回 sent），绝不遗漏。
   */
  private async flushPendingSentWrites(): Promise<number> {
    if (this.pendingSentWrites.size === 0) return 0;
    let flushed = 0;
    for (const [id, pending] of [...this.pendingSentWrites.entries()]) {
      try {
        if (await this.writeDeliveredReceipt(pending)) {
          this.pendingSentWrites.delete(id);
          flushed += 1;
          this.logger.log(`已补偿写回邮件 sent 状态 id=${id} to=${pending.maskedTo}`);
        }
      } catch (dbErr) {
        this.logger.warn(
          `补偿写回 sent 仍失败，保留待下轮重试 id=${pending.id} err=${dbErr instanceof Error ? dbErr.message : String(dbErr)}`,
        );
      }
    }
    return flushed;
  }

  private async writeDeliveredReceipt(receipt: PendingSentWrite): Promise<boolean> {
    const result = await this.mailRepo
      .createQueryBuilder()
      .update(MailMessageEntity)
      .set({
        status: 'sent',
        provider: receipt.provider,
        providerMessageId: receipt.providerMessageId,
        lastError: '',
        lockedAt: null,
        lockedBy: '',
        sentAt: receipt.sentAt,
        updatedAt: () => 'NOW()',
      })
      .where("id = :id AND provider_message_id = '' AND status IN (:...allowed)", {
        id: receipt.id,
        allowed: ['pending', 'sending', 'failed', 'dead'],
      })
      .returning('id')
      .execute();
    if ((result.raw as Array<{ id: string }>).length > 0) return true;

    const existing = await this.mailRepo.findOne({
      where: { id: receipt.id },
      select: { status: true },
    });
    return existing?.status === 'sent' || existing?.status === 'cancelled';
  }

  private async getRemainingMinuteBudget(): Promise<number> {
    const used = await this.mailRepo
      .createQueryBuilder('m')
      .where(
        "(m.status = 'sent' AND m.sent_at >= NOW() - INTERVAL '1 minute') OR m.status = 'sending' OR (m.status IN ('failed', 'dead') AND m.updated_at >= NOW() - INTERVAL '1 minute')",
      )
      .getCount();
    return Math.max(0, this.cfg.mail.rateLimitPerMinute - used);
  }

  /** 防御性解包 TypeORM PostgresQueryRunner 对原生 UPDATE/DELETE 返回的 [rows, rowCount] 元组。 */
  private unwrapQueryRows<T>(raw: unknown): T[] {
    if (!Array.isArray(raw)) return [];
    if (
      raw.length === 2 &&
      Array.isArray(raw[0]) &&
      (typeof raw[1] === 'number' || raw[1] === null)
    ) {
      return raw[0] as T[];
    }
    return raw as T[];
  }

  private async claimDueMessages(limit: number): Promise<MailMessageEntity[]> {
    if (limit <= 0) return [];
    // 使用顶层 SELECT 的写 CTE：PostgreSQL 返回 command='SELECT'，确保 TypeORM PostgresQueryRunner 恒返回平铺 RawMailRow[] 而非 [rows, rowCount] 元组
    const claimSql = `
      WITH candidate AS (
        SELECT id
        FROM mail_messages
        WHERE status IN ('pending', 'failed')
          AND next_retry_at <= NOW()
        ORDER BY next_retry_at ASC, created_at ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED
      ),
      claimed AS (
        UPDATE mail_messages m
        SET status = 'sending',
            locked_at = NOW(),
            locked_by = $2,
            attempts = m.attempts + 1,
            updated_at = NOW()
        FROM candidate
        WHERE m.id = candidate.id
        RETURNING m.*
      )
      SELECT * FROM claimed
    `;

    // 多副本部署时使用 PostgreSQL 事务级咨询锁串行化“限速计算 + 认领”，防止多副本并发击穿每分钟发信预算
    if (typeof this.dataSource.transaction === 'function') {
      const raw = await this.dataSource.transaction(async (manager) => {
        const lockRes = await manager.query<Array<{ locked: boolean }>>(
          `SELECT pg_try_advisory_xact_lock(73910421) AS locked`,
        );
        if (!lockRes[0]?.locked) {
          return [];
        }
        const used = await manager
          .getRepository(MailMessageEntity)
          .createQueryBuilder('m')
          .where(
            "(m.status = 'sent' AND m.sent_at >= NOW() - INTERVAL '1 minute') OR m.status = 'sending' OR (m.status IN ('failed', 'dead') AND m.updated_at >= NOW() - INTERVAL '1 minute')",
          )
          .getCount();
        const safeLimit = Math.min(limit, Math.max(0, this.cfg.mail.rateLimitPerMinute - used));
        if (safeLimit <= 0) return [];
        return manager.query<RawMailRow[]>(claimSql, [safeLimit, this.workerId]);
      });
      return this.unwrapQueryRows<RawMailRow>(raw).map(mapRawRowToEntity);
    }

    const raw = await this.dataSource.query<RawMailRow[]>(claimSql, [limit, this.workerId]);
    return this.unwrapQueryRows<RawMailRow>(raw).map(mapRawRowToEntity);
  }

  private async dispatchClaimedMessage(
    message: MailMessageEntity,
  ): Promise<'sent' | 'failed' | 'dead'> {
    const maskedTo = message.toEmail.replace(/(^[^@]{2})[^@]*(@)/, '$1***$2');
    let sendResult: { provider: string; providerMessageId: string };
    try {
      sendResult = await this.provider.send({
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
    } catch (err) {
      const uncertain = err instanceof MailDeliveryUncertainError;
      const detail = err instanceof Error ? err.message : String(err);
      const errorMessage = (uncertain ? `${UNCERTAIN_DELIVERY_PREFIX}，${detail}，请通过发信服务商核对` : detail).slice(0, 1000);
      const isDead = uncertain || message.attempts >= message.maxAttempts;
      const delaySec = computeRetryDelaySeconds(
        message.attempts,
        this.cfg.mail.retryBaseDelaySeconds,
      );
      const nextRetryAt = new Date(Date.now() + delaySec * 1000);

      try {
        const failRes = await this.mailRepo
          .createQueryBuilder()
          .update(MailMessageEntity)
          .set({
            status: isDead ? 'dead' : 'failed',
            provider: this.provider.kind,
            lastError: errorMessage,
            nextRetryAt,
            lockedAt: null,
            lockedBy: '',
            updatedAt: () => 'NOW()',
          })
          .where('id = :id AND status = :sending AND locked_by = :workerId', {
            id: message.id,
            sending: 'sending',
            workerId: this.workerId,
          })
          .returning('id')
          .execute();
        const updated = (failRes.raw as Array<{ id: string }>) ?? [];

        if (updated.length === 0) {
          this.logger.warn(
            `邮件写回失败态时租约已失效 id=${message.id} to=${maskedTo} err=${errorMessage}`,
          );
        } else {
          this.logger.warn(
            `邮件投递失败 id=${message.id} to=${maskedTo} attempt=${message.attempts}/${message.maxAttempts} status=${isDead ? 'dead' : 'failed'} err=${errorMessage}`,
          );
        }
      } catch (dbErr) {
        this.logger.error(
          `邮件投递失败后写回状态异常（等待僵死锁回收机制兜底）id=${message.id} to=${maskedTo} sendErr=${errorMessage} dbErr=${dbErr instanceof Error ? dbErr.message : String(dbErr)}`,
        );
      }
      return isDead ? 'dead' : 'failed';
    }

    const receipt: PendingSentWrite = { id: message.id, ...sendResult, maskedTo, sentAt: new Date() };
    let lastError: unknown;
    for (const delayMs of [0, 150, 400]) {
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      try {
        if (await this.writeDeliveredReceipt(receipt)) return 'sent';
      } catch (err) {
        lastError = err;
      }
    }
    this.pendingSentWrites.set(message.id, receipt);
    this.logger.error(
      `邮件已投递，回执待补写 id=${message.id} to=${maskedTo} err=${lastError instanceof Error ? lastError.message : String(lastError ?? '状态未更新')}`,
    );
    return 'sent';
  }

  private async countByStatus(batchId?: string): Promise<MailStatusCounts> {
    const counts = emptyCounts();
    const qb = this.mailRepo
      .createQueryBuilder('m')
      .select('m.status', 'status')
      .addSelect('COUNT(*)::text', 'cnt')
      .groupBy('m.status');
    if (batchId) {
      qb.where('m.batch_id = :batchId', { batchId });
    }
    const rows = await qb.getRawMany<{ status: MailMessageStatus; cnt: string }>();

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
