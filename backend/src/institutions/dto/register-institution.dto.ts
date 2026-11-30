import { Transform } from 'class-transformer';
import { IsString, IsUUID, Length, ValidateIf } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;

/** Public institution registration request — always lands PENDING; an admin
 *  must approve before the institution is visible or operational. Submitting
 *  never grants the submitter any role or membership. */
export class RegisterInstitutionDto {
  @ApiProperty({ minLength: 3, maxLength: 120 })
  @Transform(trim)
  @IsString()
  @Length(3, 120)
  name!: string;

  @ApiProperty({ minLength: 5, maxLength: 240 })
  @Transform(trim)
  @IsString()
  @Length(5, 240)
  publicAddress!: string;

  @ApiProperty({ minLength: 5, maxLength: 500 })
  @Transform(trim)
  @IsString()
  @Length(5, 500)
  pickupInstructions!: string;

  @ApiPropertyOptional({ minLength: 3, maxLength: 60 })
  @Transform(trim)
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Length(3, 60)
  displayName?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @ValidateIf((_, value) => value !== undefined)
  @IsUUID()
  logoUploadId?: string;
}
