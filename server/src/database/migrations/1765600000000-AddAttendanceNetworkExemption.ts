import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddAttendanceNetworkExemption1765600000000 implements MigrationInterface {
  name = 'AddAttendanceNetworkExemption1765600000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE punch_users
        ADD COLUMN IF NOT EXISTS attendance_network_exempt BOOLEAN NOT NULL DEFAULT FALSE;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE punch_users
        DROP COLUMN IF EXISTS attendance_network_exempt;
    `);
  }
}
