import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { expect, mock, test } from 'bun:test';
import { DataSource } from 'typeorm';
import { loadAppConfig } from '../src/config/env.config.js';
import { ALL_ENTITIES, ALL_MIGRATIONS } from '../src/database/data-source.js';
import { AddCalendarOccurrences1765900000000 } from '../src/database/migrations/1765900000000-AddCalendarOccurrences.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { CalendarRecurrenceType } from '../src/modules/calendar/calendar.enums.js';
import { CalendarOccurrenceService } from '../src/modules/calendar/calendar-occurrence.service.js';
import { CalendarOccurrenceEntity } from '../src/modules/calendar/entities/calendar-occurrence.entity.js';
import { MemberBusySnapshotEntity } from '../src/modules/calendar/entities/member-busy-snapshot.entity.js';
import { StudioCalendarEventEntity } from '../src/modules/calendar/entities/studio-calendar-event.entity.js';
import { StudioCalendarService } from '../src/modules/calendar/studio-calendar.service.js';
import type { DocBridgeService, EnsureMeetingDocInput } from '../src/modules/notifications/docbridge.service.js';
import { NotificationEntity } from '../src/modules/notifications/entities/notification.entity.js';
import type { RealtimeHub } from '../src/modules/realtime/realtime.hub.js';
import { OrbitMemberEntity } from '../src/modules/roster/entities/orbit-member.entity.js';
import { RosterService } from '../src/modules/roster/roster.service.js';

const dsn = process.env.ORBIT_TEST_POSTGRES_DSN?.trim();

