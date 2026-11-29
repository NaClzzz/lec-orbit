/**
 * 工作室成员花名册服务（等价迁移原 Go internal/roster/roster.go）：
 * - 登录活跃自动 Upsert；
 * - 若配置了 LecSSO M2M 凭证，启动时及每 10 分钟定时同步全量 lec-studio 组织成员。
 */
import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { isCaptainRole, isTestAccountIdentity } from '../auth/auth.service.js';
import type { AuthUser } from '../auth/auth.types.js';
import {
  OrbitMemberEntity,
  type OrbitMemberSocialSnapshot,
} from './entities/orbit-member.entity.js';

export interface MemberDTO {
  userId: string;
  username: string;
  displayName: string;
  avatar: string;
  isCaptain: boolean;
  enrollYear: number | null;
  roles: string[];
  social: {
    github: OrbitMemberSocialSnapshot['github'];
    feishu: OrbitMemberSocialSnapshot['feishu'];
  };
}

interface LogtoOrgUser {
  id?: string;
  username?: string;
  name?: string;
  avatar?: string;
  isSuspended?: boolean;
  customData?: Record<string, unknown>;
  identities?: Record<string, { userId?: string; details?: Record<string, unknown> }>;
  organizationRoles?: Array<{ name?: string }>;
}

/** 从 Logto customData 提取脱敏入学年份（仅保留 4 位整数年份，不落库也不下发学号原值）。 */
function extractEnrollYear(customData?: Record<string, unknown>): number | null {
  if (!customData || typeof customData !== 'object') return null;
  const direct = customData.enrollYear ?? customData.enroll_year;
  if (typeof direct === 'number' && direct >= 2015 && direct <= 2099) {
    return Math.floor(direct);
  }
  const rawStudentNo = String(
    customData.studentNumber ?? customData.student_number ?? customData.studentId ?? '',
  ).trim();
  const match = rawStudentNo.match(/^(20\d{2})/);
  if (!match) return null;
  const year = Number(match[1]);
  return year >= 2015 && year <= 2099 ? year : null;
}

/** 从 Logto identities 提炼脱敏公开社交名片（GitHub 与飞书，不包含邮箱/手机号）。 */
function extractPublicSocial(
  identities?: Record<string, { userId?: string; details?: Record<string, unknown> }>,
): OrbitMemberSocialSnapshot {
  if (!identities || typeof identities !== 'object') {
    return { github: null, feishu: null };
  }
  const ghDetails = identities.github?.details;
  const ghRaw =
    ghDetails?.rawData && typeof ghDetails.rawData === 'object'
      ? (ghDetails.rawData as Record<string, unknown>)
      : null;
  const ghUserInfo =
    ghRaw?.userInfo && typeof ghRaw.userInfo === 'object'
      ? (ghRaw.userInfo as Record<string, unknown>)
      : ghRaw;
  const ghLogin =
    typeof ghUserInfo?.login === 'string' && ghUserInfo.login.trim()
      ? ghUserInfo.login.trim()
      : null;
  const ghName =
    (typeof ghDetails?.name === 'string' && ghDetails.name.trim()) ||
    (typeof ghUserInfo?.name === 'string' && ghUserInfo.name.trim()) ||
    null;
  const ghAvatar =
    (typeof ghDetails?.avatar === 'string' && ghDetails.avatar.trim()) ||
    (typeof ghUserInfo?.avatar_url === 'string' && ghUserInfo.avatar_url.trim()) ||
    null;
  const ghProfileUrl =
    (typeof ghUserInfo?.html_url === 'string' && ghUserInfo.html_url.trim()) ||
    (ghLogin ? `https://github.com/${encodeURIComponent(ghLogin)}` : null);

  const github = identities.github
    ? { username: ghLogin, name: ghName, avatar: ghAvatar, profileUrl: ghProfileUrl }
    : null;

  const fsDetails = identities.feishu?.details;
  const fsRaw =
    fsDetails?.rawData && typeof fsDetails.rawData === 'object'
      ? (fsDetails.rawData as Record<string, unknown>)
      : null;
  const feishu = identities.feishu
    ? {
        name:
          (typeof fsDetails?.name === 'string' && fsDetails.name.trim()) ||
          (typeof fsRaw?.name === 'string' && fsRaw.name.trim()) ||
          null,
        enName:
          typeof fsRaw?.en_name === 'string' && fsRaw.en_name.trim()
            ? fsRaw.en_name.trim()
            : null,
        avatar:
          (typeof fsDetails?.avatar === 'string' && fsDetails.avatar.trim()) ||
          (typeof fsRaw?.avatar_url === 'string' && fsRaw.avatar_url.trim()) ||
          (typeof fsRaw?.picture === 'string' && fsRaw.picture.trim()) ||
          null,
        linked: true,
      }
    : null;

  return { github, feishu };
}

