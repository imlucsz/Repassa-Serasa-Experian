import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { normalizeClientIp } from '../common/rate-limit/ip';
import { RateLimitService } from '../common/rate-limit/rate-limit.service';
import { TokenService } from '../auth/token.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { StorageService, type StoredImage } from './storage.service';
import { OBJECT_KEY_PATTERN } from './object-store';
import { UPLOAD_RATE_PER_IP, UPLOAD_RATE_PER_USER } from './upload-policy';

const BEARER_PATTERN = /^Bearer\s+(\S+)$/i;
const IMAGE_ETAG_DOMAIN = 'repassa-image-object-v1\0';

export interface AuthorizedImage {
  access: 'public' | 'private';
  contentType: string;
  sizeBytes: number;
  etag: string;
}

/**
 * Strong validator for an immutable processed object. Random keys are created
 * once, storage drivers forbid overwrite (`x-upsert=false` / `wx`), and no
 * update/delete object API exists. Size and content type are the verified
 * post-reencode values persisted with the Upload row.
 */
export function immutableImageETag(upload: { key: string; contentType: string; sizeBytes: number }): string {
  const digest = createHash('sha256')
    .update(IMAGE_ETAG_DOMAIN)
    .update(upload.key, 'utf8')
    .update('\0')
    .update(upload.contentType, 'utf8')
    .update('\0')
    .update(String(upload.sizeBytes), 'utf8')
    .digest('base64url');
  return `"${digest}"`;
}

/** RFC weak comparison used by If-None-Match for safe retrieval methods. */
export function ifNoneMatchMatches(header: string | string[] | undefined, etag: string): boolean {
  if (!header) return false;
  const candidates = Array.isArray(header) ? header.join(',') : header;
  return candidates.split(',').some((rawCandidate) => {
    const candidate = rawCandidate.trim();
    if (candidate === '*') return true;
    const comparable = candidate.startsWith('W/') ? candidate.slice(2).trim() : candidate;
    return comparable === etag;
  });
}

@Injectable()
export class UploadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly tokens: TokenService,
    private readonly rateLimit: RateLimitService,
  ) {}

  /**
   * Stores a validated owner-bound image and returns the contract uploadId.
   * The Upload row tracks ownership so it can only be attached once by its
   * owner (consumedAt set inside the donation or institution transaction).
   */
  async createUpload(
    user: AuthenticatedUser,
    clientIp: string,
    buffer: Buffer,
    declaredType: string | undefined,
  ): Promise<{ uploadId: string }> {
    const ip = normalizeClientIp(clientIp);
    this.rateLimit.assertAllowed(
      `upload:user:${user.id}`,
      UPLOAD_RATE_PER_USER.limit,
      UPLOAD_RATE_PER_USER.windowMs,
    );
    this.rateLimit.assertAllowed(
      `upload:ip:${ip}`,
      UPLOAD_RATE_PER_IP.limit,
      UPLOAD_RATE_PER_IP.windowMs,
    );

    const stored: StoredImage = await this.storage.processAndStore(buffer, declaredType);
    const upload = await this.prisma.upload.create({
      data: {
        key: stored.key,
        ownerId: user.id,
        contentType: stored.contentType,
        sizeBytes: stored.sizeBytes,
      },
    });
    return { uploadId: upload.id };
  }

  /**
   * Anonymous reads require an available material or the current logo at an
   * approved, active institution. Private material reads allow the donor and
   * scoped staff. Private logo reads allow its uploader and administrators.
   * This database-backed access check runs before cache revalidation.
   */
  async resolveAuthorizedImage(
    key: string,
    user: AuthenticatedUser | undefined,
  ): Promise<AuthorizedImage | undefined> {
    if (!OBJECT_KEY_PATTERN.test(key)) return undefined;
    const upload = await this.prisma.upload.findUnique({
      where: { key },
      select: { ownerId: true, contentType: true, sizeBytes: true },
    });
    if (!upload) return undefined;
    const base = {
      contentType: upload.contentType,
      sizeBytes: upload.sizeBytes,
      etag: immutableImageETag({ key, contentType: upload.contentType, sizeBytes: upload.sizeBytes }),
    };

    const logo = await this.prisma.institution.findUnique({
      where: { logoKey: key },
      select: { status: true, isActive: true },
    });
    if (logo) {
      if (logo.status === 'APPROVED' && logo.isActive) return { access: 'public', ...base };
      return user && (user.role === 'ADMIN' || user.id === upload.ownerId)
        ? { access: 'private', ...base }
        : undefined;
    }

    const material = await this.prisma.material.findFirst({
      where: { imageKey: key },
      select: {
        status: true,
        donorId: true,
        institutionId: true,
        institution: { select: { status: true, isActive: true } },
      },
    });
    if (
      material?.status === 'AVAILABLE' &&
      material.institution.status === 'APPROVED' &&
      material.institution.isActive
    ) {
      return { access: 'public', ...base };
    }
    if (!user) return undefined;

    if (material) {
      if (material.donorId === user.id) return { access: 'private', ...base };
      const membership = await this.prisma.membership.findUnique({
        where: { userId_institutionId: { userId: user.id, institutionId: material.institutionId } },
        select: { id: true },
      });
      return membership ? { access: 'private', ...base } : undefined;
    }

    return upload.ownerId === user.id ? { access: 'private', ...base } : undefined;
  }

  /** Best-effort bearer authentication for the optionally-public serve route. */
  async tryAuthenticate(authorization: string | undefined): Promise<AuthenticatedUser | undefined> {
    const match = BEARER_PATTERN.exec(authorization ?? '');
    if (!match) return undefined;
    let claims: { sub: string; credentialVersion: string };
    try {
      claims = await this.tokens.verifyAccessToken(match[1]);
    } catch {
      return undefined;
    }
    const user = await this.prisma.user.findUnique({ where: { id: claims.sub } });
    if (
      !user ||
      !user.isActive ||
      !this.tokens.matchesPasswordCredential(claims.credentialVersion, user.passwordHash)
    )
      return undefined;
    return { id: user.id, email: user.email, displayName: user.displayName, role: user.role };
  }

}
