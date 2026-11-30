import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/** Serialize registration and profile edits targeting the same name and address. */
export async function assertInstitutionIdentityAvailable(
  tx: Prisma.TransactionClient,
  name: string,
  address: string,
  excludingId?: string,
) {
  const pair = `${name.toLowerCase()}|${address.toLowerCase()}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${pair}))`;
  const duplicate = await tx.institution.findFirst({
    where: {
      id: excludingId ? { not: excludingId } : undefined,
      status: { not: 'REJECTED' },
      name: { equals: name, mode: 'insensitive' },
      publicAddress: { equals: address, mode: 'insensitive' },
    },
    select: { id: true },
  });
  if (duplicate) throw new ConflictException('An institution with this name and address is already registered');
}

export async function claimInstitutionLogo(
  tx: Prisma.TransactionClient,
  ownerId: string,
  uploadId: string,
): Promise<string> {
  const [upload] = await tx.upload.updateManyAndReturn({
    where: { id: uploadId, ownerId, consumedAt: null },
    data: { consumedAt: new Date() },
    select: { key: true },
  });
  if (!upload) {
    throw new BadRequestException({
      message: 'Validation failed',
      fieldErrors: { logoUploadId: ['must reference a usable own upload'] },
    });
  }
  return upload.key;
}
