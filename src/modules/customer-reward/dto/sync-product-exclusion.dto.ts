import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Min,
} from 'class-validator';

/** Bộ lọc và chính sách đích cho thao tác đồng bộ cờ tích lũy theo sản phẩm. */
export class SyncProductExclusionDto {
  @IsInt()
  @Min(1)
  product_id!: number;

  @IsBoolean()
  exclude_from_reward!: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  season_id?: number;

  @IsOptional()
  @IsDateString()
  from_date?: string;

  @IsOptional()
  @IsDateString()
  to_date?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  @Min(1, { each: true })
  invoice_ids?: number[];
}

/** Yêu cầu Apply kèm lý do và chữ ký preview để phát hiện dữ liệu đã đổi. */
export class ApplyProductExclusionSyncDto extends SyncProductExclusionDto {
  @IsString()
  @Length(5, 500)
  reason!: string;

  @IsString()
  @Length(64, 64)
  preview_signature!: string;
}
