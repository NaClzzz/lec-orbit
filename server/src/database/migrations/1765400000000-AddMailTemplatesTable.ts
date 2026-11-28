import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 新增 mail_templates 表，支持队长在模板管理中心独立维护招新与官方邮件模板。 */
export class AddMailTemplatesTable1765400000000 implements MigrationInterface {
  name = 'AddMailTemplatesTable1765400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS mail_templates (
        id UUID PRIMARY KEY,
        code VARCHAR(64) NOT NULL,
        name VARCHAR(80) NOT NULL,
        description VARCHAR(240) NOT NULL DEFAULT '',
        default_tag VARCHAR(64) NOT NULL DEFAULT 'lec-orbit-recruit',
        banner_theme VARCHAR(256) NOT NULL DEFAULT 'ocean',
        banner_subtitle VARCHAR(80) NOT NULL DEFAULT 'LEC STUDIO',
        banner_slogan VARCHAR(120) NOT NULL DEFAULT '',
        subject_template VARCHAR(200) NOT NULL,
        body_template TEXT NOT NULL,
        info_rows JSONB NOT NULL DEFAULT '[]'::jsonb,
        signature VARCHAR(80) NOT NULL DEFAULT '乐程软件工作室',
        disclaimer TEXT NOT NULL DEFAULT '',
        variables JSONB NOT NULL DEFAULT '[]'::jsonb,
        is_system BOOLEAN NOT NULL DEFAULT FALSE,
        updated_by VARCHAR(128) NOT NULL DEFAULT '',
        updated_by_name VARCHAR(64) NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_mail_templates_code
      ON mail_templates (code);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_mail_templates_code;`);
    await queryRunner.query(`DROP TABLE IF EXISTS mail_templates;`);
  }
}
