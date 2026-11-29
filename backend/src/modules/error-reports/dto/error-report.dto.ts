import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreateErrorReportDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  source?: string;

  @IsOptional()
  @IsBoolean()
  isSilent?: boolean;

  @IsOptional()
  @IsObject()
  browser?: Record<string, any>;

  @IsOptional()
  @IsObject()
  network?: Record<string, any>;

  @IsOptional()
  @IsObject()
  application?: Record<string, any>;

  @IsOptional()
  @IsObject()
  authentication?: Record<string, any>;

  @IsOptional()
  @IsObject()
  device?: Record<string, any>;

  @IsOptional()
  @IsObject()
  performance?: Record<string, any>;

  @IsOptional()
  @IsObject()
  error?: Record<string, any>;

  @IsOptional()
  @IsObject()
  video?: Record<string, any>;

  @IsOptional()
  @IsObject()
  feedback?: Record<string, any>;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  screenshotUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(700000)
  screenshotBase64?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  correlationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  feature?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  message?: string;
}

export enum ErrorReportStatus {
  NEW = 'new',
  INVESTIGATING = 'investigating',
  RESOLVED = 'resolved',
  IGNORED = 'ignored',
}

export enum ErrorReportPriority {
  LOW = 'low',
  MEDIUM = 'medium',
  HIGH = 'high',
  CRITICAL = 'critical',
}

export class UpdateErrorReportDto {
  @IsOptional()
  @IsEnum(ErrorReportStatus)
  status?: ErrorReportStatus;

  @IsOptional()
  @IsEnum(ErrorReportPriority)
  priority?: ErrorReportPriority;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  adminNotes?: string;
}

export class QueryErrorReportsDto {
  @IsOptional()
  @IsEnum(ErrorReportStatus)
  status?: ErrorReportStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
