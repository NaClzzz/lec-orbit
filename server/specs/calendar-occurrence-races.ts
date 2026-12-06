import { expect, mock, spyOn } from 'bun:test';
import { ConflictException } from '@nestjs/common';
import { NotificationSignal } from '../src/common/business-enums.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import type { CalendarOccurrenceService } from '../src/modules/calendar/calendar-occurrence.service.js';
import { MeetingDocStatus } from '../src/modules/calendar/calendar.enums.js';
import type { CalendarOccurrenceEntity } from '../src/modules/calendar/entities/calendar-occurrence.entity.js';
import type { EnsureMeetingDocInput } from '../src/modules/notifications/docbridge.service.js';
import type { RealtimeEvent } from '../src/modules/realtime/realtime.hub.js';

const now = new Date('2026-12-02T09:00:00+08:00');
export const meetingPage = { pageId: 'p', slugId: 's', spaceSlug: 'team', pageUrl: '/team/p', created: true, grantedCount: 2 };

export function mockMeetingDelivery() {
  const bridge = {
    ensureMeetingDoc: mock(async (p: EnsureMeetingDocInput) => ({ ...meetingPage, title: p.title })),
    updateMeetingDocTitle: mock(async (p: { pageId: string; title: string; actorSsoSub: string }) =>
      ({ pageId: p.pageId, title: p.title, slugId: 's', updated: true })),
  };
  const hub = {
    pushToUser: mock(async (_userId: string, _event: RealtimeEvent) => {}),
    broadcast: mock(async (_event: RealtimeEvent) => {}),
  };
  return { bridge, hub };
}

interface RaceFixture extends ReturnType<typeof mockMeetingDelivery> {
  service: CalendarOccurrenceService;
  id: string;
  captain: AuthUser;
  deleteEvent(): Promise<void>;
  getRow(): Promise<CalendarOccurrenceEntity>;
  patchRow(patch: Partial<CalendarOccurrenceEntity>): Promise<void>;
  countNotices(): Promise<number>;
  invitedCount: number;
}

function countPushes(f: RaceFixture) {
  return f.hub.pushToUser.mock.calls.filter(([, event]) => event.type === NotificationSignal.Created).length;
}

export function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { open, wait };
}

