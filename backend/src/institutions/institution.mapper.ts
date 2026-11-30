import type { Institution } from '@prisma/client';

/** Contract `Institution` schema — public fields only. */
export interface InstitutionDto {
  id: string;
  name: string;
  displayName: string | null;
  logoUrl: string | null;
  publicAddress: string;
  pickupInstructions: string;
}

export function toInstitutionDto(
  institution: Pick<Institution, 'id' | 'name' | 'displayName' | 'logoKey' | 'publicAddress' | 'pickupInstructions'>,
): InstitutionDto {
  return {
    id: institution.id,
    name: institution.name,
    displayName: institution.displayName,
    logoUrl: institution.logoKey ? `/api/v1/uploads/${institution.logoKey}` : null,
    publicAddress: institution.publicAddress,
    pickupInstructions: institution.pickupInstructions,
  };
}
