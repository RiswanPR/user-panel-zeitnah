import {
  IsEnum,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ReportTargetType } from '../schemas/report.schema';

export class BlockUserDto {
  @IsMongoId()
  @IsNotEmpty()
  targetUserId!: string;
}

export class CreateReportDto {
  @IsEnum(ReportTargetType)
  @IsNotEmpty()
  targetType!: ReportTargetType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  targetId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  details?: string;
}
