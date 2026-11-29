import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 新增 mail_messages 邮件发件箱（Transactional Outbox）表：
 * 支撑招新 Offer / 面试通知 / 工作室正式通知的幂等入队、限速异步投递、指数退避重试与投递审计。
 */
export class AddMailOutboxTable1765200000000 implements MigrationInterface {
  name = 'AddMailOutboxTable1765200000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS mail_messages (
        id UUID PRIMARY KEY,
        idempotency_key TEXT NOT NULL,
        batch_id UUID NULL,
        source TEXT NOT NULL DEFAULT 'orbit-captain',
        template_id TEXT NOT NULL,
        tag_name TEXT NOT NULL DEFAULT '',
        from_address TEXT NOT NULL,
        from_name TEXT NOT NULL DEFAULT '',
        reply_to TEXT NOT NULL DEFAULT '',
        to_email TEXT NOT NULL,
        to_name TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL,
        html_body TEXT NOT NULL,
        text_body TEXT NOT NULL DEFAULT '',
        template_vars JSONB NOT NULL DEFAULT '{}'::jsonb,
        status TEXT NOT NULL DEFAULT 'pending',
        provider TEXT NOT NULL DEFAULT '',
        provider_message_id TEXT NOT NULL DEFAULT '',
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 5,
        last_error TEXT NOT NULL DEFAULT '',
        next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        locked_at TIMESTAMPTZ NULL,
        locked_by TEXT NOT NULL DEFAULT '',
        sent_at TIMESTAMPTZ NULL,
        created_by TEXT NOT NULL DEFAULT '',
        created_by_name TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_mail_messages_idempotency_key
        ON mail_messages (idempotency_key);
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_mail_messages_queue
        ON mail_messages (status, next_retry_at);
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_mail_messages_batch
        ON mail_messages (batch_id, created_at DESC);
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_mail_messages_created
        ON mail_messages (created_at DESC);
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_mail_messages_to_email
        ON mail_messages (to_email, created_at DESC);
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_mail_messages_sent_recent
        ON mail_messages (sent_at DESC)
        WHERE status = 'sent';
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_mail_messages_sent_recent;`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_mail_messages_to_email;`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_mail_messages_created;`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_mail_messages_batch;`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_mail_messages_queue;`);
    await queryRunner.query(`DROP INDEX IF EXISTS uq_mail_messages_idempotency_key;`);
    await queryRunner.query(`DROP TABLE IF EXISTS mail_messages;`);
  }
}
