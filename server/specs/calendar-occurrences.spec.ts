import 'reflect-metadata';
import { describe, expect, it, mock, spyOn } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import type { DataSource, FindOperator, Repository } from 'typeorm';
import type { AppConfig } from '../src/config/env.config.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { CalendarOccurrenceService } from '../src/modules/calendar/calendar-occurrence.service.js';
import { CalendarRecurrenceType as Frequency, MeetingDocStatus } from '../src/modules/calendar/calendar.enums.js';
import { CalendarOccurrenceEntity } from '../src/modules/calendar/entities/calendar-occurrence.entity.js';
import { StudioCalendarEventEntity } from '../src/modules/calendar/entities/studio-calendar-event.entity.js';
import { applySettings, calendarSettings, meetingDetails, originalDates } from '../src/modules/calendar/recurrence.js';
import { DocBridgeService, type EnsureMeetingDocInput } from '../src/modules/notifications/docbridge.service.js';
import { NotificationEntity } from '../src/modules/notifications/entities/notification.entity.js';
import { isCaptainRole } from '../src/modules/auth/auth.service.js';
import type { RosterService } from '../src/modules/roster/roster.service.js';
import type { RealtimeHub } from '../src/modules/realtime/realtime.hub.js';

const captain = { userId: '队长', isCaptain: true, isStudio: true, roles: ['studio:captain'] } as AuthUser;
const member = { userId: '甲', isCaptain: false, isStudio: true, roles: ['member'] } as AuthUser;
const before = new Date('2026-12-01T09:00:00+08:00');
const due = new Date('2026-12-02T09:00:00+08:00');

function setup() {
  const event: StudioCalendarEventEntity = Object.assign(new StudioCalendarEventEntity(), calendarSettings({ recurrenceType: Frequency.BIWEEKLY }), {
    id: randomUUID(), creatorId: member.userId, startDate: '2026-12-05', endDate: '2026-12-05', startTime: '19:30', endTime: '21:00',
    allDay: false, location: '会议室', description: '复盘', attendeeUserIds: ['乙'], attendeeGrades: [2026], autoDocEnabled: true,
    autoDocActorId: captain.userId, autoDocSectionPrompts: ['进展', '待讨论'],
  });
  const rows = new Map<string, CalendarOccurrenceEntity>();
  const notices: NotificationEntity[] = [];
  const repo = {
    find: async (options: { select?: { id?: boolean } }) => {
      if (options.select?.id) return [...rows.values()].filter(row => row.docStatus === MeetingDocStatus.FAILED && row.docPageId && !row.cancelled);
      return [...rows.values()];
    },
    findOneBy: async ({ id }: { id: string }) => rows.get(id),
    findOneOrFail: async ({ where, lock }: { where: { id: string }; lock: { mode: string } }) => {
      expect(lock.mode).toBe('pessimistic_write');
      return rows.get(where.id);
    },
    save: async (row: CalendarOccurrenceEntity) => rows.set(row.id, row),
    findBy: async ({ originalDate }: { originalDate: FindOperator<string[]> }) =>
      [...rows.values()].filter(r => originalDate.value.includes(r.originalDate)),
    createQueryBuilder: () => {
      let values: Partial<CalendarOccurrenceEntity>[] = [];
      const builder = {
        insert: () => builder, orIgnore: () => builder,
        values: (items: typeof values) => { values = items; return builder; },
        execute: async () => {
          for (const row of values) {
            if ([...rows.values()].some(r => r.originalDate === row.originalDate)) continue;
            rows.set(row.id!, Object.assign(new CalendarOccurrenceEntity(), { cancelled: false, docStatus: MeetingDocStatus.PENDING }, row));
          }
        },
      };
      return builder;
    },
  };
  const manager = {
    getRepository: () => repo,
    findOne: async () => event,
    create: (_type: unknown, record: NotificationEntity) => record,
    save: async (_type: unknown, records: NotificationEntity[]) => notices.push(...records),
  };
  // 测试替身串行执行事务，并断言服务确实请求了行锁；数据库锁由 PostgreSQL 实现。
  let pending = Promise.resolve<unknown>(undefined);
  const db = {
    transaction: (action: (scope: typeof manager) => Promise<unknown>) => {
      const next = pending.then(() => action(manager));
      pending = next.catch(() => undefined);
      return next;
    },
  };
  const members = [
    { userId: captain.userId, username: 'captain', isCaptain: true, roles: captain.roles, enrollYear: null },
    { userId: '甲', username: 'a', displayName: '甲同学', enrollYear: 2026 },
    { userId: '乙', username: 'b', enrollYear: 2025 },
    { userId: '丙', username: 'c', enrollYear: null },
  ];
  const roster = { listActive: mock(async () => members), hasCurrentCaptainRole: (roles: string[]) => isCaptainRole(roles ?? [], 'studio', false) };
  const page = { pageId: 'p', slugId: 's', spaceSlug: 'team', pageUrl: '/team/p', created: true, grantedCount: 2 };
  const bridge = {
    ensureMeetingDoc: mock(async (payload: EnsureMeetingDocInput) => ({ ...page, title: payload.title })),
    updateMeetingDocTitle: mock(async (input: { pageId: string; title: string; actorSsoSub: string }) =>
      ({ pageId: input.pageId, title: input.title, slugId: 's', updated: true })),
  };
  const hub = { pushToUser: mock(async () => {}), broadcast: mock(async () => {}) };
  const events = { findBy: async () => event.autoDocEnabled ? [event] : [] };
  const service = new CalendarOccurrenceService(repo as unknown as Repository<CalendarOccurrenceEntity>,
    events as unknown as Repository<StudioCalendarEventEntity>, db as unknown as DataSource,
    roster as unknown as RosterService, bridge as unknown as DocBridgeService, hub as unknown as RealtimeHub);
  const first = async () => (await service.expand(event, event.startDate, event.startDate))[0]!;
  return { service, event, first, notices, rows, bridge, roster, hub, members };
}

