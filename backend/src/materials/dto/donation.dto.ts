import { Transform } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, IsUUID, Length, Min } from 'class-validator';
import { Category, Condition } from '@prisma/client';

/** POST /donations — DonationInput. No donor/status fields: server-owned. */
export class DonationDto {
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(3, 120)
  title!: string;

  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(10, 1000)
  description!: string;

  @IsEnum(Category)
  category!: Category;

  @IsEnum(Condition)
  condition!: Condition;

  @IsUUID()
  institutionId!: string;

  @IsOptional()
  @IsUUID()
  uploadId?: string;
}

/**
 * PATCH /institutions/{institutionId}/materials/{id} — staff correction of
 * editable metadata only. `expectedVersion` is the explicit optimistic-
 * concurrency token copied from ManagedMaterial.version.
 */
export class EditMaterialDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(3, 120)
  title?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(10, 1000)
  description?: string;

  @IsOptional()
  @IsEnum(Category)
  category?: Category;

  @IsOptional()
  @IsEnum(Condition)
  condition?: Condition;

  @IsInt()
  @Min(0)
  expectedVersion!: number;
}

/** POST /institutions/{institutionId}/materials/{id}/reject — RejectInput. */
export class RejectDto {
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(3, 240)
  reason!: string;
}
