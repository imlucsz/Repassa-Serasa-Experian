import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsISO8601, IsNotIn, IsString, IsUUID, Length, Matches, ValidateIf } from 'class-validator';
import { Role } from '@prisma/client';

const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;

export class UpdateInstitutionProfileDto {
  @ApiProperty({ type: String, format: 'date-time' })
  @IsISO8601({ strict: true })
  @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/)
  expectedUpdatedAt!: string;

  @ApiPropertyOptional({ minLength: 3, maxLength: 120 })
  @Transform(trim)
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Length(3, 120)
  name?: string;

  @ApiPropertyOptional({ minLength: 5, maxLength: 240 })
  @Transform(trim)
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Length(5, 240)
  publicAddress?: string;

  @ApiPropertyOptional({ minLength: 5, maxLength: 500 })
  @Transform(trim)
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Length(5, 500)
  pickupInstructions?: string;

  @ApiPropertyOptional({ type: String, nullable: true, minLength: 3, maxLength: 60 })
  @Transform(trim)
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsString()
  @Length(3, 60)
  displayName?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsUUID()
  logoUploadId?: string | null;
}

export class RejectInstitutionDto {
  /** Reason is required for accountability — mirrors staff material rejection. */
  @IsString()
  @Length(3, 240)
  reason!: string;
}

export class AssignMemberDto {
  @IsUUID()
  userId!: string;
}

export class SetUserRoleDto {
  /** ADMIN is never assignable through the API — out-of-band provisioning only. */
  @IsEnum(Role)
  @IsNotIn([Role.ADMIN])
  role!: 'STUDENT' | 'STAFF';
}