describe('会议场次与文档', () => {
  it('双周按首次日期锚定，截止日包含在内，每月跳过没有该日的月份', () => {
    const { event } = setup();
    event.recurrenceUntilDate = '2027-01-02';
    expect(originalDates(event, '2026-11-01', '2027-02-01')).toEqual(['2026-12-05', '2026-12-19', '2027-01-02']);
    Object.assign(event, { startDate: '2028-01-31', endDate: '2028-02-01', recurrenceType: Frequency.MONTHLY, recurrenceUntilDate: null });
    expect(originalDates(event, '2028-02-01', '2028-04-01')).toEqual(['2028-01-31', '2028-03-31']);
    Object.assign(event, { startDate: '2026-12-01', endDate: '2026-12-01', recurrenceType: Frequency.WEEKLY, recurrenceWeekday: 6 });
    expect(originalDates(event, '2026-12-01', '2026-12-12')).toEqual(['2026-12-05', '2026-12-12']);
  });

  it('延后移出原窗口，提前进入会前窗口立即创建，后续改期只更名且稳定复用页面', async () => {
    const { service, event, first, bridge, notices } = setup();
    const { occurrenceId } = await first();
    await service.synchronize(occurrenceId, member, { startDate: '2026-12-26' }, due);
    expect(await service.expand(event, '2026-12-05', '2026-12-05')).toHaveLength(0);
    expect((await service.expand(event, '2026-12-26', '2026-12-26'))[0]?.occurrenceId).toBe(occurrenceId);
    expect(bridge.ensureMeetingDoc).not.toHaveBeenCalled();
    await service.synchronize(occurrenceId, member, { startDate: '2026-12-04' }, due);
    expect(bridge.ensureMeetingDoc.mock.calls[0][0]).toMatchObject({
      idempotencyKey: 'orbit:occurrence:' + occurrenceId, actorSsoSub: captain.userId,
      folderPath: ['双周会', '2026年', '12月'], title: '乐程双周会-2026.12.4',
      members: [{ ssoSub: '甲', name: '甲同学', handle: 'a' }, { ssoSub: '乙', name: 'b', handle: 'b' }],
      sectionPrompts: ['进展', '待讨论'], summary: { scheduledDate: '2026-12-04', timeRange: '19:30 - 21:00' },
    });
    expect(notices.map(n => n.targetUserId)).toEqual(['甲', '乙']);
    expect(notices[0].payload.pageUrl).toBe('/team/p');
    const moved = await service.synchronize(occurrenceId, captain, { startDate: '2027-01-01' }, due);
    expect(moved.linkedDoc).toMatchObject({ pageId: 'p', title: '乐程双周会-2027.1.1' });
    expect(bridge.updateMeetingDocTitle).toHaveBeenCalledWith({ pageId: 'p', actorSsoSub: captain.userId, title: '乐程双周会-2027.1.1' });
    expect(bridge.ensureMeetingDoc).toHaveBeenCalledTimes(1);
    expect(notices).toHaveLength(2);
  });

  it('取消单次后重复取消、定时扫描和手动生成都不会建页，其余场次保留', async () => {
    const { service, event, first, bridge } = setup();
    const { occurrenceId } = await first();
    await service.synchronize(occurrenceId, member, { cancelled: true }, before);
    await service.synchronize(occurrenceId, member, { cancelled: true }, due);
    await service.scanDue(due);
    await expect(service.synchronize(occurrenceId, captain)).rejects.toThrow('取消');
    expect(bridge.ensureMeetingDoc).not.toHaveBeenCalled();
    expect((await service.expand(event, '2026-12-01', '2026-12-20')).map(r => r.startDate)).toEqual(['2026-12-19']);
  });

  it('扫描只在北京时间配置点以后执行，与手动并发共用一份通知和页面', async () => {
    const { service, event, first, bridge, notices, members } = setup();
    event.attendeeGrades = [];
    event.attendeeUserIds = [];
    const { occurrenceId } = await first();
    await service.scanDue(new Date(due.getTime() - 1));
    expect(bridge.ensureMeetingDoc).not.toHaveBeenCalled();
    members.push({ userId: '新成员', username: 'new', enrollYear: null });
    await Promise.all([service.scanDue(due), service.scanDue(due), service.synchronize(occurrenceId, captain)]);
    expect(bridge.ensureMeetingDoc).toHaveBeenCalledTimes(1);
    expect(notices).toHaveLength(members.length);
    expect(notices.map(n => n.targetUserId)).toContain('新成员');
    expect(meetingDetails(event, '2026-12-02', '08:00').due).toBe('2026-11-25T09:00');
  });

  it('桥接超时后重试复用幂等键，已建页更名失败保留改期和页面，可再次同步', async () => {
    const { service, event, first, bridge, rows } = setup();
    const { occurrenceId } = await first();
    bridge.ensureMeetingDoc.mockRejectedValueOnce(new Error('建页超时'));
    await expect(service.synchronize(occurrenceId, captain)).rejects.toThrow('建页超时');
    await service.synchronize(occurrenceId, captain);
    expect(bridge.ensureMeetingDoc.mock.calls.map(([p]) => p.idempotencyKey)).toEqual(Array(2).fill('orbit:occurrence:' + occurrenceId));
    bridge.updateMeetingDocTitle.mockRejectedValueOnce(new Error('更名超时'));
    const moved = await service.synchronize(occurrenceId, captain, { startDate: '2026-12-08' });
    expect(moved).toMatchObject({ startDate: '2026-12-08', docStatus: MeetingDocStatus.FAILED, linkedDoc: { pageId: 'p' } });
    event.autoDocEnabled = false;
    await service.scanDue(new Date('2027-01-01T12:00:00+08:00'));
    expect(rows.get(occurrenceId)?.docTitle).toBe('乐程双周会-2026.12.8');
    expect(bridge.ensureMeetingDoc).toHaveBeenCalledTimes(2);
  });

  it('未启用自动化时队长仍可手动建页，改期沿用建页队长同步标题', async () => {
    const { service, event, first, bridge } = setup();
    event.autoDocEnabled = false;
    event.autoDocActorId = null;
    const { occurrenceId } = await first();
    await service.synchronize(occurrenceId, captain);
    await service.synchronize(occurrenceId, member, { startDate: '2026-12-06' });
    expect(bridge.ensureMeetingDoc).toHaveBeenCalledTimes(1);
    expect(bridge.updateMeetingDocTitle).toHaveBeenCalledWith({ pageId: 'p', title: '乐程双周会-2026.12.6', actorSsoSub: captain.userId });
  });

  it('校验配置人、手动触发人、改期人及队长权限回收，允许普通成员配置重复周期', async () => {
    const { event, service, first, bridge, members, roster } = setup();
    const { occurrenceId } = await first();
    expect(() => applySettings(member, event, { autoDocRootFolder: '其它' }, false)).toThrow(ForbiddenException);
    expect(() => applySettings(member, event, { recurrenceType: Frequency.WEEKLY }, false)).not.toThrow();
    expect(() => applySettings({ ...captain, isTestAccount: true }, event, { autoDocEnabled: true }, true)).toThrow(ForbiddenException);
    await expect(service.synchronize(occurrenceId, member)).rejects.toThrow(ForbiddenException);
    await expect(service.synchronize(occurrenceId, { ...member, userId: '其他人' }, { cancelled: true })).rejects.toThrow(ForbiddenException);
    for (const role of ['studio:admin', 'other:captain', 'studio:senior-captain']) {
      const admin = { ...captain, roles: [role] };
      expect(() => applySettings(admin, event, { autoDocEnabled: true }, roster.hasCurrentCaptainRole(admin.roles))).toThrow(ForbiddenException);
      await expect(service.synchronize(occurrenceId, admin)).rejects.toThrow(ForbiddenException);
    }
    members[0].roles = ['studio:admin'];
    await expect(service.synchronize(occurrenceId, captain)).rejects.toThrow('失去权限');
    expect(bridge.ensureMeetingDoc).not.toHaveBeenCalled();
  });
});

