import type { MailMessageStatus } from './entities/mail-message.entity.js';
import type {
  MailBannerTheme,
  MailTemplateInfoRowDef,
  MailTemplateVariableDef,
} from './entities/mail-template.entity.js';

export type MailProviderKind = 'dry-run' | 'smtp' | 'aliyun-dm';

export type BuiltinMailTemplateId =
  | 'recruit-offer'
  | 'recruit-interview'
  | 'recruit-result'
  | 'studio-notice';

/** 允许系统内置模板编码与队长自定义的合法模板编码（slug）。 */
export type MailTemplateId = BuiltinMailTemplateId | (string & {});

export interface MailActor {
  userId: string;
  displayName: string;
  source: string;
}

export interface MailDispatchPayload {
  messageId: string;
  fromAddress: string;
  fromName: string;
  replyTo?: string;
  toEmail: string;
  toName?: string;
  subject: string;
  htmlBody: string;
  textBody: string;
  tagName?: string;
}

export interface MailDispatchResult {
  provider: MailProviderKind;
  providerMessageId: string;
}

export interface RenderedMailTemplate {
  templateId: string;
  subject: string;
  htmlBody: string;
  textBody: string;
  normalizedVars: Record<string, unknown>;
}

/**
 * 统一的声明式邮件模板定义（前后端完全同构）：
 * - 模板管理页负责维护这些结构化字段；
 * - 发信工作台仅按 `variables` 渲染极简输入表单，并将数据交给同一套渲染器生成成稿。
 */
export interface MailTemplateDescriptor {
  /** 兼容旧字段：与 code 同值。 */
  id: string;
  code: string;
  name: string;
  description: string;
  defaultTag: string;
  bannerTheme: MailBannerTheme;
  bannerSubtitle: string;
  bannerSlogan: string;
  subjectTemplate: string;
  bodyTemplate: string;
  infoRows: MailTemplateInfoRowDef[];
  signature: string;
  disclaimer: string;
  variables: MailTemplateVariableDef[];
  /** 是否为系统内置模板。 */
  isSystem: boolean;
  /** 系统模板是否被队长自定义修改过（为 true 时支持一键恢复默认）。 */
  isCustomized: boolean;
  /** 兼容旧字段：从 variables 推导出的必填键列表。 */
  requiredFields: string[];
  /** 兼容旧字段：从 variables 推导出的选填键列表。 */
  optionalFields: string[];
  /** 兼容旧字段：从 variables 推导出的示例数据。 */
  sampleVars: Record<string, unknown>;
  updatedByName?: string;
  updatedAt?: string;
}

export interface SaveMailTemplateInput {
  code?: string;
  name: string;
  description?: string;
  defaultTag?: string;
  bannerTheme: MailBannerTheme;
  bannerSubtitle: string;
  bannerSlogan: string;
  subjectTemplate: string;
  bodyTemplate: string;
  infoRows: MailTemplateInfoRowDef[];
  signature: string;
  disclaimer?: string;
  variables: MailTemplateVariableDef[];
}

export interface MailMessageSummaryDto {
  id: string;
  idempotencyKey: string;
  batchId: string | null;
  source: string;
  templateId: string;
  tagName: string;
  fromAddress: string;
  fromName: string;
  replyTo: string;
  toEmail: string;
  toName: string;
  subject: string;
  status: MailMessageStatus;
  provider: string;
  providerMessageId: string;
  attempts: number;
  maxAttempts: number;
  lastError: string;
  retryable: boolean;
  nextRetryAt: string;
  sentAt: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface MailMessageDetailDto extends MailMessageSummaryDto {
  htmlBody: string;
  textBody: string;
  templateVars: Record<string, unknown>;
}

export interface MailStatusCounts {
  pending: number;
  sending: number;
  sent: number;
  failed: number;
  dead: number;
  cancelled: number;
  total: number;
}
