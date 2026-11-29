import {
  IsString,
  IsOptional,
  IsEnum,
  MaxLength,
  IsUrl,
  IsNumber,
  IsBoolean,
  Min,
  Max,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { emptyStringToUndefined } from '../../../common/utils/url-validation.util';

export class CreateDiscussionDto {
  @IsString()
  @MaxLength(200)
  title: string;

  @IsString()
  @MaxLength(10000)
  body: string;

  @IsOptional()
  @IsEnum(['question', 'discussion', 'project', 'resource', 'study_help'])
  type?: string;
}

export class CreateReplyDto {
  @IsString()
  @MaxLength(5000)
  body: string;
}

export class CreateSpaceAnnouncementDto {
  @IsString()
  @MaxLength(200)
  title: string;

  @IsString()
  @MaxLength(10000)
  content: string;

  @IsOptional()
  pinned?: boolean;
}

export class CreateResourceDto {
  @IsString()
  @MaxLength(200)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsOptional()
  @IsEnum(['course', 'document', 'link'])
  type?: string;

  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { message: 'Resource URL must be a valid http(s) URL.' },
  )
  @MaxLength(2048)
  url?: string;

  @IsOptional()
  @IsString()
  targetId?: string;
}

export class QuerySpacesDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  filter?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  q?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  category?: string;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Type(() => Number)
  page?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  limit?: number;
}

export class QueryDiscussionsDto {
  @IsOptional()
  @IsEnum(['question', 'discussion', 'project', 'resource', 'study_help'])
  type?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  q?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  sort?: string;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Type(() => Number)
  page?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  limit?: number;
}

export class QueryRepliesDto {
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Type(() => Number)
  page?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  limit?: number;
}

export class QuerySpaceMembersDto {
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Type(() => Number)
  page?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  limit?: number;
}
