import { expect, it } from 'bun:test';
import type { Repository } from 'typeorm';
import type { EconomyLedgerService } from '../src/modules/economy/economy-ledger.service.js';
import type {
  PunchAttendanceSessionEntity,
  PunchPointLedgerEntity,
} from '../src/modules/punch/entities/punch-attendance.entities.js';
import type { PunchNotificationEntity } from '../src/modules/punch/entities/punch-collab.entities.js';
import { PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import { PunchRecordsController } from '../src/modules/punch/punch-records.controller.js';
import type { PunchTitlesService } from '../src/modules/punch/punch-titles.service.js';
import type { PunchUsersService } from '../src/modules/punch/punch-users.service.js';

it('导出考勤 CSV 包含成员姓名、学号与年级，并正确转义特殊字符与附带 UTF-8 BOM', async () => {
  const checkInAt = new Date('2026-11-30T01:00:00.000Z');
  const checkOutAt = new Date('2026-11-30T03:00:00.000Z');
  const sessionRow = {
    id: 'rec-1',
    userId: 'u-1',
    weekKey: '2026-11-30',
    status: 'completed',
    durationSeconds: 7200,
    checkInAt,
    checkOutAt,
    isMarked: false,
  } as PunchAttendanceSessionEntity;

  const qb = {
    innerJoin() {
      return this;
    },
    where() {
      return this;
    },
    orderBy() {
      return this;
    },
    take() {
      return this;
    },
    andWhere() {
      return this;
    },
    getMany: async () => [sessionRow],
  };

  const sessionRepo = {
    createQueryBuilder: () => qb,
  } as unknown as Repository<PunchAttendanceSessionEntity>;

  const member = Object.assign(new PunchUserEntity(), {
    id: 'u-1',
    username: 'linqopsx',
    displayName: '林, "清扬"',
    realName: '林清扬',
    studentId: '20240001',
    enrollYear: 2024,
    role: 'member' as const,
    status: 'active' as const,
    teamId: 'team-1',
  });

  const usersService = {
    listTeamMembers: async (teamId: string) => {
      expect(teamId).toBe('team-1');
      return [member];
    },
  } as unknown as PunchUsersService;

  const controller = new PunchRecordsController(
    sessionRepo,
    {} as Repository<PunchPointLedgerEntity>,
    {} as Repository<PunchNotificationEntity>,
    usersService,
    {} as EconomyLedgerService,
    {} as PunchTitlesService,
  );

  const csv = await controller.exportCsv(
    {
      userId: 'captain',
      ssoSub: 'sso-captain',
      teamId: 'team-1',
      username: 'captain',
      displayName: '队长',
      role: 'admin',
      enrollYear: 2023,
    },
    '2026-11-30',
  );

  expect(csv.startsWith('\ufeff')).toBe(true);
  const [header, row] = csv.slice(1).split('\n');
  expect(header).toBe(
    'id,userId,displayName,realName,username,studentId,enrollYear,weekKey,status,durationSeconds,checkInAt,checkOutAt,isMarked',
  );
  expect(row).toBe(
    `rec-1,u-1,"林, ""清扬""",林清扬,linqopsx,20240001,2024,2026-11-30,completed,7200,${checkInAt.toISOString()},${checkOutAt.toISOString()},false`,
  );
});
