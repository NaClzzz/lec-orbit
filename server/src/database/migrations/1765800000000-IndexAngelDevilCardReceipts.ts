import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 为「天使」「魔鬼」「薛定谔的圣洁」称号的历史回执查询建立 PostgreSQL 部分索引，
 * 仅索引天使卡与万箭穿心的主动使用回执，避免扫描成员全部历史抽卡/其他卡牌回执。
 */
export class IndexAngelDevilCardReceipts1765800000000 implements MigrationInterface {
  name = 'IndexAngelDevilCardReceipts1765800000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_punch_card_receipts_angel_devil
        ON punch_card_action_receipts (team_id, actor_id, at)
        WHERE (
          result->>'action' = 'use'
          AND (
            result->'actionCard'->>'id' IN ('sr-angel', 'card-12', 'ssr-arrows', 'card-21')
            OR result->'actionCard'->>'name' IN ('天使卡', '万箭穿心')
          )
        );
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS idx_punch_card_receipts_angel_devil;
    `);
  }
}
