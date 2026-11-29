import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class SendOpportunityInviteDto {
  @IsMongoId()
  @IsNotEmpty()
  candidateUserId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  message?: string;
}

export class RespondToInviteDto {
  @IsIn(['interested', 'declined'])
  response!: 'interested' | 'declined';
}

export class RecordJobFeedbackDto {
  @IsIn(['INTERESTED', 'NOT_INTERESTED'])
  feedback!: 'INTERESTED' | 'NOT_INTERESTED';
}

export class GetRecommendedTalentQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  category?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  saved?: string;
}
