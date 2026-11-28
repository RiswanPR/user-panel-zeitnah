import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { SkillProficiency, SkillVisibility } from '../schemas/user-skill.schema';

export class AddSkillDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  skillName: string;

  @IsOptional()
  @IsEnum(SkillProficiency)
  proficiency?: SkillProficiency;

  @IsOptional()
  @IsEnum(SkillVisibility)
  visibility?: SkillVisibility;
}
