import { IsNumber, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

export class LogClientErrorDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  message?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  correlationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  apiUrl?: string;

  @IsOptional()
  @IsNumber()
  httpStatus?: number;

  @IsOptional()
  @IsObject()
  responseBody?: Record<string, any>;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  stack?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  email?: string;
}