describe('LecDoc 会议文档桥接', () => {
  it('两条请求使用内部令牌和约定字段，兼容裸响应与 data 包装，拒绝不完整响应', async () => {
    const bridge = new DocBridgeService({ lecDocInternalUrl: 'http://lec-doc', lecDocInternalToken: '仅用于测试' } as AppConfig);
    const page = { pageId: 'p', slugId: 's', spaceSlug: 'team', pageUrl: '/team/p', title: '会议', created: true, grantedCount: 1 };
    const fetch = spyOn(globalThis, 'fetch');
    fetch.mockResolvedValueOnce(Response.json(page)).mockResolvedValueOnce(Response.json({ data: { ...page, updated: true } }))
      .mockResolvedValueOnce(Response.json({ pageId: 'p' })).mockResolvedValueOnce(new Response('', { status: 503 }));
    try {
      const input = { idempotencyKey: 'orbit:occurrence:' + randomUUID(), actorSsoSub: '队长', members: [], folderPath: ['会议'], title: '会议' };
      expect(await bridge.ensureMeetingDoc(input)).toEqual(page);
      const update = { pageId: 'p', actorSsoSub: '队长', title: '新标题' };
      expect((await bridge.updateMeetingDocTitle(update)).updated).toBe(true);
      for (const [index, route, body] of [[0, 'orbit-ensure-meeting-doc', input], [1, 'orbit-update-doc-title', update]] as const) {
        const [url, request] = fetch.mock.calls[index];
        expect(url).toBe('http://lec-doc/api/lec/pages/internal/' + route);
        expect(request).toMatchObject({ method: 'POST', headers: { 'X-Orbit-Internal-Token': '仅用于测试' }, body: JSON.stringify(body) });
      }
      await expect(bridge.ensureMeetingDoc(input)).rejects.toThrow('同步失败');
      await expect(bridge.updateMeetingDocTitle(update)).rejects.toThrow('503');
    } finally { fetch.mockRestore(); }
  });
});
