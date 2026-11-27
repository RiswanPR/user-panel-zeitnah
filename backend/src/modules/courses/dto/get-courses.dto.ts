import { IsOptional, IsString, MaxLength } from 'class-validator';

export class GetCoursesDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  type?: string;
}
