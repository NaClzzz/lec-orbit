import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { StudioCalendarEventEntity } from './studio-calendar-event.entity.js';
import { MeetingDocStatus } from '../calendar.enums.js';

/** 原定日期标识场次归属，改期只更新覆盖字段，永久保留实例 ID 和文档绑定。 */
@Entity({ name: 'studio_calendar_occurrences' })
@Index('uq_calendar_occurrence_date', ['eventId', 'originalDate'], { unique: true })
export class CalendarOccurrenceEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId: string;

  @ManyToOne(() => StudioCalendarEventEntity, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'event_id' })
  event: StudioCalendarEventEntity;

  @Column({ name: 'original_date', type: 'text' })
  originalDate: string;

  @Column({ name: 'override_start_date', type: 'text', nullable: true })
  overrideStartDate: string | null;

  @Column({ name: 'override_end_date', type: 'text', nullable: true })
  overrideEndDate: string | null;

  @Column({ name: 'override_start_time', type: 'text', nullable: true })
  overrideStartTime: string | null;

  @Column({ name: 'override_end_time', type: 'text', nullable: true })
  overrideEndTime: string | null;

  @Column({ name: 'cancelled', type: 'boolean', default: false })
  cancelled: boolean;

  @Column({ name: 'doc_status', type: 'text', default: MeetingDocStatus.PENDING })
  docStatus: MeetingDocStatus;

  @Column({ name: 'doc_page_id', type: 'text', nullable: true })
  docPageId: string | null;

  /** 手动建页时保留授权队长的身份，便于关闭自动创建后继续同步标题。 */
  @Column({ name: 'doc_actor_id', type: 'text', nullable: true })
  docActorId: string | null;

  @Column({ name: 'doc_slug_id', type: 'text', nullable: true })
  docSlugId: string | null;

  @Column({ name: 'doc_title', type: 'text', nullable: true })
  docTitle: string | null;

  @Column({ name: 'doc_url', type: 'text', nullable: true })
  docUrl: string | null;

  @Column({ name: 'doc_error', type: 'text', nullable: true })
  docError: string | null;

  @Column({ name: 'doc_created_at', type: 'timestamptz', nullable: true })
  docCreatedAt: Date | null;

  @Column({ name: 'doc_updated_at', type: 'timestamptz', nullable: true })
  docUpdatedAt: Date | null;

  /** 两阶段短事务租约截止时间，防止外部 HTTP 期间并发重复建页或改名。 */
  @Column({ name: 'doc_syncing_until', type: 'timestamptz', nullable: true })
  docSyncingUntil: Date | null;

  /** 连续同步失败次数，用于定时扫描指数退避与上限控制。 */
  @Column({ name: 'doc_retry_count', type: 'int', default: 0 })
  docRetryCount: number;

  /** 下一次允许自动重试的时间；为空表示停止自动重试或当前无需重试。 */
  @Column({ name: 'doc_next_retry_at', type: 'timestamptz', nullable: true })
  docNextRetryAt: Date | null;
}