@Injectable()
export class RosterService implements OnModuleInit {
  private readonly logger = new Logger(RosterService.name);
  private m2mToken = '';
  private m2mExpiresAt = 0;

  constructor(
    @InjectRepository(OrbitMemberEntity)
    private readonly memberRepo: Repository<OrbitMemberEntity>,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  onModuleInit(): void {
    // 无论是否配置 M2M 凭据，启动时均对已配置的测试账号标识执行一次本地花名册与考勤表对账
    void this.reconcileConfiguredTestAccounts().catch((err: unknown) => {
      this.logger.warn(
        `启动对账测试账号隔离状态失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
    if (!this.cfg.ssoM2mClientId || !this.cfg.ssoM2mClientSecret) {
      this.logger.log('LEC_SSO_M2M_CLIENT_ID 未配置，成员列表将按登录活跃自动同步');
      return;
    }
    void this.syncFromLecSso().catch((err: unknown) => {
      this.logger.warn(
        `首次同步 LecSSO 成员失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  /** 启动时将 ORBIT_TEST_ACCOUNT_SUBS 命中的既有账号统一归入隔离态，避免无 M2M 时的窗口期污染。 */
  async reconcileConfiguredTestAccounts(): Promise<void> {
    const ids = this.cfg.testAccountIdentifiers
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (ids.length === 0) return;

    await this.memberRepo.query(
      `UPDATE orbit_members
       SET is_test_account = TRUE, is_active = FALSE, updated_at = NOW()
       WHERE (lower(user_id) = ANY($1) OR lower(username) = ANY($1))
         AND (is_test_account = FALSE OR is_active = TRUE)`,
      [ids],
    );

    const downgraded = (await this.memberRepo.query(
      `UPDATE punch_users
       SET status = 'test', updated_at = NOW()
       WHERE status <> 'test'
         AND (
           lower(COALESCE(logto_user_id, '')) = ANY($1)
           OR lower(username) = ANY($1)
           OR logto_user_id IN (SELECT user_id FROM orbit_members WHERE is_test_account = TRUE)
         )
       RETURNING id`,
      [ids],
    )) as Array<{ id: string }>;

    if (Array.isArray(downgraded) && downgraded.length > 0) {
      await this.memberRepo.query(
        `UPDATE punch_attendance_sessions
         SET status = 'invalidated', ended_at = NOW(), updated_at = NOW()
         WHERE user_id = ANY($1) AND ended_at IS NULL`,
        [downgraded.map((r) => r.id)],
      );
    }
  }

  @Cron('*/10 * * * *')
  async handlePeriodicSync(): Promise<void> {
    if (!this.cfg.ssoM2mClientId || !this.cfg.ssoM2mClientSecret) return;
    try {
      await this.syncFromLecSso();
    } catch (err) {
      this.logger.warn(
        `定时同步 LecSSO 成员失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * 成员登录活跃时同步花名册缓存：
   * 若账号已被标记为测试号（来自 JWT/环境变量或历史 M2M 同步的 is_test_account），
   * 则始终保持 is_active=FALSE，防止测试队长调用接口时被误激活进正式花名册与公告未读分母。
   */
  async upsertFromAuth(user: AuthUser): Promise<void> {
    if (!user.userId) return;
    const display = user.displayName || user.username || '';
    const isTest = Boolean(
      user.isTestAccount ||
        isTestAccountIdentity({
          userId: user.userId,
          username: user.username,
          configuredIds: this.cfg.testAccountIdentifiers,
        }),
    );
    const now = new Date();
    await this.memberRepo.query(
      `INSERT INTO orbit_members (user_id, username, display_name, avatar, is_captain, is_active, is_test_account, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (user_id) DO UPDATE SET
         username = CASE WHEN EXCLUDED.username <> '' THEN EXCLUDED.username ELSE orbit_members.username END,
         display_name = CASE WHEN EXCLUDED.display_name <> '' THEN EXCLUDED.display_name ELSE orbit_members.display_name END,
         avatar = CASE WHEN EXCLUDED.avatar <> '' THEN EXCLUDED.avatar ELSE orbit_members.avatar END,
         is_captain = EXCLUDED.is_captain,
         is_test_account = orbit_members.is_test_account OR EXCLUDED.is_test_account,
         is_active = CASE WHEN (orbit_members.is_test_account OR EXCLUDED.is_test_account) THEN FALSE ELSE TRUE END,
         updated_at = EXCLUDED.updated_at`,
      [user.userId, user.username, display, user.avatar, user.isCaptain, !isTest, isTest, now],
    );

    // 若命中测试账号，同步将 punch_users 标记为 'test'，并作废其降级前残留的活跃打卡会话
    if (isTest) {
      const downgraded = (await this.memberRepo.query(
        `UPDATE punch_users
         SET status = 'test', updated_at = $2
         WHERE logto_user_id = $1 AND status = 'active'
         RETURNING id`,
        [user.userId, now],
      )) as Array<{ id: string }>;
      if (Array.isArray(downgraded) && downgraded.length > 0) {
        await this.memberRepo.query(
          `UPDATE punch_attendance_sessions
           SET status = 'invalidated', ended_at = $2, updated_at = $2
           WHERE user_id = ANY($1) AND ended_at IS NULL`,
          [downgraded.map((r) => r.id), now],
        );
      }
    }
  }

  async listActive(): Promise<MemberDTO[]> {
    const rows = (await this.memberRepo.query(`
      SELECT
        m.user_id,
        m.username,
        m.display_name,
        m.avatar,
        m.is_captain,
        COALESCE(m.enroll_year, p.enroll_year) AS enroll_year,
        m.roles_json,
        m.social_json
      FROM orbit_members m
      LEFT JOIN LATERAL (
        SELECT pu.enroll_year
        FROM punch_users pu
        WHERE pu.logto_user_id = m.user_id
           OR (m.username <> '' AND lower(pu.username) = lower(m.username))
           OR (m.display_name <> '' AND pu.real_name = m.display_name)
        ORDER BY (pu.logto_user_id = m.user_id) DESC
        LIMIT 1
      ) p ON TRUE
      WHERE m.is_active = TRUE
      ORDER BY m.is_captain DESC, COALESCE(m.enroll_year, p.enroll_year) DESC NULLS LAST, m.display_name ASC, m.username ASC
    `)) as Array<{
      user_id: string;
      username: string;
      display_name: string;
      avatar: string;
      is_captain: boolean;
      enroll_year: number | null;
      roles_json: string[] | null;
      social_json: OrbitMemberSocialSnapshot | null;
    }>;

    return rows.map((r) => {
      const roles =
        Array.isArray(r.roles_json) && r.roles_json.length > 0
          ? r.roles_json
          : r.is_captain
            ? ['captain']
            : ['member'];
      const social = r.social_json ?? {};
      return {
        userId: r.user_id,
        username: r.username ?? '',
        displayName: r.display_name ?? '',
        avatar: r.avatar ?? '',
        isCaptain: Boolean(r.is_captain),
        enrollYear: typeof r.enroll_year === 'number' ? r.enroll_year : null,
        roles,
        social: {
          github: social.github ?? null,
          feishu: social.feishu ?? null,
        },
      };
    });
  }

  async countActive(): Promise<number> {
    const cnt = await this.memberRepo.count({ where: { isActive: true } });
    return Math.max(1, cnt);
  }

  async listActiveCaptains(): Promise<OrbitMemberEntity[]> {
    return this.memberRepo.find({ where: { isActive: true, isCaptain: true } });
  }

  private async fetchM2mToken(): Promise<string> {
    const now = Date.now();
    if (this.m2mToken && now < this.m2mExpiresAt) {
      return this.m2mToken;
    }
    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      resource: this.cfg.ssoM2mResource,
      scope: 'all',
    });
    const basic = Buffer.from(
      `${this.cfg.ssoM2mClientId}:${this.cfg.ssoM2mClientSecret}`,
      'utf8',
    ).toString('base64');

    const resp = await fetch(`${this.cfg.ssoEndpoint}/oidc/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(12_000),
    });
    if (!resp.ok) {
      const body = (await resp.text().catch(() => '')).slice(0, 512);
      throw new Error(`换取 LecSSO M2M Token 失败（HTTP ${resp.status}）: ${body}`);
    }
    const res = (await resp.json()) as { access_token?: string; expires_in?: number };
    this.m2mToken = res.access_token ?? '';
    const ttlSec = Math.max(60, (res.expires_in ?? 300) - 60);
    this.m2mExpiresAt = now + ttlSec * 1000;
    return this.m2mToken;
  }

  async syncFromLecSso(): Promise<number> {
    const token = await this.fetchM2mToken();
    const pageSize = 100;
    const users: LogtoOrgUser[] = [];

    for (let page = 1; page <= 20; page += 1) {
      const url =
        `${this.cfg.ssoEndpoint}/api/organizations/${encodeURIComponent(this.cfg.ssoOrgId)}/users` +
        `?page=${page}&page_size=${pageSize}`;
      const resp = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(12_000),
      });
      if (!resp.ok) {
        const body = (await resp.text().catch(() => '')).slice(0, 512);
        throw new Error(`拉取 LecSSO 组织成员失败（HTTP ${resp.status}）: ${body}`);
      }
      const batch = (await resp.json()) as LogtoOrgUser[];
      if (!Array.isArray(batch)) break;
      users.push(...batch);
      if (batch.length < pageSize) break;
    }

    const activeIds: string[] = [];
    const now = new Date();
    for (const u of users) {
      if (!u.id || u.isSuspended) continue;
      const roleNames = (u.organizationRoles ?? [])
        .map((r) => r.name ?? '')
        .filter((n) => n.length > 0);
      const display = u.name || u.username || '';
      const enrollYear = extractEnrollYear(u.customData);
      const social = extractPublicSocial(u.identities);
      const isTestAccount = isTestAccountIdentity({
        userId: u.id,
        username: u.username,
        customData: u.customData,
        configuredIds: this.cfg.testAccountIdentifiers,
      });
      await this.memberRepo.query(
        `INSERT INTO orbit_members (user_id, username, display_name, avatar, is_captain, enroll_year, roles_json, social_json, is_active, is_test_account, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11)
         ON CONFLICT (user_id) DO UPDATE SET
           username = EXCLUDED.username,
           display_name = EXCLUDED.display_name,
           avatar = EXCLUDED.avatar,
           is_captain = EXCLUDED.is_captain,
           enroll_year = COALESCE(EXCLUDED.enroll_year, orbit_members.enroll_year),
           roles_json = EXCLUDED.roles_json,
           social_json = EXCLUDED.social_json,
           is_active = EXCLUDED.is_active,
           is_test_account = EXCLUDED.is_test_account,
           updated_at = EXCLUDED.updated_at`,
        [
          u.id,
          u.username ?? '',
          display,
          u.avatar ?? '',
          isCaptainRole(roleNames, this.cfg.ssoOrgId),
          enrollYear,
          JSON.stringify(roleNames),
          JSON.stringify(social),
          !isTestAccount,
          isTestAccount,
          now,
        ],
      );
      if (isTestAccount) {
        // 将已建档的测试号在考勤表中同步标记为 test，并作废降级瞬间残留的未结束会话
        const downgraded = (await this.memberRepo.query(
          `UPDATE punch_users SET status = 'test', updated_at = $1
           WHERE logto_user_id = $2 AND status = 'active'
           RETURNING id`,
          [now, u.id],
        )) as Array<{ id: string }>;
        if (Array.isArray(downgraded) && downgraded.length > 0) {
          await this.memberRepo.query(
            `UPDATE punch_attendance_sessions
             SET status = 'invalidated', ended_at = $2, updated_at = $2
             WHERE user_id = ANY($1) AND ended_at IS NULL`,
            [downgraded.map((r) => r.id), now],
          );
        }
        continue;
      }
      if (enrollYear !== null) {
        await this.memberRepo.query(
          `UPDATE punch_users SET enroll_year = $1, updated_at = $2
           WHERE logto_user_id = $3 AND enroll_year <> $1`,
          [enrollYear, now, u.id],
        );
      }
      await this.memberRepo.query(
        `UPDATE punch_users SET status = 'active', updated_at = $1
         WHERE logto_user_id = $2 AND status = 'test'`,
        [now, u.id],
      );
      activeIds.push(u.id);
    }

    if (activeIds.length > 0) {
      await this.memberRepo.query(
        `UPDATE orbit_members SET is_active = FALSE WHERE NOT (user_id = ANY($1))`,
        [activeIds],
      );
    }
    this.logger.log(`已从 LecSSO 同步 ${activeIds.length} 名在岗成员`);
    return activeIds.length;
  }
}
