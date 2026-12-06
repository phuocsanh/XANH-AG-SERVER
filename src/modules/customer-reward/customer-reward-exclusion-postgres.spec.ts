import { join } from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import request from 'supertest';
import { CustomerRewardService } from './customer-reward.service';
import { DebtNoteService } from '../debt-note/debt-note.service';
import { PaymentAllocationService } from '../payment-allocation/payment-allocation.service';
import { PaymentAllocationController } from '../payment-allocation/payment-allocation.controller';
import { PaymentController } from '../payment/payment.controller';
import { JwtStrategy } from '../auth/jwt.strategy';
import { UserService } from '../user/user.service';
import { BaseStatus } from '../../entities/base-status.enum';
import { RoleCode } from '../../common/enums/role-code.enum';
import { FarmGiftCostService } from '../farm-service-cost/farm-gift-cost.service';
import { InventoryService } from '../inventory/inventory.service';
import { OperatingCostService } from '../operating-cost/operating-cost.service';
import { OperatingCostCategoryService } from '../operating-cost-category/operating-cost-category.service';
import { PaymentService } from '../payment/payment.service';
import { CustomerRewardTracking } from '../../entities/customer-reward-tracking.entity';
import { CustomerRewardHistory } from '../../entities/customer-reward-history.entity';
import { CustomerRewardInvoiceTracking } from '../../entities/customer-reward-invoice-tracking.entity';
import { DebtNote } from '../../entities/debt-note.entity';
import { PaymentAllocation } from '../../entities/payment-allocation.entity';
import { Payment } from '../../entities/payment.entity';
import { PaymentRollbackHistory } from '../../entities/payment-rollback-history.entity';
import { SystemSetting } from '../../entities/system-setting.entity';
import { SalesInvoice } from '../../entities/sales-invoices.entity';
import { Product } from '../../entities/products.entity';
import { ProductService } from '../product/product.service';
import { SalesService } from '../sales/sales.service';
import { CreateProductDto } from '../product/dto/create-product.dto';
import { UpdateProductDto } from '../product/dto/update-product.dto';
import { AddProductRewardExclusion1786392000000 } from '../../migrations/1786392000000-AddProductRewardExclusion';
import { AddPaymentRollbackHistory1786394000000 } from '../../migrations/1786394000000-AddPaymentRollbackHistory';
import { CreateCustomerRewardPolicyAdjustments1795400000000 } from '../../migrations/1795400000000-CreateCustomerRewardPolicyAdjustments';

const describeDevPostgres = process.env.TAX_BACKFILL_TEST_URL ? describe : describe.skip;

