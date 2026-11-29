import {
  IsOptional,
  IsString,
  IsNotEmpty,
  IsArray,
  IsNumber,
  MaxLength,
  ArrayMaxSize,
  IsBoolean,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class AssignUserRoleDto {
  @IsString({ message: 'role must be a string.' })
  @IsNotEmpty({ message: 'role is required.' })
  @MaxLength(50, { message: 'role must not exceed 50 characters.' })
  role!: string;
}

export class MentorshipPreferencesDto {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  topics?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  expertise?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  bio?: string;

  @IsOptional()
  @IsBoolean()
  available?: boolean;

  @IsOptional()
  @IsBoolean()
  isAvailableForMentorship?: boolean;

  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  maxMentees?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  availabilityNotes?: string;
}

export class RecruiterContextDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  organizationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  companyName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  currentPosition?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  specializations?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  hiringInterests?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  opportunityTypes?: string[];
}

export class EducatorContextDto {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  subjects?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  expertise?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(150)
  institution?: string;
}

export class StructuredSkillsDto {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  technicalSkills?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  softwareSkills?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  industrySkills?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  professionalSkills?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  technical?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  software?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  industry?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  professional?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  softwareTools?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  technicalCalculations?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  industryStandards?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  professionalLeadership?: string[];
}

export class ExpectedSalaryRangeDto {
  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  min?: number;

  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  max?: number;

  @IsOptional()
  @IsString()
  @MaxLength(15)
  currency?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  period?: string;
}

export class LegacyExpectedSalaryDto {
  @IsOptional()
  min?: number | string;

  @IsOptional()
  max?: number | string;

  @IsOptional()
  @IsString()
  @MaxLength(15)
  currency?: string;
}

export class CareerPreferencesDto {
  @IsOptional()
  @IsBoolean()
  openToOpportunities?: boolean;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  preferredRoles?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  preferredSectors?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  preferredLocations?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(50)
  preferredWorkMode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  preferredEmploymentType?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => ExpectedSalaryRangeDto)
  expectedSalaryRange?: ExpectedSalaryRangeDto;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  availability?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  recruiterDiscovery?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  targetRoles?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  preferredInfrastructureSectors?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  workModes?: string[];

  @IsOptional()
  @IsBoolean()
  activelyLooking?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  noticePeriod?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => LegacyExpectedSalaryDto)
  expectedSalary?: LegacyExpectedSalaryDto;

  @IsOptional()
  expectedContractRate?: any;

  @IsOptional()
  @IsBoolean()
  openToRelocation?: boolean;

  @IsOptional()
  @IsBoolean()
  visaSponsorshipRequired?: boolean;
}

export class PrivacySettingsDto {
  @IsOptional()
  @IsString()
  @MaxLength(30)
  experience?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  education?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  projects?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  certifications?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  careerPreferences?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  contactInfo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  messaging?: string;

  @IsOptional()
  @IsBoolean()
  readReceipts?: boolean;

  @IsOptional()
  @IsBoolean()
  onlinePresence?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  experienceVisibility?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  educationVisibility?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  projectsVisibility?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  certificationsVisibility?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  careerPreferencesVisibility?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  contactInfoVisibility?: string;

  @IsOptional()
  @IsBoolean()
  hideSalaryPreferences?: boolean;

  @IsOptional()
  @IsBoolean()
  hideContactInfoFromPublic?: boolean;

  @IsOptional()
  @IsBoolean()
  showEmailToConnectionsOnly?: boolean;

  @IsOptional()
  @IsBoolean()
  showPhoneToConnectionsOnly?: boolean;

  @IsOptional()
  @IsBoolean()
  allowRecommendationRequests?: boolean;

  @IsOptional()
  @IsBoolean()
  showExactLocationToPublic?: boolean;
}

export class UpdateProfessionalIdentityDto {
  @IsString({ message: 'departmentId must be a string.' })
  @MaxLength(100, { message: 'departmentId must not exceed 100 characters.' })
  departmentId: string;

  @IsOptional()
  @IsString({ message: 'titleId must be a string.' })
  @MaxLength(100, { message: 'titleId must not exceed 100 characters.' })
  titleId?: string;

  @IsOptional()
  @IsString({ message: 'titleName must be a string.' })
  @MaxLength(100, { message: 'titleName must not exceed 100 characters.' })
  titleName?: string;

  @IsOptional()
  @IsString({ message: 'customTitle must be a string.' })
  @MaxLength(100, { message: 'customTitle must not exceed 100 characters.' })
  customTitle?: string;

  @IsOptional()
  @IsBoolean({ message: 'isCustomTitle must be a boolean.' })
  isCustomTitle?: boolean;
}

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'Name must not exceed 100 characters.' })
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120, { message: 'Headline must not exceed 120 characters.' })
  headline?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'Current role must not exceed 100 characters.' })
  currentRole?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateProfessionalIdentityDto)
  professionalIdentity?: UpdateProfessionalIdentityDto;

  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'Location must not exceed 100 characters.' })
  location?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'Industry must not exceed 100 characters.' })
  industry?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'About must not exceed 1000 characters.' })
  bio?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25, { message: 'You can specify at most 25 skills.' })
  @IsString({ each: true, message: 'Each skill must be a string.' })
  @MaxLength(50, {
    each: true,
    message: 'Each skill must not exceed 50 characters.',
  })
  skills?: string[];

  @IsOptional()
  @IsString()
  primaryRole?: string;

  @IsOptional()
  @IsString()
  role?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  capabilities?: string[];

  @IsOptional()
  @IsString()
  availability?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  professionalInterests?: string[];

  @IsOptional()
  @IsBoolean()
  discoverableToRecruiters?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  profileVisibility?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => MentorshipPreferencesDto)
  mentorship?: MentorshipPreferencesDto;

  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'Company name must not exceed 100 characters.' })
  companyName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100, {
    message: 'Current position must not exceed 100 characters.',
  })
  currentPosition?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => RecruiterContextDto)
  recruiterContext?: RecruiterContextDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => EducatorContextDto)
  educatorContext?: EducatorContextDto;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  primaryDiscipline?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  specializations?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  infrastructureSectors?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  preferredLocations?: string[];

  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  yearsOfExperience?: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => StructuredSkillsDto)
  structuredSkills?: StructuredSkillsDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => CareerPreferencesDto)
  careerPreferences?: CareerPreferencesDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => PrivacySettingsDto)
  privacySettings?: PrivacySettingsDto;
}
