import { NotificationSignal, CalendarSignal, NotificationKind } from '../../common/business-enums.js';
import { randomUUID } from 'node:crypto';
import { BadGatewayException, BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, DataSource, type EntityManager, In, IsNull, LessThanOrEqual, MoreThanOrEqual, Not, Repository } from 'typeorm';
import type { AuthUser } from '../auth/auth.types.js';
import { RosterService, type MemberDTO } from '../roster/roster.service.js';
import { DocBridgeService } from '../notifications/docbridge.service.js';
import { NotificationEntity } from '../notifications/entities/notification.entity.js';
import { RealtimeHub } from '../realtime/realtime.hub.js';
import { CalendarOccurrenceEntity } from './entities/calendar-occurrence.entity.js';
import { StudioCalendarEventEntity } from './entities/studio-calendar-event.entity.js';
import { MeetingDocStatus } from './calendar.enums.js';
import { addDays, chinaNow, daysBetween, meetingDetails, occursOn, originalDates } from './recurrence.js';

export interface OccurrenceChange {
  startDate?: string;
  endDate?: string;
  startTime?: string;
  endTime?: string;
  cancelled?: boolean;
}

export function effectiveTimes(event: StudioCalendarEventEntity, row: CalendarOccurrenceEntity) {
  return {
    startDate: row.overrideStartDate ?? row.originalDate,
    endDate: row.overrideEndDate ?? addDays(row.originalDate, daysBetween(event.startDate, event.endDate)),
    startTime: row.overrideStartTime ?? event.startTime,
    endTime: row.overrideEndTime ?? event.endTime,
  };
}

export function occurrenceInfo(event: StudioCalendarEventEntity, row: CalendarOccurrenceEntity) {
  const times = effectiveTimes(event, row);
  const linkedDoc = row.docPageId ? { pageId: row.docPageId, slugId: row.docSlugId!, title: row.docTitle!, pageUrl: row.docUrl! } : null;
  return {
    ...times, occurrenceId: row.id, originalDate: row.originalDate, seriesStartDate: event.startDate,
    seriesEndDate: event.endDate, seriesStartTime: event.startTime, seriesEndTime: event.endTime,
    cancelled: row.cancelled, linkedDoc, docStatus: row.docStatus, docError: row.docError,
    autoDocDueAt: meetingDetails(event, times.startDate, times.startTime).due + ':00+08:00',
  };
}

/** 只覆盖实际时间，跨天会议在只传开始日期时保留原时长。 */
function applyOccurrenceChange(event: StudioCalendarEventEntity, row: CalendarOccurrenceEntity, change: OccurrenceChange) {
  if (row.cancelled) {
    if (change.cancelled) return;
    throw new BadRequestException('该场次已取消');
  }
  if (change.cancelled) {
    row.cancelled = true;
    return;
  }
  const previous = effectiveTimes(event, row);
  const start = change.startDate ?? previous.startDate;
  const end = change.endDate ?? addDays(start, daysBetween(previous.startDate, previous.endDate));
  const startTime = change.startTime ?? previous.startTime;
  const endTime = change.endTime ?? previous.endTime;
  if (end < start || (!event.allDay && end === start && endTime <= startTime)) {
    throw new BadRequestException('结束时间须晚于开始时间');
  }
  Object.assign(row, { overrideStartDate: start, overrideEndDate: end, overrideStartTime: startTime, overrideEndTime: endTime });
}

@Injectable()
export class CalendarOccurrenceService {
  private readonly logger = new Logger(CalendarOccurrenceService.name);
  private scanning = false;
  constructor(
    @InjectRepository(CalendarOccurrenceEntity) private readonly occurrences: Repository<CalendarOccurrenceEntity>,
    @InjectRepository(StudioCalendarEventEntity) private readonly events: Repository<StudioCalendarEventEntity>,
    private readonly db: DataSource,
    private readonly roster: RosterService,
    private readonly bridge: DocBridgeService,
    private readonly hub: RealtimeHub,
  ) {}

  /** 补齐窗口内首次出现的实例；同时加载从窗口外移入的场次。并发插入由唯一键收敛。 */
  async expand(event: StudioCalendarEventEntity, from: string, to: string) {
    const dates = originalDates(event, from, to);
    const eventId = event.id;
    const earliest = addDays(from, -daysBetween(event.startDate, event.endDate));
    const where = [
      { eventId, originalDate: Between(earliest, to) },
      { eventId, overrideStartDate: LessThanOrEqual(to), overrideEndDate: MoreThanOrEqual(from) },
    ];
    const rows = await this.occurrences.find({ where });
    const known = new Set(rows.map(row => row.originalDate));
    const missing = dates.filter(date => !known.has(date));
    if (missing.length) {
      rows.push(...await this.materialize(eventId, missing));
    }
    return rows.filter(row => !row.cancelled && (row.docPageId || row.overrideStartDate || occursOn(event, row.originalDate)))
      .map(row => occurrenceInfo(event, row))
      .filter(row => row.startDate <= to && row.endDate >= from);
  }

