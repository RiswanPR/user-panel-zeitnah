import {
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class StartStreamDto {
  @IsMongoId()
  @IsNotEmpty()
  classId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  deviceId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  browserFingerprint?: string;
}

export class HeartbeatDto {
  @IsOptional()
  @IsMongoId()
  classId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  deviceId?: string;
}

export class StopStreamDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  deviceId!: string;

  @IsOptional()
  @IsMongoId()
  classId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  userId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  stopToken?: string;
}
