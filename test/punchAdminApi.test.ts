import { afterAll, beforeAll, expect, it } from 'bun:test';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import {
  buildAdminWeeklyDurationsCsv, enrichAttendanceExportCsv, getCurrentIsoWeek, getCurrentPunchIsoWeek,
  isoWeekToMondayKey, needsAttendanceCsvMemberEnrichment, type AdminWeeklyDurationsResponse,
} from '../src/shared/punch';

let punchApi: typeof import('../src/services/punchApi').punchApi;
let PunchApiError: typeof import('../src/services/punchApi').PunchApiError;
let request: InternalAxiosRequestConfig;
let response: unknown;
let errorStatus: number | undefined;
let postUnsupported = false;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

beforeAll(async () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { orbit: {
      auth: { getApiToken: async () => 'test-token' },
      system: { scanWifi: async () => ({ ok: false, error: '定位权限未开启', permissionDenied: true }) },
    } },
  });
  const originalAdapter = axios.defaults.adapter;
  axios.defaults.adapter = async (config) => {
    request = config;
    const status = postUnsupported && config.method === 'post' ? 405 : errorStatus;
    const result = { data: response, status: status ?? (response === undefined ? 204 : 200), statusText: '', headers: {}, config };
    if (status) throw new AxiosError('Request failed', undefined, config, undefined, result);
    return result;
  };
  try {
    ({ punchApi, PunchApiError } = await import('../src/services/punchApi'));
  } finally {
    axios.defaults.adapter = originalAdapter;
  }
});

