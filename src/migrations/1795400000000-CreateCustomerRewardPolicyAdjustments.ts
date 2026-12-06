import { MigrationInterface, QueryRunner } from 'typeorm';

/** Tạo nhật ký audit cho đồng bộ hồi tố chính sách tích lũy sản phẩm. */
export class CreateCustomerRewardPolicyAdjustments1795400000000
  implements MigrationInterface
{
  async up(queryRunner: QueryRunner): Promise<void> {
    const createdAudit = !(await queryRunner.hasTable(
      'customer_reward_policy_adjustments',
    ));
    await queryRunner.query(`CREATE TABLE IF NOT EXISTS "customer_reward_policy_adjustments" (
      "id" SERIAL PRIMARY KEY,
      "product_id" integer NOT NULL,
      "exclude_from_reward" boolean NOT NULL,
      "reason" text NOT NULL,
      "actor_user_id" integer,
      "preview_signature" varchar(64) NOT NULL,
      "invoice_ids" jsonb NOT NULL,
      "changes" jsonb NOT NULL,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "FK_reward_policy_adjustment_actor" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL
    )`);
    if (createdAudit) {
      await queryRunner.query(
        `COMMENT ON TABLE "customer_reward_policy_adjustments" IS 'created-by:CreateCustomerRewardPolicyAdjustments1795400000000'`,
      );
    }
    await queryRunner.query(`DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'FK_reward_policy_adjustment_actor'
      ) THEN
        ALTER TABLE "customer_reward_policy_adjustments"
          ADD CONSTRAINT "FK_reward_policy_adjustment_actor"
          FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL;
      END IF;
    END $$`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "idx_reward_policy_adjustment_created_at" ON "customer_reward_policy_adjustments" ("created_at" DESC)`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "idx_reward_policy_adjustment_product" ON "customer_reward_policy_adjustments" ("product_id", "created_at" DESC)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('customer_reward_policy_adjustments'))) return;
    const [table] = await queryRunner.query(
      `SELECT obj_description('customer_reward_policy_adjustments'::regclass, 'pg_class') AS comment`,
    );
    if (table?.comment !== 'created-by:CreateCustomerRewardPolicyAdjustments1795400000000') return;
    const [{ has_rows: hasRows }] = await queryRunner.query(
      `SELECT EXISTS (SELECT 1 FROM "customer_reward_policy_adjustments" LIMIT 1) AS has_rows`,
    );
    if (hasRows) {
      throw new Error(
        'Không thể rollback vì nhật ký đồng bộ chính sách tích lũy đã có dữ liệu.',
      );
    }
    await queryRunner.query(`DROP TABLE IF EXISTS "customer_reward_policy_adjustments"`);
  }
}
