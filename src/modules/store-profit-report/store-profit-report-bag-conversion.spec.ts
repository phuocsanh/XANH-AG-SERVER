import { StoreProfitReportService } from './store-profit-report.service';

/** Kết quả helper trả về: map product_id -> hệ số quy đổi Bao */
type BagConversionResult = Map<number, { unit_name: string; factor: number }>;

/** Kiểu rút gọn để truy cập helper private trong unit test */
interface ServiceTestDouble {
  salesInvoiceRepository: unknown;
  loadBagConversions(productIds: number[]): Promise<BagConversionResult>;
}

/**
 * Kiểm thử helper xác định hệ số quy đổi Bao cho bảng "Danh mục sản phẩm hiệu quả".
 * Chỉ sản phẩm thực sự khai báo đơn vị Bao (hệ số > 1) mới được quy đổi,
 * sản phẩm bán theo chai/gói/hộp phải giữ nguyên đơn vị cơ sở.
 */
describe('StoreProfitReportService - loadBagConversions', () => {
  // Tạo service với repository quy đổi đơn vị đã mock
  function createService(conversions: unknown[]) {
    const find = jest.fn().mockResolvedValue(conversions);
    const getRepository = jest.fn().mockReturnValue({ find });
    const service = new StoreProfitReportService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ) as unknown as ServiceTestDouble;
    service.salesInvoiceRepository = { manager: { getRepository } };
    return { service, find };
  }

  it('chỉ quy đổi sản phẩm có đơn vị Bao, bỏ qua sản phẩm bán theo chai', async () => {
    const { service } = createService([
      {
        product_id: 1,
        unit_name: 'Chai',
        conversion_factor: 1,
        is_base_unit: true,
        is_sales_unit: true,
        unit: { name: 'Chai' },
      },
      {
        product_id: 2,
        unit_name: 'Bao',
        conversion_factor: 50,
        is_base_unit: false,
        is_sales_unit: true,
        unit: { name: 'Bao' },
      },
    ]);

    const result = await service.loadBagConversions([1, 2]);

    expect(result.has(1)).toBe(false);
    expect(result.get(2)).toEqual({ unit_name: 'Bao', factor: 50 });
  });

  it('bỏ qua đơn vị Bao có hệ số 1 (trùng đơn vị cơ sở)', async () => {
    const { service } = createService([
      {
        product_id: 3,
        unit_name: 'Bao',
        conversion_factor: 1,
        is_base_unit: true,
        is_sales_unit: true,
        unit: { name: 'Bao' },
      },
    ]);

    const result = await service.loadBagConversions([3]);

    expect(result.size).toBe(0);
  });

  it('ưu tiên đơn vị Bao dùng để bán hàng khi sản phẩm khai nhiều đơn vị Bao', async () => {
    const { service } = createService([
      {
        product_id: 4,
        unit_name: 'Bao 100kg',
        conversion_factor: 100,
        is_base_unit: false,
        is_sales_unit: false,
        unit: { name: 'Bao 100kg' },
      },
      {
        product_id: 4,
        unit_name: 'Bao',
        conversion_factor: 50,
        is_base_unit: false,
        is_sales_unit: true,
        unit: { name: 'Bao' },
      },
    ]);

    const result = await service.loadBagConversions([4]);

    expect(result.get(4)).toEqual({ unit_name: 'Bao', factor: 50 });
  });

  it('không truy vấn database khi không có sản phẩm nào', async () => {
    const { service, find } = createService([]);

    const result = await service.loadBagConversions([]);

    expect(find).not.toHaveBeenCalled();
    expect(result.size).toBe(0);
  });
});

/** Kiểu rút gọn để truy cập helper quy đổi private trong unit test */
interface ConversionTestDouble {
  resolveItemConversion(params: {
    netQuantity: number;
    unitPrice: number;
    saleFactor: number;
    otherUnitName?: string | undefined;
    otherUnitFactor?: number | undefined;
    baseUnitName?: string | undefined;
    bagConversion?: { unit_name: string; factor: number } | undefined;
  }): {
    converted_unit_name: string;
    converted_quantity: number;
    converted_unit_price: number;
  } | undefined;
}

/**
 * Kiểm thử logic quy đổi đơn vị hiển thị ở tab chi tiết hóa đơn:
 * chỉ quy đổi khi sản phẩm/dòng hàng thực sự khai báo đơn vị Bao.
 */
describe('StoreProfitReportService - resolveItemConversion', () => {
  const service = new StoreProfitReportService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  ) as unknown as ConversionTestDouble;

  it('quy đổi Kg sang Bao theo cấu hình sản phẩm khi snapshot thiếu tên đơn vị', () => {
    const result = service.resolveItemConversion({
      netQuantity: 150,
      unitPrice: 10000,
      saleFactor: 1,
      otherUnitName: '',
      otherUnitFactor: 25,
      baseUnitName: 'Kg',
      bagConversion: { unit_name: 'Bao', factor: 25 },
    });

    expect(result).toEqual({
      converted_unit_name: 'Bao',
      converted_quantity: 6,
      converted_unit_price: 250000,
    });
  });

  it('không quy đổi sản phẩm bán theo chai (hệ số 1, không có đơn vị Bao)', () => {
    const result = service.resolveItemConversion({
      netQuantity: 2,
      unitPrice: 120000,
      saleFactor: 1,
      otherUnitName: '',
      otherUnitFactor: 1,
      baseUnitName: 'Chai',
    });

    expect(result).toBeUndefined();
  });

  it('ưu tiên tên đơn vị snapshot, bỏ quy đổi khi snapshot trống và sản phẩm không khai báo Bao', () => {
    const result = service.resolveItemConversion({
      netQuantity: 10,
      unitPrice: 50000,
      saleFactor: 1,
      otherUnitName: 'Gói',
      otherUnitFactor: 10,
      baseUnitName: 'Kg',
    });

    expect(result).toEqual({
      converted_unit_name: 'Gói',
      converted_quantity: 1,
      converted_unit_price: 500000,
    });

    const withoutSnapshotName = service.resolveItemConversion({
      netQuantity: 10,
      unitPrice: 50000,
      saleFactor: 1,
      otherUnitName: '',
      otherUnitFactor: 10,
      baseUnitName: 'Kg',
    });

    expect(withoutSnapshotName).toBeUndefined();
  });

  it('quy đổi ngược về đơn vị cơ sở khi bán theo Bao', () => {
    const result = service.resolveItemConversion({
      netQuantity: 2,
      unitPrice: 600000,
      saleFactor: 50,
      otherUnitName: '',
      otherUnitFactor: 1,
      baseUnitName: 'Kg',
      bagConversion: { unit_name: 'Bao', factor: 50 },
    });

    expect(result).toEqual({
      converted_unit_name: 'Kg',
      converted_quantity: 100,
      converted_unit_price: 12000,
    });
  });
});
