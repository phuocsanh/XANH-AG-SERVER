import { IsOptional, IsString, IsNumber } from 'class-validator';

export class SearchRewardDto {
  @IsOptional()
  @IsNumber()
  page?: number;

  @IsOptional()
  @IsNumber()
  limit?: number;

  @IsOptional()
  @IsString()
  customer_name?: string;

  @IsOptional()
  @IsString()
  customer_phone?: string;

  @IsOptional()
  @IsString()
  reward_type?: string;

  /** Lọc theo mùa vụ đóng góp vào phần quà tặng */
  @IsOptional()
  @IsNumber()
  season_id?: number;
}
