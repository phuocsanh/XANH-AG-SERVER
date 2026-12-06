import { EntityManager } from 'typeorm';
import { CustomerRewardHistory } from '../../entities/customer-reward-history.entity';
import { CustomerRewardInvoiceTracking } from '../../entities/customer-reward-invoice-tracking.entity';
import { CustomerRewardResetHistory } from '../../entities/customer-reward-reset-history.entity';
import { CustomerRewardTracking } from '../../entities/customer-reward-tracking.entity';
import { Product } from '../../entities/products.entity';
import { SalesInvoiceItem } from '../../entities/sales-invoice-items.entity';
import { SalesInvoice, SalesInvoiceStatus } from '../../entities/sales-invoices.entity';
import { CustomerRewardService } from './customer-reward.service';

function setup(options?: { withTracking?: boolean; withGift?: boolean; pending?: number }) {
  const invoice = Object.assign(new SalesInvoice(), {
    id: 1,
    code: 'HD-TEST-1',
    customer_id: 10,
    customer_name: 'Khách kiểm thử',
    sale_date: new Date('2026-11-20T10:00:00.000Z'),
    created_at: new Date('2026-11-20T10:00:00.000Z'),
    season_id: 48,
    status: SalesInvoiceStatus.PAID,
    reward_policy_version: 1,
    final_amount: 1000,
    partial_payment_amount: 1000,
  });
  const product = Object.assign(new Product(), {
    id: 1,
    name: 'Sản phẩm kiểm thử',
    trade_name: 'Sản phẩm kiểm thử',
    exclude_from_reward: true,
  });
  const items = [
    Object.assign(new SalesInvoiceItem(), {
      id: 11,
      invoice_id: 1,
      product_id: 1,
      quantity: 1,
      base_quantity: 1,
      total_price: 600,
      exclude_from_reward: false,
    }),
    Object.assign(new SalesInvoiceItem(), {
      id: 12,
      invoice_id: 1,
      product_id: 2,
      quantity: 1,
      base_quantity: 1,
      total_price: 400,
      exclude_from_reward: true,
    }),
  ];
  const invoiceTracking = options?.withTracking === false
    ? []
    : [Object.assign(new CustomerRewardInvoiceTracking(), {
        invoice_id: 1,
        customer_id: 10,
        accumulated_amount: 600,
      })];
  const customerTracking = Object.assign(new CustomerRewardTracking(), {
    customer_id: 10,
    pending_amount: options?.pending ?? 800,
    total_accumulated: 800,
  });
  const rewardHistory = options?.withGift
    ? [Object.assign(new CustomerRewardHistory(), {
        customer_id: 10,
        reward_date: new Date('2026-11-21T10:00:00.000Z'),
        delivered_date: new Date('2026-11-21T10:00:00.000Z'),
        gift_status: 'delivered',
      })]
    : [];
  const manager = {
    findOne: jest.fn(async (entity: unknown) => entity === Product ? product : null),
    find: jest.fn(async (entity: unknown) => {
      if (entity === CustomerRewardInvoiceTracking) return invoiceTracking;
      if (entity === CustomerRewardTracking) return [customerTracking];
      if (entity === SalesInvoiceItem) return items;
      return [];
    }),
    createQueryBuilder: jest.fn((entity: unknown) => {
      const builder = {
        innerJoin: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        distinct: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn(async () => {
          if (entity === SalesInvoice) return [invoice];
          if (entity === CustomerRewardHistory) return rewardHistory;
          if (entity === CustomerRewardResetHistory) return [];
          return [];
        }),
      };
      return builder;
    }),
  } as unknown as EntityManager;
  const service = Object.assign(Object.create(CustomerRewardService.prototype), {
    rewardTrackingRepository: { manager },
  }) as CustomerRewardService;
  return { service, manager };
}

describe('Xem trước đồng bộ chính sách tích lũy theo sản phẩm', () => {
  const dto = {
    product_id: 1,
    exclude_from_reward: true,
    invoice_ids: [1],
  };

  it('tính delta theo snapshot và tổng hợp số dư khách hàng', async () => {
    const { service } = setup();
    const preview = await service.previewProductExclusionSync(dto);

    expect(preview.rows).toHaveLength(1);
    expect(preview.rows[0]?.product_line_value).toBe(600);
    expect(preview.rows[0]?.accumulated_before).toBe(600);
    expect(preview.rows[0]?.accumulated_after).toBe(0);
    expect(preview.rows[0]?.delta).toBe(-600);
    expect(preview.customers[0]?.pending_after).toBe(200);
    expect(preview.blockers).toHaveLength(0);
    expect(preview.preview_signature).toHaveLength(64);
  });

  it('chặn nếu delta làm số dư tích lũy hiện tại âm', async () => {
    const { service } = setup({ pending: 500 });
    const preview = await service.previewProductExclusionSync(dto);

    expect(preview.customers[0]?.pending_after).toBe(-100);
    expect(preview.blockers).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'negative_reward_balance' }),
    ]));
  });

  it('chặn khi khách đã nhận quà sau ngày hóa đơn', async () => {
    const { service } = setup({ withGift: true });
    const preview = await service.previewProductExclusionSync(dto);

    expect(preview.blockers).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'reward_gift_after_invoice' }),
    ]));
  });

  it('chặn hóa đơn thiếu sổ theo dõi thay vì tự tạo mốc 0', async () => {
    const { service } = setup({ withTracking: false });
    const preview = await service.previewProductExclusionSync(dto);

    expect(preview.blockers).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'tracking_missing' }),
    ]));
    expect(preview.rows).toHaveLength(0);
  });
});
