import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** Nhật ký bất biến cho mỗi lần đồng bộ hồi tố chính sách tích lũy theo sản phẩm. */
@Entity('customer_reward_policy_adjustments')
@Index('idx_reward_policy_adjustment_created_at', ['created_at'])
@Index('idx_reward_policy_adjustment_product', ['product_id', 'created_at'])
export class CustomerRewardPolicyAdjustment {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'product_id', type: 'int' })
  product_id!: number;

  @Column({ name: 'exclude_from_reward', type: 'boolean' })
  exclude_from_reward!: boolean;

  @Column({ name: 'reason', type: 'text' })
  reason!: string;

  @Column({ name: 'actor_user_id', type: 'int', nullable: true })
  actor_user_id!: number | null;

  @Column({ name: 'preview_signature', type: 'varchar', length: 64 })
  preview_signature!: string;

  @Column({ name: 'invoice_ids', type: 'jsonb' })
  invoice_ids!: number[];

  @Column({ name: 'changes', type: 'jsonb' })
  changes!: Array<Record<string, unknown>>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  created_at!: Date;
}
