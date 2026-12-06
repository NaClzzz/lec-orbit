import { ManagedMemberState } from '../../common/business-enums.js';
import { PunchMemberState, PunchRole } from '../../common/business-enums.js';
import { scryptSync, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Not, Repository, type EntityManager } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import type { PunchAuthUser } from './punch-auth.guard.js';
import { PunchUserEntity } from './entities/punch-core.entities.js';
import {
  isValidEnrollmentYear,
  signMemberKey,
  verifyMemberKey,
} from './punch-shared.util.js';

export function toPunchUserResponse(
  user: PunchUserEntity,
  effectiveRole?: `${PunchRole}`,
  includeTimestamps = true,
) {
  return {
    id: user.id,
    lecUserId: user.logtoUserId ?? undefined,
    username: user.username,
    displayName: user.displayName,
    teamId: user.teamId,
    role: effectiveRole ?? user.role,
    status: user.status,
    enrollYear: user.enrollYear,
    studentId: user.studentId ?? undefined,
    realName: user.realName ?? undefined,
    avatarUrl: user.avatarUrl ?? undefined,
    adminMessageBadgeEnabled: user.adminMessageBadgeEnabled,
    avatarBase64: user.avatarBase64 ?? undefined,
    avatarColor: user.avatarColor ?? undefined,
    avatarEmoji: user.avatarEmoji ?? undefined,
    equippedTitleId: user.equippedTitleId ?? undefined,
    ...(includeTimestamps
      ? {
          createdAt: user.createdAt.toISOString(),
          updatedAt: user.updatedAt.toISOString(),
        }
      : {}),
  };
}

