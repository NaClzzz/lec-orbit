import type { MigrationInterface, QueryRunner } from 'typeorm';

export class IndexMailBatchKeys1765500000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_mail_messages_batch_key_prefix
      ON mail_messages (idempotency_key COLLATE "C")
      WHERE batch_id IS NOT NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_mail_messages_batch_key_prefix');
  }
}