/** 两种数据库环境执行相同的请求交错，每个用例独占日程、场次和桥接替身。 */
export const occurrenceRaces: Array<{ name: string; run: (f: RaceFixture) => Promise<void> }> = [];
for (const remove of ['取消场次', '软删除日程']) {
  occurrenceRaces.push({
    name: `建页期间${remove}只补绑页面，不写入或推送生成通知`,
    async run(f) {
      f.bridge.ensureMeetingDoc.mockImplementationOnce(async (p) => {
        if (remove === '取消场次') await f.service.synchronize(f.id, f.captain, { cancelled: true }, now);
        else await f.deleteEvent();
        f.hub.broadcast.mockClear();
        f.hub.pushToUser.mockClear();
        return { ...meetingPage, title: p.title };
      });
      await f.service.synchronize(f.id, f.captain, { startDate: '2026-12-04' }, now);
      expect(await f.getRow()).toMatchObject({
        docActorId: f.captain.userId, docPageId: 'p', docSlugId: 's', docUrl: '/team/p',
        docTitle: '乐程双周会-2026.12.4', docCreatedAt: expect.any(Date),
      });
      expect(await f.countNotices()).toBe(0);
      expect(f.hub.pushToUser).not.toHaveBeenCalled();
      expect(f.hub.broadcast).not.toHaveBeenCalled();
    },
  });
}
occurrenceRaces.push({
  name: '建页后首次改名失败仍绑定页面，退避重试只改名且只通知一次',
  async run(f) {
    f.bridge.ensureMeetingDoc.mockResolvedValueOnce({ ...meetingPage, title: '旧标题' });
    f.bridge.updateMeetingDocTitle.mockRejectedValueOnce(new Error('改名超时'));
    await expect(f.service.synchronize(f.id, f.captain, undefined, now)).rejects.toThrow('改名超时');
    const failed = await f.getRow();
    expect(failed).toMatchObject({
      docPageId: 'p', docTitle: '旧标题', docStatus: MeetingDocStatus.FAILED,
      docError: '改名超时', docRetryCount: 1, docSyncingUntil: null,
    });
    expect(failed.docNextRetryAt!.getTime()).toBeGreaterThanOrEqual(now.getTime() + 60_000);
    expect(await f.countNotices()).toBe(f.invitedCount);
    expect(countPushes(f)).toBe(f.invitedCount);
    await f.service.synchronize(f.id, undefined, undefined, failed.docNextRetryAt!);
    expect(await f.getRow()).toMatchObject({ docStatus: MeetingDocStatus.READY, docError: null, docRetryCount: 0, docNextRetryAt: null });
    expect(f.bridge.ensureMeetingDoc).toHaveBeenCalledTimes(1);
    expect(f.bridge.updateMeetingDocTitle).toHaveBeenCalledTimes(2);
    expect(await f.countNotices()).toBe(f.invitedCount);
    expect(countPushes(f)).toBe(f.invitedCount);
  },
});
for (const succeeds of [false, true]) {
  const result = succeeds ? '成功' : '失败';
  occurrenceRaces.push({
    name: `租约被接管后旧请求${result}晚归，不影响新租约或退避`,
    async run(f) {
      const started = gate();
      const finish = gate();
      const nextStarted = gate();
      const nextFinish = gate();
      f.bridge.ensureMeetingDoc.mockImplementationOnce(async (p) => {
        started.open();
        await finish.wait;
        if (!succeeds) throw new Error('旧请求超时');
        return { ...meetingPage, title: p.title };
      }).mockImplementationOnce(async (p) => {
        nextStarted.open();
        await nextFinish.wait;
        return { ...meetingPage, title: p.title };
      });
      const old = f.service.synchronize(f.id, f.captain, undefined, now);
      await started.wait;
      const takeover = new Date(now.getTime() + 46_000);
      const next = f.service.synchronize(f.id, f.captain, undefined, takeover);
      try {
        await nextStarted.wait;
        const held = await f.getRow();
        const lease = held.docSyncingUntil!.getTime();
        expect(lease).toBe(takeover.getTime() + 45_000);
        finish.open();
        await old;
        const row = await f.getRow();
        expect(row.docSyncingUntil?.getTime()).toBe(lease);
        expect(row).toMatchObject({ docStatus: MeetingDocStatus.PENDING, docError: null, docRetryCount: 0, docNextRetryAt: null });
        expect(row.docPageId ?? null).toBe(succeeds ? 'p' : null);
        await expect(f.service.synchronize(f.id, f.captain, undefined, takeover)).rejects.toBeInstanceOf(ConflictException);
      } finally {
        finish.open();
        nextFinish.open();
        await Promise.allSettled([old, next]);
      }
      expect(await f.getRow()).toMatchObject({ docPageId: 'p', docStatus: MeetingDocStatus.READY, docSyncingUntil: null });
      expect(await f.countNotices()).toBe(f.invitedCount);
      expect(countPushes(f)).toBe(f.invitedCount);
    },
  });
}
for (const status of [MeetingDocStatus.FAILED, MeetingDocStatus.PENDING]) {
  occurrenceRaces.push({
    name: `已建页场次处于 ${status} 时改回原日期，清空退避并停止重复扫描`,
    async run(f) {
      await f.service.synchronize(f.id, f.captain, undefined, now);
      await f.patchRow({ overrideStartDate: '2026-12-06', overrideEndDate: '2026-12-06',
        docStatus: status, docError: '上次改名失败', docRetryCount: 2, docNextRetryAt: new Date(now.getTime() + 300_000) });
      f.hub.broadcast.mockClear();
      await f.service.synchronize(f.id, f.captain, { startDate: '2026-12-05' }, now);
      expect(await f.getRow()).toMatchObject({
        docStatus: MeetingDocStatus.READY, docError: null, docRetryCount: 0, docNextRetryAt: null, docUpdatedAt: now,
      });
      expect(f.hub.broadcast).toHaveBeenCalledTimes(1);
      const sync = spyOn(f.service, 'synchronize');
      try {
        await f.service.scanDue(new Date(now.getTime() + 60_000));
        expect(sync.mock.calls.filter(([id]) => id === f.id)).toHaveLength(0);
      } finally { sync.mockRestore(); }
      expect(f.bridge.updateMeetingDocTitle).not.toHaveBeenCalled();
    },
  });
}