@Injectable()
export class PunchUsersService {
  constructor(
    @InjectRepository(PunchUserEntity)
    private readonly userRepo: Repository<PunchUserEntity>,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  findById(userId: string) {
    return this.userRepo.findOne({ where: { id: userId } });
  }

  listTeamMembers(teamId: string) {
    return this.userRepo.find({
      where: { teamId, status: Not('test') },
      order: { enrollYear: 'DESC', displayName: 'ASC' },
    });
  }

  getMemberKey(userId: string): string {
    return signMemberKey(userId, this.cfg.internalServiceToken);
  }

  resolveMemberKey(memberKey: string): string | null {
    return verifyMemberKey(memberKey, this.cfg.internalServiceToken);
  }

  async requireVisibleMember(viewer: PunchAuthUser, memberKey: string): Promise<PunchUserEntity> {
    const id = this.resolveMemberKey(memberKey);
    if (!id) throw new BadRequestException('无效的 memberKey');
    const member = await this.findById(id);
    if (!member || member.teamId !== viewer.teamId ||
        (member.id !== viewer.userId && (member.status === PunchMemberState.Test || viewer.isTestAccount))) {
      throw new ForbiddenException('无权查看该成员的详细数据');
    }
    return member;
  }

  async updateSelfProfile(
    userId: string,
    input: {
      displayName?: string;
      enrollYear?: number;
      avatarBase64?: string | null;
      avatarColor?: string | null;
      avatarEmoji?: string | null;
      adminMessageBadgeEnabled?: boolean;
    },
  ) {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('用户不存在');

    if (input.displayName !== undefined) {
      const trimmed = input.displayName.trim();
      if (!trimmed || trimmed.length > 32) {
        throw new BadRequestException('昵称长度需在 1~32 字符之间');
      }
      user.displayName = trimmed;
    }
    if (input.enrollYear !== undefined) {
      if (!isValidEnrollmentYear(input.enrollYear)) {
        throw new BadRequestException('入学年级无效');
      }
      user.enrollYear = input.enrollYear;
    }
    if (input.avatarBase64 !== undefined) user.avatarBase64 = input.avatarBase64;
    if (input.avatarColor !== undefined) user.avatarColor = input.avatarColor;
    if (input.avatarEmoji !== undefined) user.avatarEmoji = input.avatarEmoji;
    if (input.adminMessageBadgeEnabled !== undefined) {
      user.adminMessageBadgeEnabled = input.adminMessageBadgeEnabled;
    }

    user.updatedAt = new Date();
    await this.userRepo.save(user);
    return toPunchUserResponse(user);
  }

  /** 使用 Node 原生 scrypt 哈希更新本地兼容密码（零 C++ native addon 依赖）。 */
  async updatePassword(userId: string, newPassword: string) {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('用户不存在');
    if (newPassword.length < 6 || newPassword.length > 128) {
      throw new BadRequestException('密码长度需在 6~128 字符之间');
    }
    const salt = randomBytes(16).toString('hex');
    const derived = scryptSync(newPassword, salt, 64).toString('hex');
    user.passwordHash = `scrypt:${salt}:${derived}`;
    user.updatedAt = new Date();
    await this.userRepo.save(user);
    return { ok: true };
  }

  async adminUpdateMember(
    teamId: string,
    targetUserId: string,
    input: {
      displayName?: string;
      realName?: string | null;
      studentId?: string | null;
      enrollYear?: number;
      role?: `${PunchRole}`;
      status?: `${ManagedMemberState}`;
    },
  ) {
    return this.userRepo.manager.transaction(async (manager) => {
      const { repo, user } = await this.lockAdminMember(manager, teamId, targetUserId);
      if (!user) throw new NotFoundException('成员不存在');
      // 受控测试账号由系统隔离托管，禁止通过成员管理后台修改任何字段
      if (user.status === PunchMemberState.Test) {
        throw new ForbiddenException('受控测试账号不可通过后台手动修改');
      }
      if (input.role === PunchRole.Member || input.status === ManagedMemberState.Disabled) {
        await this.assertOtherActiveAdmin(repo, user);
      }

      if (input.displayName !== undefined) user.displayName = input.displayName.trim();
      if (input.realName !== undefined) user.realName = input.realName;
      if (input.studentId !== undefined) user.studentId = input.studentId;
      if (input.enrollYear !== undefined) {
        if (!isValidEnrollmentYear(input.enrollYear)) throw new BadRequestException('入学年级无效');
        user.enrollYear = input.enrollYear;
      }
      if (input.role !== undefined) user.role = input.role;
      if (input.status !== undefined) user.status = input.status;

      user.updatedAt = new Date();
      try {
        await repo.save(user);
      } catch (err) {
        // 捕获 PostgreSQL 唯一索引冲突（23505），将重复学号映射为 409 业务提示而非 500
        const pgErr = err as {
          code?: string;
          constraint?: string;
          detail?: string;
          driverError?: { code?: string; constraint?: string; detail?: string };
        };
        const pgCode = pgErr?.code ?? pgErr?.driverError?.code;
        const constraint = (pgErr?.constraint ?? pgErr?.driverError?.constraint ?? '').toLowerCase();
        const detail = (pgErr?.detail ?? pgErr?.driverError?.detail ?? '').toLowerCase();
        if (
          pgCode === '23505' &&
          (input.studentId !== undefined || constraint.includes('student_id') || detail.includes('student_id'))
        ) {
          throw new ConflictException('该学号已被其他成员使用');
        }
        throw err;
      }
      return toPunchUserResponse(user);
    });
  }

  async adminDeleteMember(teamId: string, actorUserId: string, targetUserId: string) {
    if (actorUserId === targetUserId) throw new BadRequestException('不能删除自己的账号');
    return this.userRepo.manager.transaction(async (manager) => {
      const { repo, user } = await this.lockAdminMember(manager, teamId, targetUserId);
      if (!user) throw new NotFoundException('成员不存在');
      if (user.status === PunchMemberState.Test) throw new ForbiddenException('不能通过成员管理删除受控测试账号');
      await this.assertOtherActiveAdmin(repo, user);
      await repo.delete({ id: targetUserId });
      return { ok: true, id: targetUserId };
    });
  }

  private async lockAdminMember(manager: EntityManager, teamId: string, userId: string) {
    await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`punch-members:${teamId}`]);
    const repo = manager.getRepository(PunchUserEntity);
    const user = await repo.findOne({ where: { id: userId }, lock: { mode: 'pessimistic_write' } });
    if (user && user.teamId !== teamId) throw new ForbiddenException('禁止跨团队操作成员');
    return { repo, user };
  }

  private async assertOtherActiveAdmin(repo: Repository<PunchUserEntity>, member: PunchUserEntity) {
    if (member.role === PunchRole.Admin && member.status === PunchMemberState.Active && !(await repo.exists({
      where: { teamId: member.teamId, id: Not(member.id), role: PunchRole.Admin, status: PunchMemberState.Active },
    }))) {
      throw new ForbiddenException('团队必须至少保留一名启用的管理员');
    }
  }
}
