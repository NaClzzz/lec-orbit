import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 为 orbit_members 新增 is_test_account 标记列：
 * 配合 Logto customData.isTestAccount=true 或 ORBIT_TEST_ACCOUNT_SUBS，
 * 让线上冒烟测试号可以正常使用管理功能，但不计入花名册、公告未读人数与考勤统计。
 */
export class AddOrbitMemberTestAccountFlag1765300000000 implements MigrationInterface {
  name = 'AddOrbitMemberTestAccountFlag1765300000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE orbit_members
        ADD COLUMN IF NOT EXISTS is_test_account BOOLEAN NOT NULL DEFAULT FALSE;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE orbit_members
        DROP COLUMN IF EXISTS is_test_account;
    `);
  }
}