/** Schema fixture chỉ tồn tại trong transaction và bị rollback toàn bộ sau suite. */
describeDevPostgres('Loại tích lũy sản phẩm trên PostgreSQL DEV cô lập', () => {
  jest.setTimeout(60000);
  const schema = `reward_fixture_${process.pid}_${Date.now()}`;
  const migration = new AddProductRewardExclusion1786392000000();
  let connection: DataSource;
  let runner: QueryRunner;
  let service: CustomerRewardService;

  beforeAll(async () => {
    const url = process.env.TAX_BACKFILL_TEST_URL!;
    if (new URL(url).hostname !== 'ep-broad-pine-a1675nqi-pooler.ap-southeast-1.aws.neon.tech') {
      throw new Error('Suite chỉ được chạy trên DB DEV đã xác minh');
    }
    connection = new DataSource({
      type: 'postgres', url, ssl: { rejectUnauthorized: false },
      schema, entities: [join(__dirname, '../../entities/*.entity.ts')],
      synchronize: false, logging: false, extra: { max: 2, statement_timeout: 15000 },
    });
    await connection.initialize();
    runner = connection.createQueryRunner();
    await runner.connect();
    const [identity] = await runner.query('SELECT current_database() AS db');
    if (identity.db !== decodeURIComponent(new URL(url).pathname.slice(1))) {
      throw new Error('Danh tính database không khớp cấu hình DEV');
    }
    await runner.startTransaction();
    await runner.query(`CREATE SCHEMA "${schema}"`);
    await runner.query(`SET LOCAL search_path TO "${schema}", public`);
    // Chỉ sao chép cấu trúc cột, không sao chép một dòng dữ liệu thật nào.
    for (const table of [
      'customers', 'seasons', 'products', 'sales_invoices', 'sales_invoice_items',
      'customer_reward_tracking', 'customer_reward_history', 'debt_notes',
      'system_settings', 'sales_returns', 'sales_return_items', 'payments',
      'payment_allocations', 'debt_note_closures',
      'loans', 'users', 'customer_reward_reset_history',
      'customer_reward_policy_adjustments',
    ]) {
      await runner.query(`CREATE TABLE "${schema}"."${table}" AS SELECT * FROM public."${table}" WITH NO DATA`);
      await runner.query(`ALTER TABLE "${schema}"."${table}" ADD PRIMARY KEY (id)`);
    }
    for (const table of ['customer_reward_tracking', 'payments', 'payment_allocations', 'debt_note_closures', 'customer_reward_policy_adjustments']) {
      await runner.query(`ALTER TABLE "${schema}"."${table}" ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (START WITH 100)`);
    }
    await runner.query('ALTER TABLE customer_reward_tracking ADD UNIQUE (customer_id)');
    // Các user giả chỉ phục vụ khóa ngoại của lịch sử hoàn tác, không dùng tài khoản thật.
    await runner.query("INSERT INTO users (id,account) VALUES (1,'DEV_REWARD_ROLLBACK_ACTOR'),(7,'DEV_REWARD_HTTP_ACTOR')");
    // Tạo bảng mới ngay trong schema fixture; không phụ thuộc migration đã chạy ở public.
    await new AddPaymentRollbackHistory1786394000000().up(runner);
    await new CreateCustomerRewardPolicyAdjustments1795400000000().up(runner);
    await runner.query('ALTER TABLE products DROP COLUMN IF EXISTS exclude_from_reward');
    await runner.query('ALTER TABLE sales_invoice_items DROP COLUMN IF EXISTS exclude_from_reward');
    await runner.query('ALTER TABLE sales_invoices DROP COLUMN IF EXISTS reward_policy_version');
    await runner.query('INSERT INTO customers (id) VALUES (7)');
    await runner.query("INSERT INTO customer_reward_tracking (id,customer_id,pending_amount,total_accumulated,reward_count,status) VALUES (1,7,1000,1000,0,'active')");
    await runner.query("INSERT INTO sales_invoices (id,customer_id,season_id,status,final_amount,partial_payment_amount,remaining_amount) VALUES (90,7,3,'confirmed',1000,100,900)");
    service = new CustomerRewardService(
      runner.manager.getRepository(CustomerRewardTracking),
      runner.manager.getRepository(CustomerRewardHistory),
      runner.manager.getRepository(DebtNote),
      runner.manager.getRepository(SystemSetting),
      {} as FarmGiftCostService,
      {} as InventoryService,
    );
  });

  beforeEach(async () => { await runner.query('SAVEPOINT reward_case'); });
  afterEach(async () => {
    if (runner?.isTransactionActive) await runner.query('ROLLBACK TO SAVEPOINT reward_case');
  });
  afterAll(async () => {
    if (runner?.isTransactionActive) await runner.rollbackTransaction();
    if (runner && !runner.isReleased) {
      const [result] = await runner.query('SELECT count(*)::int AS count FROM pg_namespace WHERE nspname=$1', [schema]);
      expect(result.count).toBe(0);
      await runner.release();
    }
    if (connection?.isInitialized) await connection.destroy();
  });

  async function pending() {
    const [row] = await runner.query('SELECT pending_amount::numeric::text AS amount FROM customer_reward_tracking WHERE customer_id=7');
    return Number(row.amount);
  }

  async function seedMixedInvoice(paid = 500) {
    await runner.query('INSERT INTO products (id,exclude_from_reward) VALUES (1,false),(2,true)');
    await runner.query(`INSERT INTO sales_invoices
      (id,code,customer_id,season_id,status,payment_status,reward_policy_version,total_amount,discount_amount,final_amount,partial_payment_amount,remaining_amount,created_at)
      VALUES (1,'DEV_REWARD_FIXTURE',7,3,'confirmed','partial',1,1000,0,1000,$1::numeric,1000-$1::numeric,now())`, [paid]);
    await runner.query(`INSERT INTO sales_invoice_items
      (id,invoice_id,product_id,quantity,base_quantity,conversion_factor,unit_price,total_price)
      VALUES (11,1,1,10,10,1,60,600),(12,1,2,10,10,1,40,400)`);
    const bill = await runner.manager.findOneOrFail(SalesInvoice, { where: { id: 1 } });
    await service.snapshotInvoiceRewardPolicy(runner.manager, bill);
  }

  it('TypeORM lưu và đọc lại cờ loại trừ tích lũy của sản phẩm trong schema fixture', async () => {
    await migration.up(runner);
    await runner.query('ALTER TABLE products ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (START WITH 1000)');
    const products = runner.manager.getRepository(Product);
    await products.save(products.create({
      code: 'DEV_REWARD_FLAG_FIXTURE',
      name: 'Sản phẩm fixture tích lũy',
      trade_name: 'Sản phẩm fixture tích lũy',
      exclude_from_reward: true,
    }));

    const created = await products.findOneByOrFail({ code: 'DEV_REWARD_FLAG_FIXTURE' });
    expect(created.exclude_from_reward).toBe(true);

    await products.update(created.id, { exclude_from_reward: false });
    const updated = await products.findOneByOrFail({ id: created.id });
    expect(updated.exclude_from_reward).toBe(false);
  });

  it('ProductService thật tạo và cập nhật cờ loại trừ qua repository PostgreSQL', async () => {
    await migration.up(runner);
    await runner.query('ALTER TABLE products ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (START WITH 1000)');
    const products = runner.manager.getRepository(Product);
    const productService = new ProductService(
      products,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    jest.spyOn(productService, 'findOne').mockImplementation(async (id) =>
      products.findOneBy({ id }),
    );

    const created = await productService.create({
      code: 'DEV_REWARD_SERVICE_FIXTURE',
      name: 'Sản phẩm service fixture tích lũy',
      trade_name: 'Sản phẩm service fixture tích lũy',
      exclude_from_reward: true,
    } as CreateProductDto);
    expect(created.exclude_from_reward).toBe(true);

    const updated = await productService.update(created.id, {
      exclude_from_reward: false,
    } as UpdateProductDto);
    expect(updated?.exclude_from_reward).toBe(false);
    expect((await products.findOneByOrFail({ id: created.id })).exclude_from_reward).toBe(false);
  });

  it('ProductService thật giữ cờ loại trừ ở nhánh tạo theo giá bán đề xuất', async () => {
    await migration.up(runner);
    await runner.query('ALTER TABLE products ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (START WITH 1000)');
    const products = runner.manager.getRepository(Product);
    const productService = new ProductService(
      products,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const created = await productService.createWithSuggestedPrice({
      code: 'DEV_REWARD_SUGGESTED_FIXTURE',
      name: 'Sản phẩm giá đề xuất fixture tích lũy',
      trade_name: 'Sản phẩm giá đề xuất fixture tích lũy',
      thumb: '',
      type: 1,
      discounted_price: '125000',
      suggested_price: '125000',
      tax_selling_price: '0',
      exclude_from_reward: true,
    } as CreateProductDto);

    expect(created.exclude_from_reward).toBe(true);
    expect(created.price).toBe('125000');
    const persisted = await products.findOneByOrFail({ id: created.id });
    expect(persisted.exclude_from_reward).toBe(true);
    expect(persisted.suggested_price).toBe('125000');
  });

  it('migration up lặp không đổi mốc cũ hoặc tổng khách; down gỡ đúng schema fixture', async () => {
    await migration.up(runner);
    const baseline = await runner.manager.findOneOrFail(CustomerRewardInvoiceTracking, { where: { invoice_id: 90 } });
    expect(Number(baseline.accumulated_amount)).toBe(100);
    await runner.query('UPDATE sales_invoices SET partial_payment_amount=400 WHERE id=90');
    await migration.up(runner);
    const unchanged = await runner.manager.findOneOrFail(CustomerRewardInvoiceTracking, { where: { invoice_id: 90 } });
    expect(Number(unchanged.accumulated_amount)).toBe(100);
    expect(await pending()).toBe(1000);
    await migration.down(runner);
    const [column] = await runner.query("SELECT count(*)::int AS count FROM information_schema.columns WHERE table_schema=$1 AND column_name IN ('exclude_from_reward','reward_policy_version')", [schema]);
    expect(column.count).toBe(0);
    expect(await pending()).toBe(1000);
  });

  it('đối soát hóa đơn cũ khi loại sản phẩm khỏi tích lũy, chỉ trừ phần hóa đơn đó và chạy lặp không đổi', async () => {
    await runner.query('INSERT INTO products (id) VALUES (171)');
    await runner.query(`INSERT INTO sales_invoice_items
      (id,invoice_id,product_id,quantity,base_quantity,conversion_factor,unit_price,total_price)
      VALUES (91,90,171,1,1,1,1000,1000)`);
    await runner.query('UPDATE sales_invoices SET partial_payment_amount=1000,final_amount=1000 WHERE id=90');
    await migration.up(runner);

    const before = await runner.manager.findOneOrFail(CustomerRewardInvoiceTracking, { where: { invoice_id: 90 } });
    expect(Number(before.accumulated_amount)).toBe(1000);
    expect(await pending()).toBe(1000);

    await runner.query('UPDATE products SET exclude_from_reward=true WHERE id=171');
    await runner.query('UPDATE sales_invoices SET reward_policy_version=1 WHERE id=90');
    const invoice = await runner.manager.findOneOrFail(SalesInvoice, { where: { id: 90 } });
    await service.snapshotInvoiceRewardPolicy(runner.manager, invoice);
    await service.syncInvoiceReward(runner.manager, 90);

    const excludedItem = await runner.query('SELECT exclude_from_reward FROM sales_invoice_items WHERE id=91');
    const adjustedMarker = await runner.manager.findOneOrFail(CustomerRewardInvoiceTracking, { where: { invoice_id: 90 } });
    expect(excludedItem[0].exclude_from_reward).toBe(true);
    expect(Number(adjustedMarker.accumulated_amount)).toBe(0);
    expect(await pending()).toBe(0);
    const adjustedCustomer = await runner.manager.findOneOrFail(CustomerRewardTracking, { where: { customer_id: 7 } });
    expect(Number(adjustedCustomer.total_accumulated)).toBe(0);

    await service.syncInvoiceReward(runner.manager, 90);
    expect(Number((await runner.manager.findOneOrFail(CustomerRewardInvoiceTracking, { where: { invoice_id: 90 } })).accumulated_amount)).toBe(0);
    expect(await pending()).toBe(0);
    expect(Number((await runner.manager.findOneOrFail(CustomerRewardTracking, { where: { customer_id: 7 } })).total_accumulated)).toBe(0);
  });

  it('Preview → Apply đổi snapshot, trừ đúng delta và lưu audit trong transaction DEV', async () => {
    await migration.up(runner);
    await seedMixedInvoice(500);
    await service.syncInvoiceReward(runner.manager, 1);
    expect(await pending()).toBe(1300);
    await runner.query('UPDATE products SET exclude_from_reward=true WHERE id=1');

    const request = {
      product_id: 1,
      exclude_from_reward: true,
      invoice_ids: [1],
    };
    const preview = await service.previewProductExclusionSync(request);
    expect(preview.rows[0]?.delta).toBe(-300);
    expect(preview.customers[0]?.pending_after).toBe(1000);
    expect(preview.blockers).toHaveLength(0);

    const result = await service.applyProductExclusionSync({
      ...request,
      preview_signature: preview.preview_signature,
      reason: 'Điều chỉnh chính sách tích lũy trên hóa đơn DEV',
    }, 1);

    expect(result.updated_item_count).toBe(1);
    expect(await pending()).toBe(1000);
    const [item] = await runner.query('SELECT exclude_from_reward FROM sales_invoice_items WHERE id=11');
    const [tracking] = await runner.query('SELECT accumulated_amount FROM customer_reward_invoice_tracking WHERE invoice_id=1');
    const [audit] = await runner.query('SELECT product_id,reason,actor_user_id,invoice_ids,changes FROM customer_reward_policy_adjustments WHERE id=$1', [result.adjustment_id]);
    expect(item.exclude_from_reward).toBe(true);
    expect(Number(tracking.accumulated_amount)).toBe(0);
    expect(audit.product_id).toBe(1);
    expect(audit.reason).toBe('Điều chỉnh chính sách tích lũy trên hóa đơn DEV');
    expect(audit.actor_user_id).toBe(1);
    expect(audit.invoice_ids).toEqual([1]);
    expect(audit.changes.length).toBeGreaterThan(0);
  });

  it('service thật ghi 300, chống cộng lặp, giữ snapshot sau đổi cờ và thu hồi đúng dòng trả', async () => {
    await migration.up(runner);
    await seedMixedInvoice();
    await service.syncInvoiceReward(runner.manager, 1);
    await service.syncInvoiceReward(runner.manager, 1);
    expect(await pending()).toBe(1300);
    await runner.query('UPDATE products SET exclude_from_reward=false WHERE id=2');
    await runner.query("UPDATE sales_invoices SET partial_payment_amount=1000,remaining_amount=0,status='paid',payment_status='paid' WHERE id=1");
    await service.syncInvoiceReward(runner.manager, 1);
    expect(await pending()).toBe(1600);
    await runner.query("INSERT INTO sales_returns (id,invoice_id,status) VALUES (10,1,'approved')");
    await runner.query('INSERT INTO sales_return_items (id,sales_return_id,sales_invoice_item_id,product_id,quantity,base_quantity) VALUES (20,10,12,2,10,10)');
    await runner.query('UPDATE sales_invoices SET final_amount=600,partial_payment_amount=600 WHERE id=1');
    await service.syncInvoiceReward(runner.manager, 1);
    expect(await pending()).toBe(1600);
    await runner.query("INSERT INTO sales_returns (id,invoice_id,status) VALUES (11,1,'approved')");
    await runner.query('INSERT INTO sales_return_items (id,sales_return_id,sales_invoice_item_id,product_id,quantity,base_quantity) VALUES (21,11,11,1,10,10)');
    await runner.query("UPDATE sales_invoices SET final_amount=0,partial_payment_amount=0,status='refunded' WHERE id=1");
    await service.syncInvoiceReward(runner.manager, 1);
    expect(await pending()).toBe(1000);
    await runner.query("UPDATE sales_returns SET status='cancelled' WHERE id IN (10,11)");
    await runner.query("UPDATE sales_invoices SET final_amount=1000,partial_payment_amount=1000,status='paid' WHERE id=1");
    await service.syncInvoiceReward(runner.manager, 1);
    expect(await pending()).toBe(1600);
  });

  it('rollback PostgreSQL khôi phục cả tiền khách và mốc hóa đơn sau lỗi giữa giao dịch', async () => {
    await migration.up(runner);
    await seedMixedInvoice(0);
    await runner.query('SAVEPOINT before_payment');
    await runner.query('UPDATE sales_invoices SET partial_payment_amount=500 WHERE id=1');
    await service.syncInvoiceReward(runner.manager, 1);
    expect(await pending()).toBe(1300);
    await runner.query('ROLLBACK TO SAVEPOINT before_payment');
    expect(await pending()).toBe(1000);
    expect(await runner.manager.findOne(CustomerRewardInvoiceTracking, { where: { invoice_id: 1 } })).toBeNull();
    const bill = await runner.manager.findOneOrFail(SalesInvoice, { where: { id: 1 } });
    expect(Number(bill.partial_payment_amount)).toBe(0);
  });

  it('chốt thu tiền nhiều hóa đơn rồi hoàn tác khôi phục tiền, phân bổ và tích lũy', async () => {
    await migration.up(runner);
    await seedMixedInvoice(0);
    await runner.query(`INSERT INTO sales_invoices
      (id,customer_id,season_id,status,payment_status,reward_policy_version,final_amount,partial_payment_amount,remaining_amount,created_at)
      VALUES (2,7,3,'confirmed','pending',1,1000,0,1000,now())`);
    await runner.query('INSERT INTO sales_invoice_items (id,invoice_id,product_id,quantity,base_quantity,total_price,exclude_from_reward) VALUES (13,2,2,1,1,1000,true)');
    await runner.query("INSERT INTO debt_notes (id,code,customer_id,season_id,amount,paid_amount,remaining_amount,status,source_invoices,reward_count) VALUES (9,'DEV_REWARD_DEBT',7,NULL,2000,0,2000,'active','[1,2]',0)");
    const transactionalSource = { transaction: (work: (manager: typeof runner.manager) => Promise<unknown>) => work(runner.manager) } as unknown as DataSource;
    const debtService = new DebtNoteService(
      runner.manager.getRepository(DebtNote), runner.manager.getRepository(SystemSetting),
      transactionalSource, service, {} as InventoryService,
    );
    await debtService.closeSeasonDebtNote(9, { payment_amount: 1500 }, 1);
    expect(await pending()).toBe(1600);
    const [allocated] = await runner.query('SELECT sum(amount)::numeric::text AS amount FROM payment_allocations');
    expect(Number(allocated.amount)).toBe(1500);
    await debtService.reverseCloseSeasonDebtNote(9, { reason: 'Hoàn tác fixture DEV' }, 1);
    expect(await pending()).toBe(1000);
    const [left] = await runner.query('SELECT count(*)::int AS count FROM payment_allocations');
    expect(left.count).toBe(0);
    const bills = await runner.query('SELECT partial_payment_amount FROM sales_invoices WHERE id IN (1,2)');
    expect(bills.map((bill: { partial_payment_amount: string }) => Number(bill.partial_payment_amount))).toEqual([0, 0]);
    await expect(debtService.reverseCloseSeasonDebtNote(9, { reason: 'Không hoàn tác lặp' }, 1)).rejects.toThrow(/không có hồ sơ/);
  });

  it('phân bổ phiếu thu công nợ qua nhiều đợt chỉ cộng phần tích lũy tăng thêm', async () => {
    await migration.up(runner);
    await seedMixedInvoice(0);
    await runner.query("INSERT INTO debt_notes (id,code,customer_id,season_id,amount,paid_amount,remaining_amount,status,source_invoices,reward_count,created_at,updated_at) VALUES (10,'DEV_REWARD_INSTALLMENTS',7,3,1000,0,1000,'active','[1]',0,now(),now())");

    // Dùng QueryRunner đang nằm trong schema fixture để mỗi lần phân bổ tạo savepoint bên trong transaction test.
    const originalRelease = runner.release.bind(runner);
    runner.release = async () => undefined;
    const paymentAllocationService = new PaymentAllocationService(
      runner.manager.getRepository(PaymentAllocation),
      { createQueryRunner: () => runner } as unknown as DataSource,
      {} as OperatingCostService,
      {} as OperatingCostCategoryService,
      service,
    );

    try {
      const [firstPayment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_PAYMENT_1',7,400,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await paymentAllocationService.create({
        payment_id: firstPayment.id, allocation_type: 'invoice', invoice_id: 1, amount: 400,
      });

      expect(await pending()).toBe(1240);
      const [partiallyPaid] = await runner.query('SELECT partial_payment_amount,remaining_amount,payment_status FROM sales_invoices WHERE id=1');
      expect(Number(partiallyPaid.partial_payment_amount)).toBe(400);
      expect(Number(partiallyPaid.remaining_amount)).toBe(600);
      expect(partiallyPaid.payment_status).toBe('partial');

      const [overpayment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_PAYMENT_OVER',7,700,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await expect(paymentAllocationService.create({
        payment_id: overpayment.id, allocation_type: 'invoice', invoice_id: 1, amount: 601,
      })).rejects.toThrow('Số tiền phân bổ vượt quá số tiền còn nợ của hóa đơn');
      const [unchanged] = await runner.query('SELECT partial_payment_amount,remaining_amount FROM sales_invoices WHERE id=1');
      const [unchangedPayment] = await runner.query('SELECT allocated_amount FROM payments WHERE id=$1', [overpayment.id]);
      const [allocationCount] = await runner.query('SELECT count(*)::int AS count FROM payment_allocations WHERE invoice_id=1');
      expect(Number(unchanged.partial_payment_amount)).toBe(400);
      expect(Number(unchanged.remaining_amount)).toBe(600);
      expect(Number(unchangedPayment.allocated_amount)).toBe(0);
      expect(allocationCount.count).toBe(1);
      expect(await pending()).toBe(1240);

      const [secondPayment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_PAYMENT_2',7,600,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await paymentAllocationService.create({
        payment_id: secondPayment.id, allocation_type: 'invoice', invoice_id: 1, amount: 600,
      });

      expect(await pending()).toBe(1600);
      const [fullyPaid] = await runner.query('SELECT partial_payment_amount,remaining_amount,payment_status,status FROM sales_invoices WHERE id=1');
      expect(Number(fullyPaid.partial_payment_amount)).toBe(1000);
      expect(Number(fullyPaid.remaining_amount)).toBe(0);
      expect(fullyPaid.payment_status).toBe('paid');
      expect(fullyPaid.status).toBe('paid');

      const [summary] = await runner.query('SELECT count(*)::int AS count,sum(amount)::numeric::text AS amount FROM payment_allocations WHERE invoice_id=1');
      expect(summary.count).toBe(2);
      expect(Number(summary.amount)).toBe(1000);
      const [debt] = await runner.query('SELECT paid_amount,remaining_amount,status FROM debt_notes WHERE id=10');
      expect(Number(debt.paid_amount)).toBe(1000);
      expect(Number(debt.remaining_amount)).toBe(0);
      expect(debt.status).toBe('paid');

      const [rewardMarker] = await runner.query('SELECT accumulated_amount FROM customer_reward_invoice_tracking WHERE invoice_id=1');
      expect(Number(rewardMarker.accumulated_amount)).toBe(600);
    } finally {
      runner.release = originalRelease;
    }
  });

  it('hoàn tác phiếu thu một phần trên hóa đơn hỗn hợp khôi phục đúng tích lũy đủ điều kiện', async () => {
    await migration.up(runner);
    await seedMixedInvoice(0);
    await runner.query("INSERT INTO debt_notes (id,code,customer_id,season_id,amount,paid_amount,remaining_amount,status,source_invoices,reward_count,created_at,updated_at) VALUES (15,'DEV_REWARD_ROLLBACK_PARTIAL',7,3,1000,0,1000,'active','[1]',0,now(),now())");

    const originalRelease = runner.release.bind(runner);
    runner.release = async () => undefined;
    const paymentAllocationService = new PaymentAllocationService(
      runner.manager.getRepository(PaymentAllocation),
      { createQueryRunner: () => runner } as unknown as DataSource,
      {} as OperatingCostService,
      {} as OperatingCostCategoryService,
      service,
    );

    try {
      const [payment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_ROLLBACK_PARTIAL',7,400,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await paymentAllocationService.create({
        payment_id: payment.id, allocation_type: 'invoice', invoice_id: 1, amount: 400,
      });

      // Hàng đủ điều kiện trị giá 600/1.000 nên khoản thu 400 cộng đúng 240 tích lũy.
      expect(await pending()).toBe(1240);
      const [beforeRollback] = await runner.query('SELECT paid_amount,remaining_amount FROM debt_notes WHERE id=15');
      expect(Number(beforeRollback.paid_amount)).toBe(400);
      expect(Number(beforeRollback.remaining_amount)).toBe(600);

      const connection = runner.manager.connection;
      const queryRunnerSpy = jest.spyOn(connection, 'createQueryRunner').mockReturnValue(runner);
      try {
        const paymentService = new PaymentService(
          runner.manager.getRepository(Payment),
          runner.manager.getRepository(PaymentAllocation),
          runner.manager.getRepository(PaymentRollbackHistory),
          service,
        );
        await paymentService.rollbackPayment(payment.id, { reason: 'Kiem thu hoan tac tren DEV' }, 1);
      } finally {
        queryRunnerSpy.mockRestore();
      }

      expect(await pending()).toBe(1000);
      const [restoredInvoice] = await runner.query('SELECT partial_payment_amount,remaining_amount,payment_status,status FROM sales_invoices WHERE id=1');
      expect(Number(restoredInvoice.partial_payment_amount)).toBe(0);
      expect(Number(restoredInvoice.remaining_amount)).toBe(1000);
      expect(restoredInvoice.payment_status).toBe('pending');
      expect(restoredInvoice.status).toBe('confirmed');
      const [restoredDebt] = await runner.query('SELECT paid_amount,remaining_amount,status FROM debt_notes WHERE id=15');
      expect(Number(restoredDebt.paid_amount)).toBe(0);
      expect(Number(restoredDebt.remaining_amount)).toBe(1000);
      expect(restoredDebt.status).toBe('active');
      const [paymentCounts] = await runner.query('SELECT (SELECT count(*) FROM payments WHERE id=$1)::int AS payments,(SELECT count(*) FROM payment_allocations WHERE payment_id=$1)::int AS allocations', [payment.id]);
      expect(paymentCounts.payments).toBe(0);
      expect(paymentCounts.allocations).toBe(0);
    } finally {
      runner.release = originalRelease;
    }
  });

  it('hoàn tác đợt thu cũ có nhiều phân bổ cùng hóa đơn giữ đúng đợt thu sau', async () => {
    await migration.up(runner);
    await seedMixedInvoice(0);
    await runner.query("INSERT INTO debt_notes (id,code,customer_id,season_id,amount,paid_amount,remaining_amount,status,source_invoices,reward_count,created_at,updated_at) VALUES (16,'DEV_REWARD_DUPLICATE_ALLOCATION',7,3,1000,0,1000,'active','[1]',0,now(),now())");
    const originalRelease = runner.release.bind(runner);
    runner.release = async () => undefined;
    const allocationService = new PaymentAllocationService(
      runner.manager.getRepository(PaymentAllocation),
      { createQueryRunner: () => runner } as unknown as DataSource,
      {} as OperatingCostService,
      {} as OperatingCostCategoryService,
      service,
    );
    try {
      const [older] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_OLDER_RECEIPT',7,600,0,CURRENT_DATE,'cash',now()) RETURNING id");
      const [later] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_LATER_RECEIPT',7,400,0,CURRENT_DATE,'cash',now()) RETURNING id");
      // Dùng service phân bổ thật để chứng minh nhiều allocation cùng hóa đơn là dữ liệu hợp lệ.
      for (const amount of [200, 400]) {
        await allocationService.create({ payment_id: older.id, allocation_type: 'invoice', invoice_id: 1, amount });
      }
      await allocationService.create({ payment_id: later.id, allocation_type: 'invoice', invoice_id: 1, amount: 400 });
      expect(await pending()).toBe(1600);
      const stockBefore = await runner.query('SELECT id,quantity,taxable_quantity_stock,average_cost_price FROM products ORDER BY id');

      const queryRunnerSpy = jest.spyOn(runner.manager.connection, 'createQueryRunner').mockReturnValue(runner);
      try {
        const paymentService = new PaymentService(
          runner.manager.getRepository(Payment),
          runner.manager.getRepository(PaymentAllocation),
          runner.manager.getRepository(PaymentRollbackHistory),
          service,
        );
        const preview = await paymentService.getRollbackPreview(older.id);
        expect(preview.can_rollback).toBe(true);
        expect(preview.invoice_restores).toHaveLength(1);
        await paymentService.rollbackPayment(older.id, {
          reason: 'Hoàn tác đúng đợt thu cũ bị nhập nhầm', preview_token: preview.preview_token,
        }, 1);
      } finally {
        queryRunnerSpy.mockRestore();
      }

      const [invoice] = await runner.query('SELECT partial_payment_amount,remaining_amount FROM sales_invoices WHERE id=1');
      const [debt] = await runner.query('SELECT paid_amount,remaining_amount FROM debt_notes WHERE id=16');
      const [laterReceipt] = await runner.query('SELECT amount,allocated_amount FROM payments WHERE id=$1', [later.id]);
      const [laterAllocations] = await runner.query('SELECT count(*)::int AS count,sum(amount)::numeric::text AS amount FROM payment_allocations WHERE payment_id=$1', [later.id]);
      expect({
        invoice_paid: Number(invoice.partial_payment_amount),
        invoice_remaining: Number(invoice.remaining_amount),
        debt_paid: Number(debt.paid_amount),
        debt_remaining: Number(debt.remaining_amount),
        pending: await pending(),
        later_amount: Number(laterReceipt.amount),
        later_allocated: Number(laterReceipt.allocated_amount),
        later_allocation_count: laterAllocations.count,
        later_allocation_amount: Number(laterAllocations.amount),
      }).toEqual({
        invoice_paid: 400, invoice_remaining: 600,
        debt_paid: 400, debt_remaining: 600,
        pending: 1240,
        later_amount: 400, later_allocated: 400,
        later_allocation_count: 1, later_allocation_amount: 400,
      });
      expect(await runner.query('SELECT id,quantity,taxable_quantity_stock,average_cost_price FROM products ORDER BY id')).toEqual(stockBefore);
      const history = await runner.manager.findOneByOrFail(PaymentRollbackHistory, { payment_id: older.id });
      expect(history.affected_invoices).toBe(1);
      expect(history.allocations_snapshot.map((item) => item.amount)).toEqual([200, 400]);
      expect(history.allocations_snapshot.every((item) => item.partial_payment_amount_after === 400)).toBe(true);
    } finally {
      runner.release = originalRelease;
    }
  });

  it.each([
    ['quà tri ân tạo trước nhưng giao sau lần thu', 'APPRECIATION_GIFT', 'delivered', '2026-09-01', '2026-10-02', false],
    ['quà tích lũy còn chờ nhưng đã trừ điểm sau thu', 'ACCUMULATION_REWARD', 'pending', '2026-10-02', null, false],
    ['quà tri ân mới tạo nhưng chưa giao', 'APPRECIATION_GIFT', 'pending', '2026-10-02', null, true],
    ['quà tri ân đã hủy và chưa giao', 'APPRECIATION_GIFT', 'cancelled', '2026-10-02', null, true],
  ])('hoàn tác kiểm tra đúng sự kiện %s', async (_label, rewardType, giftStatus, createdAt, deliveredAt, allowed) => {
    await migration.up(runner);
    await seedMixedInvoice(100);
    await service.syncInvoiceReward(runner.manager, 1);
    await runner.query("INSERT INTO debt_notes (id,code,customer_id,season_id,amount,paid_amount,remaining_amount,status,source_invoices) VALUES (16,'DEV_REWARD_GIFT_GUARD',7,3,1000,100,900,'active','[1]')");
    const [payment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_GIFT_GUARD',7,100,100,'2026-10-01','cash','2026-10-01') RETURNING id");
    await runner.query("INSERT INTO payment_allocations (payment_id,invoice_id,debt_note_id,allocation_type,amount) VALUES ($1,1,16,'invoice',100)", [payment.id]);
    await runner.query('INSERT INTO customer_reward_history (id,customer_id,reward_type,gift_status,created_at,delivered_date) VALUES (500,7,$1,$2,$3,$4)', [rewardType,giftStatus,createdAt,deliveredAt]);
    const paymentService = new PaymentService(
      runner.manager.getRepository(Payment), runner.manager.getRepository(PaymentAllocation),
      runner.manager.getRepository(PaymentRollbackHistory), service,
    );
    const before = await pending();
    const preview = await paymentService.getRollbackPreview(payment.id);
    expect(preview.can_rollback).toBe(allowed);
    expect(preview.blockers.some((item) => item.code === 'reward_gift_after_payment')).toBe(!allowed);
    expect(await pending()).toBe(before);
    expect(await runner.manager.count(PaymentRollbackHistory)).toBe(0);
  });

  it('hoàn tác phải đợi reset commit rồi mới đọc số dư tích lũy trên hai kết nối PostgreSQL', async () => {
    // Hai kết nối cần schema đã commit riêng; chỉ sao chép cấu trúc và tạo dữ liệu giả có ID rõ ràng.
    const lockSchema = `reward_lock_fixture_${process.pid}_${Date.now()}`;
    const lockingSource = new DataSource({
      type: 'postgres', url: process.env.TAX_BACKFILL_TEST_URL!, ssl: { rejectUnauthorized: false },
      schema: lockSchema, entities: [join(__dirname, '../../entities/*.entity.ts')],
      synchronize: false, logging: false, extra: { max: 2, statement_timeout: 10000 },
    });
    await lockingSource.initialize();
    const resetting = lockingSource.createQueryRunner();
    const rollingBack = lockingSource.createQueryRunner();
    let waitingForLock: Promise<unknown> | undefined;
    try {
      await resetting.connect();
      await rollingBack.connect();
      await resetting.query(`CREATE SCHEMA "${lockSchema}"`);
      for (const table of ['customers', 'customer_reward_tracking', 'customer_reward_reset_history']) {
        await resetting.query(`CREATE TABLE "${lockSchema}"."${table}" AS SELECT * FROM public."${table}" WITH NO DATA`);
        await resetting.query(`ALTER TABLE "${lockSchema}"."${table}" ADD PRIMARY KEY (id)`);
      }
      await resetting.query(`ALTER TABLE "${lockSchema}".customer_reward_tracking ADD UNIQUE (customer_id)`);
      for (const table of ['customer_reward_tracking', 'customer_reward_reset_history']) {
        await resetting.query(`ALTER TABLE "${lockSchema}"."${table}" ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (START WITH 100)`);
      }
      await resetting.query(`INSERT INTO "${lockSchema}".customers (id,name) VALUES (7,'DEV_LOCK_CUSTOMER')`);
      await resetting.query(`INSERT INTO "${lockSchema}".customer_reward_tracking (id,customer_id,pending_amount,total_accumulated,reward_count,status) VALUES (1,7,100,100,0,'active')`);
      const resetService = new CustomerRewardService(
        resetting.manager.getRepository(CustomerRewardTracking),
        resetting.manager.getRepository(CustomerRewardHistory),
        resetting.manager.getRepository(DebtNote),
        resetting.manager.getRepository(SystemSetting), {} as FarmGiftCostService, {} as InventoryService,
      );
      await resetting.startTransaction();
      await resetService.resetCustomerAccumulation({ customer_ids: [7], reason: 'DEV kiểm tra khóa reset' }, 1);
      // Savepoint của service đã xong nhưng transaction ngoài vẫn giữ khóa và chưa công bố reset.
      await rollingBack.startTransaction();
      await rollingBack.query("SET LOCAL lock_timeout = '8s'");
      const [rollbackBackend] = await rollingBack.query('SELECT pg_backend_pid() AS pid');
      waitingForLock = service.lockTrackingForPaymentRollback(rollingBack.manager, 7)
        .then(() => undefined, (error: unknown) => error);
      let observedWait = false;
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        await resetting.query('SELECT pg_stat_clear_snapshot()');
        const [state] = await resetting.query(
          "SELECT wait_event_type = 'Lock' AS waiting FROM pg_stat_activity WHERE pid=$1", [rollbackBackend.pid],
        );
        if (state?.waiting) { observedWait = true; break }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(observedWait).toBe(true);
      await resetting.commitTransaction();
      expect(await waitingForLock).toBeUndefined();
      const tracking = await rollingBack.manager.findOneByOrFail(CustomerRewardTracking, { customer_id: 7 });
      expect(Number(tracking.pending_amount)).toBe(0);
      const resetCount = await rollingBack.query(
        `SELECT count(*)::int AS count FROM "${lockSchema}".customer_reward_reset_history WHERE customer_id=7 AND status='active'`,
      );
      expect(resetCount[0].count).toBe(1);
    } finally {
      if (resetting.isTransactionActive) await resetting.rollbackTransaction();
      if (waitingForLock) await waitingForLock;
      if (rollingBack.isTransactionActive) await rollingBack.rollbackTransaction();
      if (!rollingBack.isReleased) await rollingBack.release();
      // Chỉ xóa schema fixture được tạo trong test này, không đụng public.
      await resetting.query(`DROP SCHEMA IF EXISTS "${lockSchema}" CASCADE`);
      const [cleaned] = await resetting.query('SELECT count(*)::int AS count FROM pg_namespace WHERE nspname=$1', [lockSchema]);
      expect(cleaned.count).toBe(0);
      await resetting.release();
      await lockingSource.destroy();
    }
  });

  it('hoàn tác một phiếu thu phân bổ nhiều hóa đơn trả tích lũy về đúng từng hóa đơn', async () => {
    await migration.up(runner);
    await seedMixedInvoice(0);
    await runner.query(`INSERT INTO sales_invoices
      (id,code,customer_id,season_id,status,payment_status,reward_policy_version,total_amount,discount_amount,final_amount,partial_payment_amount,remaining_amount,created_at)
      VALUES (2,'DEV_REWARD_ROLLBACK_EXCLUDED',7,3,'confirmed','pending',1,1000,0,1000,0,1000,now())`);
    await runner.query('INSERT INTO sales_invoice_items (id,invoice_id,product_id,quantity,base_quantity,conversion_factor,unit_price,total_price) VALUES (13,2,2,10,10,1,100,1000)');
    const excludedInvoice = await runner.manager.findOneOrFail(SalesInvoice, { where: { id: 2 } });
    await service.snapshotInvoiceRewardPolicy(runner.manager, excludedInvoice);
    await runner.query("INSERT INTO debt_notes (id,code,customer_id,season_id,amount,paid_amount,remaining_amount,status,source_invoices,reward_count,created_at,updated_at) VALUES (16,'DEV_REWARD_ROLLBACK_MULTI',7,3,2000,0,2000,'active','[1,2]',0,now(),now())");

    const originalRelease = runner.release.bind(runner);
    runner.release = async () => undefined;
    const paymentAllocationService = new PaymentAllocationService(
      runner.manager.getRepository(PaymentAllocation),
      { createQueryRunner: () => runner } as unknown as DataSource,
      {} as OperatingCostService,
      {} as OperatingCostCategoryService,
      service,
    );

    try {
      const [payment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_ROLLBACK_MULTI',7,800,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await paymentAllocationService.create({
        payment_id: payment.id, allocation_type: 'invoice', invoice_id: 1, amount: 400,
      });
      await paymentAllocationService.create({
        payment_id: payment.id, allocation_type: 'invoice', invoice_id: 2, amount: 400,
      });

      expect(await pending()).toBe(1240);
      const [paidDebt] = await runner.query('SELECT paid_amount,remaining_amount FROM debt_notes WHERE id=16');
      expect(Number(paidDebt.paid_amount)).toBe(800);
      expect(Number(paidDebt.remaining_amount)).toBe(1200);
      const markers = await runner.query('SELECT invoice_id,accumulated_amount FROM customer_reward_invoice_tracking WHERE invoice_id IN (1,2) ORDER BY invoice_id');
      expect(markers.map((marker: { invoice_id: number; accumulated_amount: string }) => [Number(marker.invoice_id), Number(marker.accumulated_amount)]))
        .toEqual([[1, 240], [2, 0]]);

      const connection = runner.manager.connection;
      const queryRunnerSpy = jest.spyOn(connection, 'createQueryRunner').mockReturnValue(runner);
      try {
        const paymentService = new PaymentService(
          runner.manager.getRepository(Payment),
          runner.manager.getRepository(PaymentAllocation),
          runner.manager.getRepository(PaymentRollbackHistory),
          service,
        );
        await paymentService.rollbackPayment(payment.id, { reason: 'Kiem thu hoan tac tren DEV' }, 1);
      } finally {
        queryRunnerSpy.mockRestore();
      }

      expect(await pending()).toBe(1000);
      const invoices = await runner.query('SELECT id,partial_payment_amount,remaining_amount,payment_status,status FROM sales_invoices WHERE id IN (1,2) ORDER BY id');
      expect(invoices.map((invoice: { partial_payment_amount: string; remaining_amount: string; payment_status: string; status: string }) => [Number(invoice.partial_payment_amount), Number(invoice.remaining_amount), invoice.payment_status, invoice.status]))
        .toEqual([[0, 1000, 'pending', 'confirmed'], [0, 1000, 'pending', 'confirmed']]);
      const [restoredDebt] = await runner.query('SELECT paid_amount,remaining_amount,status FROM debt_notes WHERE id=16');
      expect(Number(restoredDebt.paid_amount)).toBe(0);
      expect(Number(restoredDebt.remaining_amount)).toBe(2000);
      expect(restoredDebt.status).toBe('active');
      const [allocationCounts] = await runner.query('SELECT count(*)::int AS count FROM payment_allocations WHERE payment_id=$1', [payment.id]);
      expect(allocationCounts.count).toBe(0);
      const [paymentCounts] = await runner.query('SELECT count(*)::int AS count FROM payments WHERE id=$1', [payment.id]);
      expect(paymentCounts.count).toBe(0);
    } finally {
      runner.release = originalRelease;
    }
  });

  it('hoàn tác nhiều hóa đơn thất bại nguyên tử nếu một hóa đơn đã bị hủy', async () => {
    await migration.up(runner);
    await seedMixedInvoice(0);
    await runner.query(`INSERT INTO sales_invoices
      (id,code,customer_id,season_id,status,payment_status,reward_policy_version,total_amount,discount_amount,final_amount,partial_payment_amount,remaining_amount,created_at)
      VALUES (2,'DEV_REWARD_ROLLBACK_INVALID',7,3,'confirmed','pending',1,1000,0,1000,0,1000,now())`);
    await runner.query('INSERT INTO sales_invoice_items (id,invoice_id,product_id,quantity,base_quantity,conversion_factor,unit_price,total_price) VALUES (13,2,2,10,10,1,100,1000)');
    const excludedInvoice = await runner.manager.findOneOrFail(SalesInvoice, { where: { id: 2 } });
    await service.snapshotInvoiceRewardPolicy(runner.manager, excludedInvoice);
    await runner.query("INSERT INTO debt_notes (id,code,customer_id,season_id,amount,paid_amount,remaining_amount,status,source_invoices,reward_count,created_at,updated_at) VALUES (17,'DEV_REWARD_ROLLBACK_INVALID',7,3,2000,0,2000,'active','[1,2]',0,now(),now())");

    const originalRelease = runner.release.bind(runner);
    runner.release = async () => undefined;
    const paymentAllocationService = new PaymentAllocationService(
      runner.manager.getRepository(PaymentAllocation),
      { createQueryRunner: () => runner } as unknown as DataSource,
      {} as OperatingCostService,
      {} as OperatingCostCategoryService,
      service,
    );

    try {
      const [payment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_ROLLBACK_INVALID',7,800,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await paymentAllocationService.create({
        payment_id: payment.id, allocation_type: 'invoice', invoice_id: 1, amount: 400,
      });
      await paymentAllocationService.create({
        payment_id: payment.id, allocation_type: 'invoice', invoice_id: 2, amount: 400,
      });

      expect(await pending()).toBe(1240);
      await runner.query("UPDATE sales_invoices SET status='cancelled' WHERE id=2");

      const connection = runner.manager.connection;
      const queryRunnerSpy = jest.spyOn(connection, 'createQueryRunner').mockReturnValue(runner);
      try {
        const paymentService = new PaymentService(
          runner.manager.getRepository(Payment),
          runner.manager.getRepository(PaymentAllocation),
          runner.manager.getRepository(PaymentRollbackHistory),
          service,
        );
        await expect(paymentService.rollbackPayment(payment.id, { reason: 'Kiem thu hoan tac tren DEV' }, 1))
          .rejects.toThrow('đã hủy; cần đối soát chứng từ trước khi hoàn tác phiếu thu');
      } finally {
        queryRunnerSpy.mockRestore();
      }

      // Transaction rollback phải hủy các cập nhật invoice/reward đã chạy trước khi phát hiện invoice 2.
      expect(await pending()).toBe(1240);
      const invoices = await runner.query('SELECT id,partial_payment_amount,remaining_amount,status FROM sales_invoices WHERE id IN (1,2) ORDER BY id');
      expect(invoices.map((invoice: { partial_payment_amount: string; remaining_amount: string; status: string }) => [Number(invoice.partial_payment_amount), Number(invoice.remaining_amount), invoice.status]))
        .toEqual([[400, 600, 'confirmed'], [400, 600, 'cancelled']]);
      const [marker] = await runner.query('SELECT accumulated_amount FROM customer_reward_invoice_tracking WHERE invoice_id=1');
      expect(Number(marker.accumulated_amount)).toBe(240);
      const [debt] = await runner.query('SELECT paid_amount,remaining_amount FROM debt_notes WHERE id=17');
      expect(Number(debt.paid_amount)).toBe(800);
      expect(Number(debt.remaining_amount)).toBe(1200);
      const [allocationSummary] = await runner.query('SELECT count(*)::int AS count,sum(amount)::numeric::text AS amount FROM payment_allocations WHERE payment_id=$1', [payment.id]);
      expect(allocationSummary.count).toBe(2);
      expect(Number(allocationSummary.amount)).toBe(800);
      const [paymentCount] = await runner.query('SELECT count(*)::int AS count FROM payments WHERE id=$1', [payment.id]);
      expect(paymentCount.count).toBe(1);
    } finally {
      runner.release = originalRelease;
    }
  });

  it('thanh toán một phần rồi tất toán hóa đơn chỉ có sản phẩm loại trừ không tăng tích lũy', async () => {
    await migration.up(runner);
    await runner.query('INSERT INTO products (id,exclude_from_reward) VALUES (1,true)');
    await runner.query(`INSERT INTO sales_invoices
      (id,code,customer_id,season_id,status,payment_status,reward_policy_version,total_amount,discount_amount,final_amount,partial_payment_amount,remaining_amount,created_at)
      VALUES (1,'DEV_REWARD_ALL_EXCLUDED',7,3,'confirmed','pending',1,1000,0,1000,0,1000,now())`);
    await runner.query(`INSERT INTO sales_invoice_items
      (id,invoice_id,product_id,quantity,base_quantity,conversion_factor,unit_price,total_price)
      VALUES (11,1,1,10,10,1,100,1000)`);
    const invoice = await runner.manager.findOneOrFail(SalesInvoice, { where: { id: 1 } });
    await service.snapshotInvoiceRewardPolicy(runner.manager, invoice);

    const originalRelease = runner.release.bind(runner);
    runner.release = async () => undefined;
    const paymentAllocationService = new PaymentAllocationService(
      runner.manager.getRepository(PaymentAllocation),
      { createQueryRunner: () => runner } as unknown as DataSource,
      {} as OperatingCostService,
      {} as OperatingCostCategoryService,
      service,
    );

    try {
      const [firstPayment] = await runner.query(`INSERT INTO payments
        (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at)
        VALUES ('DEV_REWARD_ALL_EXCLUDED_PAYMENT_PART_1',7,400,0,CURRENT_DATE,'cash',now()) RETURNING id`);
      await paymentAllocationService.create({
        payment_id: firstPayment.id,
        allocation_type: 'invoice',
        invoice_id: 1,
        amount: 400,
      });

      expect(await pending()).toBe(1000);
      const partialInvoice = await runner.manager.findOneOrFail(SalesInvoice, { where: { id: 1 } });
      expect(Number(partialInvoice.partial_payment_amount)).toBe(400);
      expect(Number(partialInvoice.remaining_amount)).toBe(600);
      expect(partialInvoice.payment_status).toBe('partial');

      const [secondPayment] = await runner.query(`INSERT INTO payments
        (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at)
        VALUES ('DEV_REWARD_ALL_EXCLUDED_PAYMENT_PART_2',7,600,0,CURRENT_DATE,'cash',now()) RETURNING id`);
      await paymentAllocationService.create({
        payment_id: secondPayment.id,
        allocation_type: 'invoice',
        invoice_id: 1,
        amount: 600,
      });

      expect(await pending()).toBe(1000);
      const paidInvoice = await runner.manager.findOneOrFail(SalesInvoice, { where: { id: 1 } });
      expect(Number(paidInvoice.partial_payment_amount)).toBe(1000);
      expect(Number(paidInvoice.remaining_amount)).toBe(0);
      expect(paidInvoice.payment_status).toBe('paid');
      const [allocations] = await runner.query('SELECT SUM(amount) AS total, COUNT(*) AS count FROM payment_allocations WHERE invoice_id=1');
      expect(Number(allocations.total)).toBe(1000);
      expect(Number(allocations.count)).toBe(2);
    } finally {
      runner.release = originalRelease;
    }
  });

  it('tích lũy theo thành tiền dòng sau giảm giá sản phẩm trên PostgreSQL', async () => {
    await migration.up(runner);
    await seedMixedInvoice(0);
    await runner.query('UPDATE sales_invoice_items SET unit_price=70,discount_amount=100,total_price=600 WHERE id=11');

    const originalRelease = runner.release.bind(runner);
    runner.release = async () => undefined;
    const paymentAllocationService = new PaymentAllocationService(
      runner.manager.getRepository(PaymentAllocation),
      { createQueryRunner: () => runner } as unknown as DataSource,
      {} as OperatingCostService,
      {} as OperatingCostCategoryService,
      service,
    );

    try {
      const [payment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_LINE_DISCOUNT_PAYMENT',7,500,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await paymentAllocationService.create({
        payment_id: payment.id, allocation_type: 'invoice', invoice_id: 1, amount: 500,
      });

      // Giá gộp dòng đủ điều kiện là 700, giảm 100 còn 600; tích lũy đúng 500/1000 × 600.
      expect(await pending()).toBe(1300);
      const [item] = await runner.query('SELECT unit_price,discount_amount,total_price FROM sales_invoice_items WHERE id=11');
      expect(Number(item.unit_price)).toBe(70);
      expect(Number(item.discount_amount)).toBe(100);
      expect(Number(item.total_price)).toBe(600);
      const [marker] = await runner.query('SELECT accumulated_amount FROM customer_reward_invoice_tracking WHERE invoice_id=1');
      expect(Number(marker.accumulated_amount)).toBe(300);
    } finally {
      runner.release = originalRelease;
    }
  });

  it('phân bổ giảm giá tổng đơn theo tỷ trọng dòng khi thu công nợ từng phần', async () => {
    await migration.up(runner);
    await seedMixedInvoice(0);
    await runner.query('UPDATE sales_invoices SET discount_amount=100,final_amount=900,remaining_amount=900 WHERE id=1');
    await runner.query("INSERT INTO debt_notes (id,code,customer_id,season_id,amount,paid_amount,remaining_amount,status,source_invoices,reward_count,created_at,updated_at) VALUES (14,'DEV_REWARD_DISCOUNTED_INSTALLMENTS',7,3,900,0,900,'active','[1]',0,now(),now())");

    const originalRelease = runner.release.bind(runner);
    runner.release = async () => undefined;
    const paymentAllocationService = new PaymentAllocationService(
      runner.manager.getRepository(PaymentAllocation),
      { createQueryRunner: () => runner } as unknown as DataSource,
      {} as OperatingCostService,
      {} as OperatingCostCategoryService,
      service,
    );

    try {
      const [firstPayment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_DISCOUNT_PAYMENT_1',7,450,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await paymentAllocationService.create({
        payment_id: firstPayment.id, allocation_type: 'debt_note', debt_note_id: 14, amount: 450,
      });

      // Dòng đủ điều kiện còn 540 sau giảm giá 60; thu một nửa hóa đơn nên cộng 270.
      expect(await pending()).toBe(1270);
      const [partialInvoice] = await runner.query('SELECT partial_payment_amount,remaining_amount FROM sales_invoices WHERE id=1');
      expect(Number(partialInvoice.partial_payment_amount)).toBe(450);
      expect(Number(partialInvoice.remaining_amount)).toBe(450);
      const [partialMarker] = await runner.query('SELECT accumulated_amount FROM customer_reward_invoice_tracking WHERE invoice_id=1');
      expect(Number(partialMarker.accumulated_amount)).toBe(270);

      const [secondPayment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_DISCOUNT_PAYMENT_2',7,450,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await paymentAllocationService.create({
        payment_id: secondPayment.id, allocation_type: 'debt_note', debt_note_id: 14, amount: 450,
      });

      expect(await pending()).toBe(1540);
      const [finalDebt] = await runner.query('SELECT paid_amount,remaining_amount,status FROM debt_notes WHERE id=14');
      expect(Number(finalDebt.paid_amount)).toBe(900);
      expect(Number(finalDebt.remaining_amount)).toBe(0);
      expect(finalDebt.status).toBe('paid');
      const [finalMarker] = await runner.query('SELECT accumulated_amount FROM customer_reward_invoice_tracking WHERE invoice_id=1');
      expect(Number(finalMarker.accumulated_amount)).toBe(540);
    } finally {
      runner.release = originalRelease;
    }
  });

  it('phân bổ trực tiếp vào phiếu công nợ chia đúng từng hóa đơn và chỉ cộng delta tích lũy', async () => {
    await migration.up(runner);
    await seedMixedInvoice(0);
    await runner.query("INSERT INTO debt_notes (id,code,customer_id,season_id,amount,paid_amount,remaining_amount,status,source_invoices,reward_count,created_at,updated_at) VALUES (11,'DEV_REWARD_DEBT_INSTALLMENTS',7,3,1000,0,1000,'active','[1]',0,now(),now())");

    const originalRelease = runner.release.bind(runner);
    runner.release = async () => undefined;
    const paymentAllocationService = new PaymentAllocationService(
      runner.manager.getRepository(PaymentAllocation),
      { createQueryRunner: () => runner } as unknown as DataSource,
      {} as OperatingCostService,
      {} as OperatingCostCategoryService,
      service,
    );

    try {
      const [firstPayment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_DEBT_PAYMENT_1',7,400,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await paymentAllocationService.create({
        payment_id: firstPayment.id, allocation_type: 'debt_note', debt_note_id: 11, amount: 400,
      });
      expect(await pending()).toBe(1240);
      const [firstInvoice] = await runner.query('SELECT partial_payment_amount,remaining_amount,payment_status FROM sales_invoices WHERE id=1');
      expect(Number(firstInvoice.partial_payment_amount)).toBe(400);
      expect(Number(firstInvoice.remaining_amount)).toBe(600);
      expect(firstInvoice.payment_status).toBe('partial');

      const [overpayment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_DEBT_PAYMENT_OVER',7,700,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await expect(paymentAllocationService.create({
        payment_id: overpayment.id, allocation_type: 'debt_note', debt_note_id: 11, amount: 601,
      })).rejects.toThrow('Số tiền phân bổ vượt quá số tiền còn nợ');
      const [debtAfterReject] = await runner.query('SELECT paid_amount,remaining_amount,status FROM debt_notes WHERE id=11');
      const [paymentAfterReject] = await runner.query('SELECT allocated_amount FROM payments WHERE id=$1', [overpayment.id]);
      const [countAfterReject] = await runner.query('SELECT count(*)::int AS count FROM payment_allocations WHERE debt_note_id=11');
      expect(Number(debtAfterReject.paid_amount)).toBe(400);
      expect(Number(debtAfterReject.remaining_amount)).toBe(600);
      expect(Number(paymentAfterReject.allocated_amount)).toBe(0);
      expect(countAfterReject.count).toBe(1);
      expect(await pending()).toBe(1240);

      const [secondPayment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_DEBT_PAYMENT_2',7,600,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await paymentAllocationService.create({
        payment_id: secondPayment.id, allocation_type: 'debt_note', debt_note_id: 11, amount: 600,
      });
      expect(await pending()).toBe(1600);

      const [finalInvoice] = await runner.query('SELECT partial_payment_amount,remaining_amount,status,payment_status FROM sales_invoices WHERE id=1');
      expect(Number(finalInvoice.partial_payment_amount)).toBe(1000);
      expect(Number(finalInvoice.remaining_amount)).toBe(0);
      expect(finalInvoice.status).toBe('paid');
      expect(finalInvoice.payment_status).toBe('paid');
      const [finalDebt] = await runner.query('SELECT paid_amount,remaining_amount,status FROM debt_notes WHERE id=11');
      expect(Number(finalDebt.paid_amount)).toBe(1000);
      expect(Number(finalDebt.remaining_amount)).toBe(0);
      expect(finalDebt.status).toBe('paid');
      const [allocations] = await runner.query('SELECT count(*)::int AS count,sum(amount)::numeric::text AS amount,count(*) FILTER (WHERE invoice_id=1)::int AS invoice_count FROM payment_allocations WHERE debt_note_id=11');
      expect(allocations.count).toBe(2);
      expect(Number(allocations.amount)).toBe(1000);
      expect(allocations.invoice_count).toBe(2);
      const [marker] = await runner.query('SELECT accumulated_amount FROM customer_reward_invoice_tracking WHERE invoice_id=1');
      expect(Number(marker.accumulated_amount)).toBe(600);
    } finally {
      runner.release = originalRelease;
    }
  });

  it('một lần thu công nợ đi qua nhiều hóa đơn theo thứ tự và không cộng lại hóa đơn đã ghi', async () => {
    await migration.up(runner);
    await seedMixedInvoice(0);
    await runner.query(`INSERT INTO sales_invoices
      (id,code,customer_id,customer_name,season_id,status,payment_status,reward_policy_version,total_amount,discount_amount,final_amount,partial_payment_amount,remaining_amount,created_at)
      VALUES (2,'DEV_REWARD_EXCLUDED_INVOICE',7,'Fixture customer',3,'confirmed','pending',1,1000,0,1000,0,1000,now())`);
    await runner.query('INSERT INTO sales_invoice_items (id,invoice_id,product_id,quantity,base_quantity,conversion_factor,unit_price,total_price,exclude_from_reward) VALUES (13,2,2,10,10,1,100,1000,true)');
    await runner.query("INSERT INTO debt_notes (id,code,customer_id,season_id,amount,paid_amount,remaining_amount,status,source_invoices,reward_count,created_at,updated_at) VALUES (12,'DEV_REWARD_MULTI_INVOICE',7,3,2000,0,2000,'active','[1,2]',0,now(),now())");

    const originalRelease = runner.release.bind(runner);
    runner.release = async () => undefined;
    const paymentAllocationService = new PaymentAllocationService(
      runner.manager.getRepository(PaymentAllocation),
      { createQueryRunner: () => runner } as unknown as DataSource,
      {} as OperatingCostService,
      {} as OperatingCostCategoryService,
      service,
    );

    try {
      const [firstPayment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_MULTI_INVOICE_PAYMENT_1',7,1200,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await paymentAllocationService.create({
        payment_id: firstPayment.id, allocation_type: 'debt_note', debt_note_id: 12, amount: 1200,
      });
      expect(await pending()).toBe(1600);

      const billsAfterFirst = await runner.query('SELECT id,partial_payment_amount,remaining_amount,status FROM sales_invoices WHERE id IN (1,2) ORDER BY id');
      expect(billsAfterFirst.map((bill: { id: number; partial_payment_amount: string; remaining_amount: string; status: string }) => [bill.id, Number(bill.partial_payment_amount), Number(bill.remaining_amount), bill.status]))
        .toEqual([[1, 1000, 0, 'paid'], [2, 200, 800, 'confirmed']]);
      const [firstAllocations] = await runner.query('SELECT count(*)::int AS count,sum(amount)::numeric::text AS amount FROM payment_allocations WHERE debt_note_id=12');
      expect(firstAllocations.count).toBe(2);
      expect(Number(firstAllocations.amount)).toBe(1200);

      const [secondPayment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_MULTI_INVOICE_PAYMENT_2',7,800,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await paymentAllocationService.create({
        payment_id: secondPayment.id, allocation_type: 'debt_note', debt_note_id: 12, amount: 800,
      });
      expect(await pending()).toBe(1600);

      const [debt] = await runner.query('SELECT paid_amount,remaining_amount,status FROM debt_notes WHERE id=12');
      expect(Number(debt.paid_amount)).toBe(2000);
      expect(Number(debt.remaining_amount)).toBe(0);
      expect(debt.status).toBe('paid');
      const [allocationSummary] = await runner.query('SELECT count(*)::int AS count,sum(amount)::numeric::text AS amount,count(*) FILTER (WHERE invoice_id=1)::int AS first_invoice_count,count(*) FILTER (WHERE invoice_id=2)::int AS second_invoice_count FROM payment_allocations WHERE debt_note_id=12');
      expect(allocationSummary.count).toBe(3);
      expect(Number(allocationSummary.amount)).toBe(2000);
      expect(allocationSummary.first_invoice_count).toBe(1);
      expect(allocationSummary.second_invoice_count).toBe(2);
      const markers = await runner.query('SELECT invoice_id,accumulated_amount FROM customer_reward_invoice_tracking WHERE invoice_id IN (1,2) ORDER BY invoice_id');
      expect(markers.map((marker: { invoice_id: number; accumulated_amount: string }) => [marker.invoice_id, Number(marker.accumulated_amount)]))
        .toEqual([[1, 600], [2, 0]]);
    } finally {
      runner.release = originalRelease;
    }
  });

  it('API phân bổ và hoàn tác thanh toán kiểm tra quyền sales:manage và giữ đúng tích lũy', async () => {
    await migration.up(runner);
    await seedMixedInvoice(0);
    await runner.query("INSERT INTO debt_notes (id,code,customer_id,season_id,amount,paid_amount,remaining_amount,status,source_invoices,reward_count,created_at,updated_at) VALUES (13,'DEV_REWARD_HTTP_DEBT',7,3,1000,0,1000,'active','[1]',0,now(),now())");
    const originalRelease = runner.release.bind(runner);
    runner.release = async () => undefined;
    const paymentAllocationService = new PaymentAllocationService(
      runner.manager.getRepository(PaymentAllocation),
      { createQueryRunner: () => runner } as unknown as DataSource,
      {} as OperatingCostService,
      {} as OperatingCostCategoryService,
      service,
    );
    const testJwtSecret = `dev-fixture-jwt-${process.pid}-${Date.now()}`;
    const previousJwtSecret = process.env.JWT_SECRET;
    let moduleRef: TestingModule;
    try {
      process.env.JWT_SECRET = testJwtSecret;
      moduleRef = await Test.createTestingModule({
        imports: [PassportModule.register({ defaultStrategy: 'jwt' }), JwtModule.register({ secret: testJwtSecret })],
        controllers: [PaymentAllocationController, PaymentController],
        providers: [
          { provide: PaymentAllocationService, useValue: paymentAllocationService },
          {
            provide: PaymentService,
            useValue: new PaymentService(
              runner.manager.getRepository(Payment),
              runner.manager.getRepository(PaymentAllocation),
              runner.manager.getRepository(PaymentRollbackHistory),
              service,
            ),
          },
          JwtStrategy,
          {
            provide: UserService,
            useValue: {
              findOneWithPermissions: async (userId: number) => ({
                id: userId,
                status: BaseStatus.ACTIVE,
                role: {
                  code: userId === 7 ? RoleCode.SUPER_ADMIN : RoleCode.STAFF,
                  permissions: userId === 7 ? [{ code: 'sales:manage' }] : [],
                },
              }),
            },
          },
        ],
      }).compile();
    } finally {
      if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = previousJwtSecret;
    }
    const app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));

    try {
      await app.init();
      const jwtService = moduleRef.get(JwtService);
      const authorizedToken = await jwtService.signAsync({ userId: 7 });
      const insufficientPermissionToken = await jwtService.signAsync({ userId: 8 });
      const [payment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_HTTP_PAYMENT',7,400,0,CURRENT_DATE,'cash',now()) RETURNING id");
      const payload = { payment_id: payment.id, allocation_type: 'debt_note', debt_note_id: 13, amount: 400 };

      await request(app.getHttpServer()).post('/payment-allocations').send(payload).expect(401);
      await request(app.getHttpServer())
        .post('/payment-allocations')
        .set('Authorization', `Bearer ${authorizedToken}`)
        .send({ ...payload, amount: 'not-a-number' })
        .expect(400);
      expect(await pending()).toBe(1000);

      const success = await request(app.getHttpServer())
        .post('/payment-allocations')
        .set('Authorization', `Bearer ${authorizedToken}`)
        .send(payload)
        .expect(201);
      expect(success.body).toMatchObject({ payment_id: payment.id, debt_note_id: 13, amount: 400 });
      expect(await pending()).toBe(1240);
      const [invoice] = await runner.query('SELECT partial_payment_amount,remaining_amount FROM sales_invoices WHERE id=1');
      expect(Number(invoice.partial_payment_amount)).toBe(400);
      expect(Number(invoice.remaining_amount)).toBe(600);

      const [overPayment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_HTTP_OVER',7,700,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await request(app.getHttpServer())
        .post('/payment-allocations')
        .set('Authorization', `Bearer ${authorizedToken}`)
        .send({ ...payload, payment_id: overPayment.id, amount: 601 })
        .expect(400);
      const [unchangedDebt] = await runner.query('SELECT paid_amount,remaining_amount FROM debt_notes WHERE id=13');
      const [unchangedPayment] = await runner.query('SELECT allocated_amount FROM payments WHERE id=$1', [overPayment.id]);
      const [allocationsAfterReject] = await runner.query('SELECT count(*)::int AS count FROM payment_allocations WHERE debt_note_id=13');
      expect(Number(unchangedDebt.paid_amount)).toBe(400);
      expect(Number(unchangedDebt.remaining_amount)).toBe(600);
      expect(Number(unchangedPayment.allocated_amount)).toBe(0);
      expect(allocationsAfterReject.count).toBe(1);
      expect(await pending()).toBe(1240);

      const [deniedPayment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_HTTP_DENIED',7,100,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await request(app.getHttpServer())
        .post('/payment-allocations')
        .set('Authorization', `Bearer ${insufficientPermissionToken}`)
        .send({ ...payload, payment_id: deniedPayment.id, amount: 100 })
        .expect(403);
      const [summary] = await runner.query('SELECT count(*)::int AS count,sum(amount)::numeric::text AS amount FROM payment_allocations WHERE debt_note_id=13');
      expect(summary.count).toBe(1);
      expect(Number(summary.amount)).toBe(400);
      expect(await pending()).toBe(1240);

      const [invoicePayment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_HTTP_ROLLBACK',7,200,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await request(app.getHttpServer())
        .post('/payment-allocations')
        .set('Authorization', `Bearer ${authorizedToken}`)
        .send({ payment_id: invoicePayment.id, allocation_type: 'invoice', invoice_id: 1, amount: 200 })
        .expect(201);
      expect(await pending()).toBe(1360);

      await request(app.getHttpServer()).post(`/payments/${invoicePayment.id}/rollback`).expect(401);
      await request(app.getHttpServer())
        .post(`/payments/${invoicePayment.id}/rollback`)
        .set('Authorization', `Bearer ${insufficientPermissionToken}`)
        .expect(403);
      expect(await pending()).toBe(1360);

      const connection = runner.manager.connection;
      const rollbackQueryRunnerSpy = jest.spyOn(connection, 'createQueryRunner').mockReturnValue(runner);
      try {
        await request(app.getHttpServer())
          .post(`/payments/${invoicePayment.id}/rollback`)
          .set('Authorization', `Bearer ${authorizedToken}`)
          .send({ reason: 'Kiểm thử hoàn tác phiếu thu qua API trên DEV' })
          .expect(201);
      } finally {
        rollbackQueryRunnerSpy.mockRestore();
      }
      expect(await pending()).toBe(1240);
      const [invoiceAfterRollback] = await runner.query('SELECT partial_payment_amount,remaining_amount,payment_status FROM sales_invoices WHERE id=1');
      expect(Number(invoiceAfterRollback.partial_payment_amount)).toBe(400);
      expect(Number(invoiceAfterRollback.remaining_amount)).toBe(600);
      expect(invoiceAfterRollback.payment_status).toBe('partial');
      const [remainingInvoiceAllocation] = await runner.query('SELECT count(*)::int AS count FROM payment_allocations WHERE payment_id=$1', [invoicePayment.id]);
      expect(remainingInvoiceAllocation.count).toBe(0);

      await runner.query(`INSERT INTO sales_invoices
        (id,code,customer_id,customer_name,season_id,status,payment_status,reward_policy_version,total_amount,discount_amount,final_amount,partial_payment_amount,remaining_amount,created_at)
        VALUES (3,'DEV_REWARD_HTTP_EXCLUDED',7,'Fixture customer',NULL,'confirmed','pending',1,1000,0,1000,0,1000,now())`);
      await runner.query('INSERT INTO sales_invoice_items (id,invoice_id,product_id,quantity,base_quantity,conversion_factor,unit_price,total_price) VALUES (14,3,2,10,10,1,100,1000)');
      const excludedInvoice = await runner.manager.findOneOrFail(SalesInvoice, { where: { id: 3 } });
      await service.snapshotInvoiceRewardPolicy(runner.manager, excludedInvoice);
      const [excludedPayment] = await runner.query("INSERT INTO payments (code,customer_id,amount,allocated_amount,payment_date,payment_method,created_at) VALUES ('DEV_REWARD_HTTP_EXCLUDED',7,200,0,CURRENT_DATE,'cash',now()) RETURNING id");
      await request(app.getHttpServer())
        .post('/payment-allocations')
        .set('Authorization', `Bearer ${authorizedToken}`)
        .send({ payment_id: excludedPayment.id, allocation_type: 'invoice', invoice_id: 3, amount: 200 })
        .expect(201);
      expect(await pending()).toBe(1240);
      const [excludedMarker] = await runner.query('SELECT accumulated_amount FROM customer_reward_invoice_tracking WHERE invoice_id=3');
      expect(Number(excludedMarker.accumulated_amount)).toBe(0);

      const excludedRollbackSpy = jest.spyOn(connection, 'createQueryRunner').mockReturnValue(runner);
      try {
        await request(app.getHttpServer())
          .post(`/payments/${excludedPayment.id}/rollback`)
          .set('Authorization', `Bearer ${authorizedToken}`)
          .send({ reason: 'Kiểm thử hoàn tác hóa đơn không tính tích lũy trên DEV' })
          .expect(201);
      } finally {
        excludedRollbackSpy.mockRestore();
      }
      expect(await pending()).toBe(1240);
      const [excludedInvoiceAfterRollback] = await runner.query('SELECT partial_payment_amount,remaining_amount,payment_status FROM sales_invoices WHERE id=3');
      expect(Number(excludedInvoiceAfterRollback.partial_payment_amount)).toBe(0);
      expect(Number(excludedInvoiceAfterRollback.remaining_amount)).toBe(1000);
      expect(excludedInvoiceAfterRollback.payment_status).toBe('pending');
      const [excludedPaymentAfterRollback] = await runner.query('SELECT count(*)::int AS count FROM payments WHERE id=$1', [excludedPayment.id]);
      expect(excludedPaymentAfterRollback.count).toBe(0);
    } finally {
      await app.close();
      runner.release = originalRelease;
    }
  });

  it('tạo hóa đơn thật, chụp cờ loại tích lũy theo sản phẩm và chỉ cộng phần đủ điều kiện sau giảm giá', async () => {
    await migration.up(runner);
    await runner.query('ALTER TABLE sales_invoices ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (START WITH 2000)');
    await runner.query('ALTER TABLE sales_invoice_items ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (START WITH 3000)');
    await runner.query('INSERT INTO products (id,exclude_from_reward) VALUES (101,false),(102,true)');

    const originalRelease = runner.release.bind(runner);
    runner.release = async () => undefined;
    const createQueryRunnerSpy = jest.spyOn(runner.manager.connection, 'createQueryRunner').mockReturnValue(runner);
    const originalFindOne = runner.manager.findOne.bind(runner.manager);
    const productLookupSpy = jest.spyOn(runner.manager, 'findOne').mockImplementation(async (entity: any, options: any) => {
      if (entity === Product && options?.relations?.includes('unit')) {
        const id = Number(options.where.id);
        return {
          id,
          name: `Fixture ${id}`,
          trade_name: `Fixture ${id}`,
          unit_id: null,
          unit: { name: 'Cái' },
          unit_conversions: [],
          costing_method: 'fixed',
          average_cost_price: '10',
          tax_selling_price: '0',
          exclude_from_reward: id === 102,
        } as any;
      }
      return originalFindOne(entity, options) as any;
    });

    const sales = Object.create(SalesService.prototype) as SalesService;
    Object.assign(sales, {
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
      salesInvoiceRepository: { manager: { connection: runner.manager.connection } },
      dataSource: runner.manager.connection,
      customerRewardService: service,
      promotionCampaignService: { processInvoiceAccrual: jest.fn().mockResolvedValue(undefined) },
      inventoryService: { syncSupplierSettlementForPostedInvoice: jest.fn().mockResolvedValue(undefined) },
    });
    jest.spyOn(sales as any, 'assertInvoiceProductMixingAllowed').mockResolvedValue(undefined);
    jest.spyOn(sales as any, 'postInvoiceFinancialEntries').mockResolvedValue(undefined);
    jest.spyOn(sales as any, 'handleInventoryDeduction').mockResolvedValue(true);
    jest.spyOn(sales as any, 'handleInvoiceGiftStockOut').mockResolvedValue(undefined);
    jest.spyOn(sales as any, 'syncPostedInvoiceCostSnapshot').mockResolvedValue(undefined);
    jest.spyOn(sales, 'findOne').mockResolvedValue({} as SalesInvoice);

    try {
      await sales.create({
        invoice_code: 'DEV_REWARD_SALES_CREATE',
        status: 'confirmed' as any,
        customer_id: 7,
        customer_name: 'Fixture customer',
        season_id: 3,
        total_amount: 1000,
        discount_amount: 0,
        final_amount: 1000,
        payment_method: 'cash',
        partial_payment_amount: 500,
        items: [
          { product_id: 101, quantity: 10, unit_price: 70, discount_amount: 100 },
          { product_id: 102, quantity: 10, unit_price: 40, discount_amount: 0 },
        ],
      } as any, 1);

      const [invoice] = await runner.query('SELECT id,reward_policy_version,partial_payment_amount,final_amount FROM sales_invoices WHERE code=$1', ['DEV_REWARD_SALES_CREATE']);
      const items = await runner.query('SELECT product_id,total_price,exclude_from_reward FROM sales_invoice_items WHERE invoice_id=$1 ORDER BY product_id', [invoice.id]);
      const [marker] = await runner.query('SELECT accumulated_amount FROM customer_reward_invoice_tracking WHERE invoice_id=$1', [invoice.id]);
      expect(Number(invoice.reward_policy_version)).toBe(1);
      expect(Number(invoice.partial_payment_amount)).toBe(500);
      expect(items.map((item: any) => [Number(item.product_id), Number(item.total_price), item.exclude_from_reward])).toEqual([
        [101, 600, false],
        [102, 400, true],
      ]);
      expect(Number(marker.accumulated_amount)).toBe(300);
      expect(await pending()).toBe(1300);
    } finally {
      productLookupSpy.mockRestore();
      createQueryRunnerSpy.mockRestore();
      runner.release = originalRelease;
    }
  });
});