test.skipIf(!dsn)('真实 PostgreSQL 下迁移可重复，场次与单篇会议文档经并发、跨窗口和旧单次编辑仍保持绑定', async () => {
  const schema = 'calendar_' + randomUUID().replaceAll('-', '');
  const db = await new DataSource({
    type: 'postgres', url: dsn, schema, entities: ALL_ENTITIES, migrations: ALL_MIGRATIONS,
    extra: { options: '-c search_path=' + schema },
  }).initialize();
  const runner = db.createQueryRunner();
  try {
    await db.query('CREATE SCHEMA "' + schema + '"');
    await db.runMigrations();
    const migration = new AddCalendarOccurrences1765900000000();
    await migration.down(runner);
    await migration.down(runner);
    const oldId = randomUUID();
    await runner.query(`INSERT INTO studio_calendar_events (id,title,start_date,end_date,creator_id,created_at,updated_at)
      VALUES ($1,'旧日程','2026-12-05','2026-12-05','甲',now(),now())`, [oldId]);
    await migration.up(runner);
    await migration.up(runner);
    const indexes = (await runner.query(
      `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname IN ($2, $3, $4)`,
      [schema, 'idx_calendar_occ_failed_doc', 'idx_calendar_occ_override_dates', 'idx_calendar_events_auto_doc'],
    )) as Array<{ indexname: string }>;
    expect(indexes.map((item) => item.indexname).sort()).toEqual([
      'idx_calendar_events_auto_doc',
      'idx_calendar_occ_failed_doc',
      'idx_calendar_occ_override_dates',
    ]);
    const eventRepo = db.getRepository(StudioCalendarEventEntity);
    expect(await eventRepo.findOneByOrFail({ id: oldId })).toMatchObject({ autoDocEnabled: false, recurrenceType: CalendarRecurrenceType.NONE });

    const cfg = loadAppConfig({ NODE_ENV: 'test' });
    const captain: AuthUser = { userId: '队长', username: 'captain', isCaptain: true, displayName: '队长', avatar: '',
      organizations: [cfg.ssoOrgId], roles: [cfg.ssoOrgId + ':captain'], isStudio: true };
    const member: AuthUser = { ...captain, userId: '甲', username: 'a', displayName: '甲', isCaptain: false, roles: ['member'] };
    const roster = new RosterService(db.getRepository(OrbitMemberEntity), cfg);
    await roster.upsertFromAuth(captain);
    await roster.upsertFromAuth(member);
    const hub = { pushToUser: async () => {}, broadcast: async () => {} } as unknown as RealtimeHub;
    const createPage = mock(async (p: EnsureMeetingDocInput) => {
      await Bun.sleep(15);
      expect(p.members).toHaveLength(2);
      return { pageId: p.idempotencyKey, slugId: 's', spaceSlug: 't', title: p.title, pageUrl: '/team/p', grantedCount: 2, created: true };
    });
    const rename = mock(async (p: { title: string }) => ({ ...p, updated: true }));
    const bridge = { ensureMeetingDoc: createPage, updateMeetingDocTitle: rename } as unknown as DocBridgeService;
    const occurrences = db.getRepository(CalendarOccurrenceEntity);
    const instanceService = new CalendarOccurrenceService(occurrences, eventRepo, db, roster, bridge, hub);
    const service = new StudioCalendarService(eventRepo, db.getRepository(MemberBusySnapshotEntity), roster, hub, instanceService);
    const event = await service.create(captain, { title: '双周会', startDate: '2026-12-05', recurrenceType: CalendarRecurrenceType.BIWEEKLY, autoDocEnabled: true });
    const pages = await Promise.all(Array.from({ length: 5 }, () => service.list({ from: '2026-12-01', to: '2026-12-31' })));
    const rows = pages[0].filter(row => row.id === event.id);
    expect(await occurrences.count()).toBe(2);
    for (const result of pages) expect(result.filter(row => row.id === event.id).map(r => r.occurrenceId)).toEqual(rows.map(r => r.occurrenceId));
    const id = rows[0].occurrenceId!;
    await Promise.all(Array.from({ length: 8 }, () => instanceService.synchronize(id, captain)));
    expect(createPage).toHaveBeenCalledTimes(1);
    expect(await db.getRepository(NotificationEntity).count()).toBe(2);
    await instanceService.synchronize(id, captain, { startDate: '2026-11-30' });
    const moved = await service.list({ from: '2026-11-30', to: '2026-11-30' });
    expect(moved[0]).toMatchObject({ occurrenceId: id, linkedDoc: { title: '乐程双周会-2026.11.30' } });
    expect(rename).toHaveBeenCalledTimes(1);
    const query = { userIds: ['甲'], date: '2026-11-30' };
    expect((await service.queryFreeBusy(query)).members[0].blocks).toHaveLength(1);
    await instanceService.synchronize(id, captain, { cancelled: true });
    expect((await service.queryFreeBusy(query)).members[0].blocks).toHaveLength(0);

    const single = await service.create(captain, { title: '单次文档会议', startDate: '2026-12-20', autoDocEnabled: true });
    const original = (await service.list({ from: '2026-12-20', to: '2026-12-20' })).find(row => row.id === single.id)!;

    // 真实 PG 下验证慢 HTTP 外部建页期间不阻塞同一日程的并发 rsvp() 写入
    let releaseSlowHttp!: () => void;
    let slowHttpStarted!: () => void;
    const slowStartedPromise = new Promise<void>((resolve) => { slowHttpStarted = resolve; });
    createPage.mockImplementationOnce(async (p: EnsureMeetingDocInput) => {
      slowHttpStarted();
      await new Promise<void>((done) => { releaseSlowHttp = done; });
      return { pageId: p.idempotencyKey, slugId: 's', spaceSlug: 't', title: p.title, pageUrl: '/team/p', grantedCount: 2, created: true };
    });

    const slowSyncPromise = instanceService.synchronize(original.occurrenceId!, captain);
    await slowStartedPromise;
    // 在外部 HTTP 阻塞期间，rsvp 应立即完成而不被数据库行锁阻塞
    const rsvpStart = Date.now();
    const rsvpedDuringHttp = await service.rsvp(member, single.id, 'accepted');
    expect(Date.now() - rsvpStart).toBeLessThan(2000);
    expect(rsvpedDuringHttp.attendeeResponses[member.userId]).toBe('accepted');
    releaseSlowHttp();
    await slowSyncPromise;

    for (const date of ['2027-01-02', '2026-12-15']) {
      const updated = await service.update(captain, single.id, { startDate: date, endDate: date });
      expect(updated.occurrenceId).toBe(original.occurrenceId);
      expect(updated.startDate).toBe(date);
      expect(updated.attendeeResponses[member.userId]).toBe('accepted');
      expect((await service.list()).find(row => row.id === single.id)?.startDate).toBe(date);
    }
    expect(createPage).toHaveBeenCalledTimes(2);
    await instanceService.scanDue(new Date('2026-12-13T00:00:00+08:00'));
  } finally {
    await runner.release();
    try { await db.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE'); }
    finally { await db.destroy(); }
  }
});