afterAll(() => {
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

it('将 ISO 周转换为周一日期，并校验跨年及第 53 周', () => {
  expect(isoWeekToMondayKey('2020-W53')).toBe('2020-12-28');
  expect(isoWeekToMondayKey('2026-W01')).toBe('2025-12-29');
  expect(isoWeekToMondayKey('2025-W53')).toBeNull();
  expect(isoWeekToMondayKey('2025-W00')).toBeNull();
  expect(getCurrentIsoWeek(new Date('2025-12-29T12:00:00'))).toBe('2026-W01');
  expect(getCurrentPunchIsoWeek(new Date('2025-12-28T15:59:59Z'))).toBe('2025-W52');
  expect(getCurrentPunchIsoWeek(new Date('2025-12-28T16:00:00Z'))).toBe('2026-W01');
});

it('CSV 导出使用文本响应和周一日期，不限周次时省略日期', async () => {
  response = 'id,weekKey\n1,2025-12-29';
  expect(await punchApi.exportAdminRecordsCsv('2026-W01')).toBe(response as string);
  expect(request.url).toBe('/records/admin/export');
  expect(request.responseType).toBe('text');
  expect(request.params).toEqual({ week: '2025-12-29' });
  expect(request.headers.get('Authorization')).toBe('Bearer test-token');

  await punchApi.exportAdminRecordsCsv();
  expect(request.params.week).toBeUndefined();
  await expect(punchApi.exportAdminRecordsCsv('2025-W53')).rejects.toBeInstanceOf(PunchApiError);
});

it('调时保留调用方的幂等键，并在未提供时生成新键', async () => {
  const input = { userId: 'u1', operation: 'add', durationSeconds: 60 } as const;
  await punchApi.createAdminDurationAdjustment({ ...input, requestKey: 'retry-key' });
  expect(request.url).toBe('/attendance/admin/current-week-duration-adjustments');
  expect(JSON.parse(request.data)).toMatchObject({ ...input, requestKey: 'retry-key' });

  await punchApi.createAdminDurationAdjustment(input);
  expect(JSON.parse(request.data).requestKey).toMatch(/^[a-f0-9-]{36}$/i);
});

it('调时上下文按是否传入成员返回对应结构', async () => {
  response = { userId: 'u1', totalDurationSeconds: 60 };
  expect(await punchApi.fetchAdminAdjustmentContext('u1')).toMatchObject({ userId: 'u1', totalDurationSeconds: 60 });
  expect(request.params).toEqual({ userId: 'u1' });

  response = { weekKey: '2026-11-23', items: [] };
  expect(await punchApi.fetchAdminAdjustmentContext()).toEqual(response as object);
  expect(request.params.userId).toBeUndefined();
});

it('队长时长统计传递周次和届别，且可省略筛选参数', async () => {
  response = { week: '2026-W01', weekKey: '2025-12-29', items: [] };
  expect(await punchApi.fetchAdminWeeklyDurations({ week: '2026-W01', enrollYear: 2025 })).toEqual(response as object);
  expect(request.url).toBe('/stats/admin/weekly-durations');
  expect(request.params).toEqual({ week: '2026-W01', enrollYear: 2025 });
  expect(request.headers.get('Authorization')).toBe('Bearer test-token');

  await punchApi.fetchAdminWeeklyDurations();
  expect(request.params).toBeUndefined();
});

it('时长 CSV 导出考核状态，保留负数列并正确格式化和转义', () => {
  const data: AdminWeeklyDurationsResponse = {
    week: '2026-W01', weekKey: '2025-12-29', affectsAssessmentByTrade: true,
    summary: {
      memberCount: 3, recordedDurationSeconds: 104460, cardEntertainmentSeconds: -10800,
      entertainmentSeconds: -3600, manualAdjustmentSeconds: -120, totalDurationSeconds: 100740,
      qualifiedCount: 1, requiredCount: 2,
    },
    items: [{
      userId: 'u1', displayName: '\t林, "清扬"', realName: '  =公式', username: '＠用户名', studentId: '－123',
      enrollYear: 2025, sessionsCount: 2, adjustmentsCount: 1, recordedDurationSeconds: 3600,
      cardEntertainmentSeconds: -12000, tradeMinutes: 100, entertainmentSeconds: -6000,
      manualAdjustmentSeconds: -120, totalDurationSeconds: -2520, weeklyGoalSeconds: 100800,
      assessmentComplete: false, isAssessmentRequired: true,
    }, {
      userId: 'u2', displayName: '王同学', realName: null, username: 'wang', studentId: '0021',
      enrollYear: 2022, sessionsCount: 1, adjustmentsCount: 0, recordedDurationSeconds: 60,
      cardEntertainmentSeconds: 1200, tradeMinutes: 20, entertainmentSeconds: 2400,
      manualAdjustmentSeconds: 0, totalDurationSeconds: 2460, weeklyGoalSeconds: 0,
      assessmentComplete: false, isAssessmentRequired: false,
    }, {
      userId: 'u3', displayName: '陈同学', realName: null, username: 'chen', studentId: '0022',
      enrollYear: 2025, sessionsCount: 7, adjustmentsCount: 0, recordedDurationSeconds: 100800,
      cardEntertainmentSeconds: 0, tradeMinutes: 0, entertainmentSeconds: 0,
      manualAdjustmentSeconds: 0, totalDurationSeconds: 100800, weeklyGoalSeconds: 100800,
      assessmentComplete: true, isAssessmentRequired: true,
    }],
  };
  expect(buildAdminWeeklyDurationsCsv(data)).toBe([
    'displayName,realName,username,studentId,enrollYear,week,sessionsCount,recordedDurationSeconds,recordedReadable,entertainmentSeconds,entertainmentReadable,cardEntertainmentSeconds,tradeMinutes,manualAdjustmentSeconds,totalDurationSeconds,totalReadable,assessmentComplete,isAssessmentRequired,assessmentStatus',
    `"'\t林, ""清扬""",'  =公式,'＠用户名,'－123,2025,2026-W01,2,3600,1 小时 0 分,-6000,−1 小时 40 分,-12000,100,-120,-2520,−42 分钟,false,true,未达标`,
    `王同学,,wang,0021,2022,2026-W01,1,60,1 分钟,2400,'+40 分钟,1200,20,0,2460,41 分钟,false,false,免考`,
    '陈同学,,chen,0022,2025,2026-W01,7,100800,28 小时 0 分,0,0 分钟,0,0,0,100800,28 小时 0 分,true,true,达标',
  ].join('\r\n'));
});

it('成员记录编码路径参数并保留标记和分页字段', async () => {
  response = { items: [{ id: 'rec-1', isMarked: true }], total: 31, page: 2, pageSize: 30 };
  expect(await punchApi.fetchMemberRecords('signed/a+b', 2)).toEqual(response as object);
  expect(request.url).toBe('/records/member/signed%2Fa%2Bb');
  expect(request.params).toEqual({ page: 2, pageSize: 30 });
});

it('队长接口继续将 401 和 403 归一化为 PunchApiError', async () => {
  try {
    response = {};
    for (const status of [401, 403]) {
      errorStatus = status;
      const error = await punchApi.fetchAdminMembers().catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(PunchApiError);
      expect(error).toMatchObject({ status });
    }
  } finally {
    errorStatus = undefined;
  }
});

it('enrichAttendanceExportCsv 兼容旧服务端纯 userId 导出并在新版服务端已含姓名时不重复插入', () => {
  const members = [
    { id: 'u1', displayName: '林, 清扬', realName: '林清扬', username: 'linqy', studentId: '2024001', enrollYear: 2024 },
  ];
  const legacyCsv = 'id,userId,weekKey,status,durationSeconds,checkInAt,checkOutAt,isMarked\nr1,u1,2026-11-30,completed,3600,2026-11-30T01:00:00Z,2026-11-30T02:00:00Z,false';
  expect(needsAttendanceCsvMemberEnrichment(legacyCsv)).toBe(true);
  const enriched = enrichAttendanceExportCsv(legacyCsv, members);
  expect(enriched).toBe(
    'id,userId,displayName,realName,username,studentId,enrollYear,weekKey,status,durationSeconds,checkInAt,checkOutAt,isMarked\n'
    + 'r1,u1,"林, 清扬",林清扬,linqy,2024001,2024,2026-11-30,completed,3600,2026-11-30T01:00:00Z,2026-11-30T02:00:00Z,false',
  );

  const modernCsv = '\ufeff' + enriched;
  expect(needsAttendanceCsvMemberEnrichment(modernCsv)).toBe(false);
  expect(enrichAttendanceExportCsv(modernCsv, members)).toBe(enriched);
});

it('enrichAttendanceExportCsv 转义公式变体，兼容 CRLF 并留空缺失成员字段', () => {
  const members = [
    { id: 'u1', displayName: '\n换行', realName: '  =HYPERLINK("about:blank")', username: '＝公式', studentId: '＋123', enrollYear: 2024 },
    { id: 'u2', displayName: '＠开头', realName: null, username: '－开头', studentId: null, enrollYear: 2024 },
  ];
  const legacyCsv = [
    'id,userId,weekKey,status,durationSeconds,checkInAt,checkOutAt,isMarked',
    'r1,u1,2026-11-30,completed,3600,2026-11-30T01:00:00Z,2026-11-30T02:00:00Z,false',
    'r2,u2,2026-11-30,active,0,2026-11-30T02:00:00Z,,false',
    'r3,missing,2026-11-30,active,0,2026-11-30T02:00:00Z,,false',
    '',
  ].join('\r\n');

  expect(enrichAttendanceExportCsv(legacyCsv, members)).toBe([
    'id,userId,displayName,realName,username,studentId,enrollYear,weekKey,status,durationSeconds,checkInAt,checkOutAt,isMarked',
    `r1,u1,"'\n换行","'  =HYPERLINK(""about:blank"")",'＝公式,'＋123,2024,2026-11-30,completed,3600,2026-11-30T01:00:00Z,2026-11-30T02:00:00Z,false`,
    `r2,u2,'＠开头,,'－开头,,2024,2026-11-30,active,0,2026-11-30T02:00:00Z,,false`,
    'r3,missing,,,,,,2026-11-30,active,0,2026-11-30T02:00:00Z,,false',
  ].join('\n'));
});

it('白名单读取成员和只读状态，更新只提交该成员的 enabled 字段', async () => {
  response = { readOnly: true, items: [{ id: 'test/a+b', displayName: '林岚', username: 'lan', status: 'test', enabled: true }] };
  expect(await punchApi.fetchAdminNetworkAllowlist()).toEqual(response as object);
  expect(request.method).toBe('get');
  expect(request.url).toBe('/attendance/admin/network-allowlist');

  response = undefined;
  expect(await punchApi.updateAdminNetworkAllowlist('test/a+b', false)).toBeUndefined();
  expect(request.method).toBe('patch');
  expect(request.url).toBe('/attendance/admin/network-allowlist/test%2Fa%2Bb');
  expect(JSON.parse(request.data)).toEqual({ enabled: false });
});

it('白名单放行保留真实的网络检测结果，不展示无关的扫描错误，移出后恢复提示', async () => {
  const status = {
    isAllowed: true, isAllowlisted: true, ipAllowed: false, wifiAllowed: false,
    wifiFingerprintEnabled: true, matchedCount: 1, requiredMatchCount: 2, configuredAnchorCount: 4,
  };
  response = status;
  expect(await punchApi.fetchNetworkStatus()).toEqual({
    allowed: true, isAllowlisted: true, ipAllowed: false, wifiAllowed: false,
    wifiFingerprintEnabled: true, matchedCount: 1, requiredMatchCount: 2, configuredAnchorCount: 4,
  });
  response = { elapsedSeconds: 32, environment: status };
  expect(await punchApi.sendAttendanceKeepAlive()).toMatchObject({
    elapsedSeconds: 32, environment: { allowed: true, isAllowlisted: true, wifiAllowed: false, scanPermissionDenied: undefined },
  });

  response = { ...status, isAllowed: false, isAllowlisted: false, reason: '当前不在打卡范围内' };
  expect(await punchApi.fetchNetworkStatus()).toMatchObject({
    allowed: false, isAllowlisted: false, reason: '当前不在打卡范围内', scanPermissionDenied: true,
  });
});

it('GET 回退保留白名单和实际检测结果，旧服务沿用原状态和扫描提示', async () => {
  try {
    postUnsupported = true;
    response = { isAllowed: true, isAllowlisted: true, ipAllowed: false, wifiAllowed: false, matchedCount: 0 };
    expect(await punchApi.fetchNetworkStatus()).toMatchObject({
      allowed: true, isAllowlisted: true, ipAllowed: false, wifiAllowed: false, matchedCount: 0,
    });
    expect(request.method).toBe('get');

    response = { allowed: false, reason: '旧版拒绝提示' };
    expect(await punchApi.fetchNetworkStatus()).toEqual({ allowed: false, reason: '旧版拒绝提示' });
  } finally {
    postUnsupported = false;
  }

  response = { isAllowed: false, wifiFingerprintEnabled: true };
  const legacy = await punchApi.fetchNetworkStatus();
  expect(legacy).not.toHaveProperty('isAllowlisted');
  expect(legacy).toMatchObject({ allowed: false, reason: '定位权限未开启', scanPermissionDenied: true });
});