  private async materialize(eventId: string, dates: string[]) {
    await this.occurrences.createQueryBuilder().insert().values(dates.map(originalDate => ({
      id: randomUUID(), eventId, originalDate,
    }))).orIgnore().execute();
    return this.occurrences.findBy({ eventId, originalDate: In(dates) });
  }

  findSingle(event: StudioCalendarEventEntity) {
    return this.occurrences.findOneBy({ eventId: event.id, originalDate: event.startDate });
  }

  /** 旧版单次编辑接口也沿用首次场次；修改主表配置和改期在同一个数据库事务中提交。 */
  async updateSingleEvent(template: StudioCalendarEventEntity, user: AuthUser, change: OccurrenceChange) {
    const row = await this.findSingle(template) ?? (await this.materialize(template.id, [template.startDate]))[0];
    return this.apply(row.id, user, change, new Date(), template);
  }

  /** 在行锁内重新读取场次；手动生成、改期和多副本定时任务共享同一套状态转移。 */
  synchronize(id: string, user?: AuthUser, change?: OccurrenceChange, now = new Date()) {
    return this.apply(id, user, change, now);
  }

  private async apply(id: string, user: AuthUser | undefined, change: OccurrenceChange | undefined, now: Date, template?: StudioCalendarEventEntity) {
    const result = await this.db.transaction(async manager => {
      const repo = manager.getRepository(CalendarOccurrenceEntity);
      const ref = await repo.findOneBy({ id });
      if (!ref) throw new NotFoundException('日程场次不存在');
      let event = await manager.findOne(StudioCalendarEventEntity, {
        where: { id: ref.eventId, deletedAt: IsNull() }, lock: { mode: template ? 'pessimistic_write' : 'pessimistic_read' },
      });
      if (!event || (!ref.docPageId && !ref.overrideStartDate && !occursOn(event, ref.originalDate))) throw new NotFoundException('本场次已移除');
      const row = await repo.findOneOrFail({ where: { id }, lock: { mode: 'pessimistic_write' } });
      const captain = user && user.isStudio && this.roster.hasCurrentCaptainRole(user.roles);
      if (user?.isTestAccount || (user && !captain && (!change || event.creatorId !== user.userId))) {
        throw new ForbiddenException('当前账号无权操作本场次');
      }
      if (template) event = await manager.save(StudioCalendarEventEntity, template);
      if (change) applyOccurrenceChange(event, row, change);
      const manual = Boolean(user && !change);
      if (manual && row.cancelled) throw new BadRequestException('该场次已取消');
      const times = effectiveTimes(event, row);
      const details = meetingDetails(event, times.startDate, times.startTime);
      const needRename = Boolean(row.docPageId && row.docTitle !== details.title);
      const needCreate = !row.docPageId && (manual || (event.autoDocEnabled && chinaNow(now) >= details.due));
      const notices: NotificationEntity[] = [];
      const changed = Boolean(change || (!row.cancelled && (needCreate || needRename)));
      const recipients = new Set([event.creatorId]);
      const members = changed ? await this.roster.listActive(manager, true) : [];
      const inviteAll = !event.attendeeGrades.length && !event.attendeeUserIds.length;
      const invited = members.filter(m => inviteAll || event.attendeeUserIds.includes(m.userId) ||
        (m.enrollYear !== null && event.attendeeGrades.includes(m.enrollYear)));
      for (const member of invited) recipients.add(member.userId);
      if (!row.cancelled && (needCreate || needRename)) {
        const actorId = manual ? user!.userId : (event.autoDocActorId ?? row.docActorId);
        const actor = members.find(m => m.userId === actorId && this.roster.hasCurrentCaptainRole(m.roles));
        try {
          if (!actor) throw new Error('配置会议文档的队长已失去权限，请现任队长重新保存配置');
          if (!row.docPageId) {
            notices.push(...await this.createMeetingPage(manager, event, row, actor, invited, now));
          }
          // 远端可能已成功建页但上一次响应丢失。复用返回的页并校准到最新场次日期。
          if (row.docPageId && row.docTitle !== details.title) {
            const updated = await this.bridge.updateMeetingDocTitle({
              pageId: row.docPageId, title: details.title, actorSsoSub: actor.userId,
            });
            row.docTitle = updated.title;
          }
          row.docStatus = MeetingDocStatus.READY;
          row.docError = null;
        } catch (error) {
          row.docStatus = MeetingDocStatus.FAILED;
          row.docError = error instanceof Error ? error.message : '会议文档同步失败';
        }
        row.docUpdatedAt = now;
      }
      if (notices.length) await manager.save(NotificationEntity, notices);
      if (changed) await repo.save(row);
      return { info: occurrenceInfo(event, row), notices, changed, recipients, allMembers: inviteAll };
    });
    await Promise.all(result.notices.map(n => this.hub.pushToUser(n.targetUserId!, {
      type: NotificationSignal.Created, payload: { ...n, isRead: false },
    })));
    if (result.changed) {
      const signal = { type: CalendarSignal.StudioCalendarOccurrenceChanged, payload: { occurrenceId: id } };
      if (result.allMembers) await this.hub.broadcast(signal);
      else await Promise.all(Array.from(result.recipients, uid => this.hub.pushToUser(uid, signal)));
    }
    if (user && !change && result.info.docError) throw new BadGatewayException(result.info.docError);
    return result.info;
  }

