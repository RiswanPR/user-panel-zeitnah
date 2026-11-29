import { IsNumber, IsObject, IsOptional, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class RetryMediaJobDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(3600)
  trimStart?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(3600)
  trimEnd?: number;

  @IsOptional()
  @IsObject()
  audioConfig?: Record<string, any>;

  @IsOptional()
  @IsObject()
  editorConfig?: Record<string, any>;
}
