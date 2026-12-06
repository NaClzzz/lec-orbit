import { MailDeliveryState } from '../../../common/business-enums.js';
import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

export type MailMessageStatus =
  `${MailDeliveryState}`;

/**
 * 邮件发件箱（Transactional Outbox）实体：
 * 负责持久化待发/已发/失败邮件、幂等去重（idempotency_key）、重试退避与审计留痕。
 */
@Entity({ name: 'mail_messages' })
@Index('idx_mail_messages_queue', ['status', 'nextRetryAt'])
@Index('idx_mail_messages_batch', ['batchId', 'createdAt'])
@Index('idx_mail_messages_created', ['createdAt'])
@Index('idx_mail_messages_to_email', ['toEmail', 'createdAt'])
@Index('idx_mail_messages_sent_recent', ['sentAt'], { where: "status = 'sent'" })
@Index('idx_mail_messages_batch_key_prefix', { synchronize: false })
export class MailMessageEntity {
  @PrimaryColumn({ name: 'id', type: 'uuid' })
  id: string;

  @Index('uq_mail_messages_idempotency_key', { unique: true })
  @Column({ name: 'idempotency_key', type: 'text' })
  idempotencyKey: string;

  @Column({ name: 'batch_id', type: 'uuid', nullable: true })
  batchId: string | null;

  @Column({ name: 'source', type: 'text', default: 'orbit-captain' })
  source: string;

  @Column({ name: 'template_id', type: 'text' })
  templateId: string;

  @Column({ name: 'tag_name', type: 'text', default: '' })
  tagName: string;

  @Column({ name: 'from_address', type: 'text' })
  fromAddress: string;

  @Column({ name: 'from_name', type: 'text', default: '' })
  fromName: string;

  @Column({ name: 'reply_to', type: 'text', default: '' })
  replyTo: string;

  @Column({ name: 'to_email', type: 'text' })
  toEmail: string;

  @Column({ name: 'to_name', type: 'text', default: '' })
  toName: string;

  @Column({ name: 'subject', type: 'text' })
  subject: string;

  @Column({ name: 'html_body', type: 'text' })
  htmlBody: string;

  @Column({ name: 'text_body', type: 'text', default: '' })
  textBody: string;

  @Column({ name: 'template_vars', type: 'jsonb', default: () => "'{}'::jsonb" })
  templateVars: Record<string, unknown>;

  @Column({ name: 'status', type: 'text', default: 'pending' })
  status: MailMessageStatus;

  @Column({ name: 'provider', type: 'text', default: '' })
  provider: string;

  @Column({ name: 'provider_message_id', type: 'text', default: '' })
  providerMessageId: string;

  @Column({ name: 'attempts', type: 'integer', default: 0 })
  attempts: number;

  @Column({ name: 'max_attempts', type: 'integer', default: 5 })
  maxAttempts: number;

  @Column({ name: 'last_error', type: 'text', default: '' })
  lastError: string;

  @Column({ name: 'next_retry_at', type: 'timestamptz', default: () => 'NOW()' })
  nextRetryAt: Date;

  @Column({ name: 'locked_at', type: 'timestamptz', nullable: true })
  lockedAt: Date | null;

  @Column({ name: 'locked_by', type: 'text', default: '' })
  lockedBy: string;

  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
  sentAt: Date | null;

  @Column({ name: 'created_by', type: 'text', default: '' })
  createdBy: string;

  @Column({ name: 'created_by_name', type: 'text', default: '' })
  createdByName: string;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'NOW()' })
  createdAt: Date;

  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'NOW()' })
  updatedAt: Date;
}