  private async createMeetingPage(
    manager: EntityManager, event: StudioCalendarEventEntity, row: CalendarOccurrenceEntity,
    actor: MemberDTO, invited: MemberDTO[], now: Date,
  ) {
    const times = effectiveTimes(event, row);
    const { title, folderPath } = meetingDetails(event, times.startDate, times.startTime);
    const page = await this.bridge.ensureMeetingDoc({
      idempotencyKey: `orbit:occurrence:${row.id}`,
      actorSsoSub: actor.userId,
      spaceKind: 'internal',
      title,
      folderPath,
      summary: {
        scheduledDate: times.startDate,
        timeRange: event.allDay ? '全天' : `${times.startTime} - ${times.endTime}`,
        location: event.location,
        description: event.description,
      },
      members: invited.map(m => ({ ssoSub: m.userId, name: m.displayName || m.username || m.userId, handle: m.username })),
      sectionPrompts: event.autoDocSectionPrompts.length ? event.autoDocSectionPrompts : ['本期进展', '待讨论的问题', '下期计划'],
    });
    Object.assign(row, {
      docActorId: actor.userId, docPageId: page.pageId, docSlugId: page.slugId, docTitle: page.title, docUrl: page.pageUrl, docCreatedAt: now,
    });
    return invited.map(member => manager.create(NotificationEntity, {
      id: randomUUID(),
      targetUserId: member.userId,
      sourceApp: 'lec-doc',
      eventType: NotificationKind.StudioCalendarDocumentReady,
      title: '会议文档已生成',
      body: title,
      createdAt: now,
      payload: { occurrenceId: row.id, pageUrl: page.pageUrl },
    }));
  }

  @Interval(60_000)
  async scanDue(now = new Date()) {
    if (this.scanning) return;
    this.scanning = true;
    try {
      // 已建页改名失败时仍需补偿，即使会议已经结束或队长后来关闭了自动创建。
      const failedTitles = await this.occurrences.find({
        select: { id: true },
        where: { docStatus: MeetingDocStatus.FAILED, docPageId: Not(IsNull()), cancelled: false, event: { deletedAt: IsNull() } },
      });
      const attempted = new Set<string>();
      for (const row of failedTitles) {
        attempted.add(row.id);
        try { await this.synchronize(row.id, undefined, undefined, now); }
        catch (error) { this.logger.warn(`场次 ${row.id} 重试更名失败：${String(error)}`); }
      }
      const today = chinaNow(now).slice(0, 10);
      const events = await this.events.findBy({ autoDocEnabled: true, deletedAt: IsNull() });
      for (const event of events) {
        try {
          const rows = await this.expand(event, today, addDays(today, 7));
          for (const row of rows) {
            if (attempted.has(row.occurrenceId)) continue;
            if (!row.linkedDoc && Date.parse(row.autoDocDueAt) > now.getTime()) continue;
            if (row.linkedDoc && row.linkedDoc.title === meetingDetails(event, row.startDate, row.startTime).title) continue;
            await this.synchronize(row.occurrenceId, undefined, undefined, now);
          }
        } catch (error) {
          this.logger.warn(`周期日程 ${event.id} 同步失败：${String(error)}`);
        }
      }
    } finally {
      this.scanning = false;
    }
  }
}
