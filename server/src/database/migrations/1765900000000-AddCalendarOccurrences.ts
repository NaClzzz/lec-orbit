import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddCalendarOccurrences1765900000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE studio_calendar_events
      ADD COLUMN IF NOT EXISTS recurrence_type text NOT NULL DEFAULT 'NONE',
      ADD COLUMN IF NOT EXISTS recurrence_interval int NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS recurrence_weekday int,
      ADD COLUMN IF NOT EXISTS recurrence_until_date text,
      ADD COLUMN IF NOT EXISTS auto_doc_enabled boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS auto_doc_create_weekday int NOT NULL DEFAULT 3,
      ADD COLUMN IF NOT EXISTS auto_doc_create_time text NOT NULL DEFAULT '09:00',
      ADD COLUMN IF NOT EXISTS auto_doc_root_folder text NOT NULL DEFAULT '双周会',
      ADD COLUMN IF NOT EXISTS auto_doc_title_prefix text NOT NULL DEFAULT '乐程双周会',
      ADD COLUMN IF NOT EXISTS auto_doc_section_prompts jsonb NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS auto_doc_actor_id text`);
    await runner.query(`CREATE TABLE IF NOT EXISTS studio_calendar_occurrences (
      id uuid PRIMARY KEY,
      event_id uuid NOT NULL,
      original_date text NOT NULL,
      override_start_date text,
      override_end_date text,
      override_start_time text,
      override_end_time text,
      cancelled boolean NOT NULL DEFAULT false,
      doc_status text NOT NULL DEFAULT 'pending',
      doc_page_id text,
      doc_actor_id text,
      doc_slug_id text,
      doc_title text,
      doc_url text,
      doc_error text,
      doc_created_at timestamptz,
      doc_updated_at timestamptz,
      doc_syncing_until timestamptz,
      doc_retry_count int NOT NULL DEFAULT 0,
      doc_next_retry_at timestamptz,
      CONSTRAINT uq_calendar_occurrence_date UNIQUE (event_id, original_date),
      FOREIGN KEY (event_id) REFERENCES studio_calendar_events(id) ON DELETE CASCADE
    )`);
    await runner.query(`ALTER TABLE studio_calendar_occurrences
      ADD COLUMN IF NOT EXISTS doc_syncing_until timestamptz,
      ADD COLUMN IF NOT EXISTS doc_retry_count int NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS doc_next_retry_at timestamptz`);
    await runner.query(`CREATE INDEX IF NOT EXISTS idx_calendar_occ_failed_doc
      ON studio_calendar_occurrences (event_id)
      WHERE doc_status IN ('failed', 'pending') AND doc_page_id IS NOT NULL AND cancelled = false`);
    await runner.query(`CREATE INDEX IF NOT EXISTS idx_calendar_occ_override_dates
      ON studio_calendar_occurrences (event_id, override_start_date, override_end_date)
      WHERE override_start_date IS NOT NULL`);
    await runner.query(`CREATE INDEX IF NOT EXISTS idx_calendar_events_auto_doc
      ON studio_calendar_events (id)
      WHERE auto_doc_enabled = true AND deleted_at IS NULL`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP INDEX IF EXISTS idx_calendar_events_auto_doc');
    await runner.query('DROP INDEX IF EXISTS idx_calendar_occ_override_dates');
    await runner.query('DROP INDEX IF EXISTS idx_calendar_occ_failed_doc');
    await runner.query('DROP TABLE IF EXISTS studio_calendar_occurrences');
    await runner.query(`ALTER TABLE studio_calendar_events
      DROP COLUMN IF EXISTS recurrence_type,
      DROP COLUMN IF EXISTS recurrence_interval,
      DROP COLUMN IF EXISTS recurrence_weekday,
      DROP COLUMN IF EXISTS recurrence_until_date,
      DROP COLUMN IF EXISTS auto_doc_enabled,
      DROP COLUMN IF EXISTS auto_doc_create_weekday,
      DROP COLUMN IF EXISTS auto_doc_create_time,
      DROP COLUMN IF EXISTS auto_doc_root_folder,
      DROP COLUMN IF EXISTS auto_doc_title_prefix,
      DROP COLUMN IF EXISTS auto_doc_section_prompts,
      DROP COLUMN IF EXISTS auto_doc_actor_id`);
  }
}
