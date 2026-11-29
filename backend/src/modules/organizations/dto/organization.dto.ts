import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsEnum,
  IsArray,
  IsNumber,
  IsBoolean,
  IsObject,
  IsUrl,
  MaxLength,
  MinLength,
  Min,
  Max,
} from 'class-validator';
import { PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  OrganizationRole,
} from '../schemas/organization-membership.schema';
import {
  OrganizationType as SchemaOrgType,
  OrganizationVisibility as SchemaOrgVisibility,
  BusinessStatus as SchemaBusinessStatus,
} from '../schemas/organization.schema';
import {
  emptyOrNullToUndefined,
  emptyStringToUndefined,
} from '../../../common/utils/url-validation.util';

export class CreateOrganizationDto {
  @IsString()
  @IsNotEmpty({ message: 'Business name is required.' })
  @MaxLength(150)
  name!: string;

  @IsOptional()
  @IsEnum(SchemaOrgType)
  type?: SchemaOrgType;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  logo?: string;

  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { message: 'Website must be a valid http(s) URL.' },
  )
  @MaxLength(500)
  website?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  industry?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  infrastructureSpecializations?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  businessEmail?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  businessPhone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  state?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  officeLocation?: string;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  location?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  companySize?: string;

  @Transform(emptyOrNullToUndefined)
  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  foundedYear?: number | null;

  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { message: 'LinkedIn URL must be a valid http(s) URL.' },
  )
  @MaxLength(500)
  linkedin?: string;

  @IsOptional()
  @IsObject()
  socialLinks?: Record<string, string>;

  @IsOptional()
  @IsEnum(SchemaBusinessStatus)
  status?: SchemaBusinessStatus;
}

export class UpdateOrganizationDto extends PartialType(CreateOrganizationDto) {
  @IsOptional()
  @IsEnum(SchemaOrgVisibility)
  visibility?: SchemaOrgVisibility;
}

export class QueryOrganizationsDto {
  @IsOptional()
  @IsString()
  @MaxLength(150)
  q?: string;

  @IsOptional()
  @IsEnum(SchemaOrgType)
  type?: SchemaOrgType;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  industry?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  specialization?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  location?: string;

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

export class AdminBusinessQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  q?: string;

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

export class RejectOrSuspendOrganizationDto {
  @IsString()
  @IsNotEmpty({ message: 'Reason is required.' })
  @MaxLength(1000)
  reason!: string;
}

export class UpdateNotificationPreferencesDto {
  @IsBoolean()
  notificationsEnabled!: boolean;
}

export class AddOrganizationMemberDto {
  @IsString()
  @IsNotEmpty()
  targetUserId!: string;

  @IsOptional()
  @IsEnum(OrganizationRole)
  role?: OrganizationRole;
}
