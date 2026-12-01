import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddWeeklyReportContent1765700000000 implements MigrationInterface {
  name = 'AddWeeklyReportContent1765700000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE punch_weekly_report_references
        ADD COLUMN IF NOT EXISTS content TEXT NULL;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE punch_weekly_report_references
        DROP COLUMN IF EXISTS content;
    `);
  }
}
