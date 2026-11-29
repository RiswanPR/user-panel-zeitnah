import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsEnum,
  IsArray,
  IsNumber,
  IsUrl,
  MaxLength,
  Min,
  Max,
} from 'class-validator';
import { PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  OpportunityType,
  ExperienceLevel,
  OpportunityStatus,
  OpportunityVisibility,
} from '../schemas/opportunity.schema';
import { JobApplicationStatus } from '../schemas/job-application.schema';
import {
  emptyOrNullToUndefined,
  emptyStringToUndefined,
} from '../../../common/utils/url-validation.util';

export class CreateOpportunityDto {
  @IsString()
  @IsNotEmpty()
  organizationId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  description?: string;

  @IsOptional()
  @IsEnum(OpportunityType)
  type?: OpportunityType;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  jobType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  employmentType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  discipline?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  specialization?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  infrastructureSector?: string;

  @Transform(emptyOrNullToUndefined)
  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  minYearsExperience?: number;

  @Transform(emptyOrNullToUndefined)
  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  maxYearsExperience?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  requiredSkills?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  preferredSkills?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  requiredSoftware?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  preferredSoftware?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  requiredEducation?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  preferredEducation?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  requiredCertifications?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  preferredCertifications?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  skills?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  location?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  workMode?: string;

  @IsOptional()
  @IsEnum(ExperienceLevel)
  experienceLevel?: ExperienceLevel;

  @Transform(emptyOrNullToUndefined)
  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  salaryMin?: number | null;

  @Transform(emptyOrNullToUndefined)
  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  salaryMax?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(15)
  currency?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  responsibilities?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  requirements?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  benefits?: string;

  @Transform(emptyOrNullToUndefined)
  @IsOptional()
  applicationDeadline?: string | Date | null;

  @IsOptional()
  @IsEnum(OpportunityVisibility)
  visibility?: OpportunityVisibility;

  @IsOptional()
  @IsEnum(OpportunityStatus)
  status?: OpportunityStatus;

  @Transform(emptyOrNullToUndefined)
  @IsOptional()
  expiresAt?: string | Date | null;
}

export class UpdateOpportunityDto extends PartialType(CreateOpportunityDto) {}

export class QueryOpportunitiesDto {
  @IsOptional()
  @IsString()
  @MaxLength(150)
  q?: string;

  @IsOptional()
  @IsEnum(OpportunityType)
  type?: OpportunityType;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  jobType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  workMode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  discipline?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  sector?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  software?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  skill?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  location?: string;

  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  minExp?: number;

  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  maxExp?: number;

  @IsOptional()
  @IsEnum(ExperienceLevel)
  experienceLevel?: ExperienceLevel;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  organizationId?: string;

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

export class ApplyJobDto {
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { message: 'Resume URL must be a valid http(s) URL.' },
  )
  @MaxLength(2048)
  resumeUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  coverNote?: string;
}

export class UpdateApplicationStatusDto {
  @IsEnum(JobApplicationStatus, {
    message: 'Invalid job application status.',
  })
  status!: JobApplicationStatus;
}
