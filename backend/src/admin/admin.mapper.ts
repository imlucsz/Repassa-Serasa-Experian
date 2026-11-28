import type { AuditEvent, Institution, Material, Membership, Reservation, User } from '@prisma/client';
import { toMaterialDto, type MaterialDto } from '../materials/material.mapper';

/** Admin institution view — includes lifecycle fields hidden from the public DTO. */
export interface AdminInstitutionDto {
  id: string;
  name: string;
  publicAddress: string;
  pickupInstructions: string;
  status: Institution['status'];
  isActive: boolean;
  memberCount: number;
  materialCount: number;
  createdAt: string;
  updatedAt: string;
}

type InstitutionWithCounts = Institution & {
  _count: { memberships: number; materials: number };
};

export function toAdminInstitutionDto(i: InstitutionWithCounts): AdminInstitutionDto {
  return {
    id: i.id,
    name: i.name,
    publicAddress: i.publicAddress,
    pickupInstructions: i.pickupInstructions,
    status: i.status,
    isActive: i.isActive,
    memberCount: i._count.memberships,
    materialCount: i._count.materials,
    createdAt: i.createdAt.toISOString(),
    updatedAt: i.updatedAt.toISOString(),
  };
}

/** Admin user view — passwordHash is never selected, never mapped. */
export interface AdminUserDto {
  id: string;
  email: string;
  displayName: string;
  role: User['role'];
  isActive: boolean;
  membershipCount: number;
  createdAt: string;
  updatedAt: string;
}

type UserWithCounts = Pick<
  User,
  'id' | 'email' | 'displayName' | 'role' | 'isActive' | 'createdAt' | 'updatedAt'
> & { _count: { memberships: number } };

export function toAdminUserDto(u: UserWithCounts): AdminUserDto {
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    role: u.role,
    isActive: u.isActive,
    membershipCount: u._count.memberships,
    createdAt: u.createdAt.toISOString(),
    updatedAt: u.updatedAt.toISOString(),
  };
}

export interface AdminMemberDto {
  userId: string;
  institutionId: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export function toAdminMemberDto(m: Membership & { user: Pick<User, 'email' | 'displayName'> }): AdminMemberDto {
  return {
    userId: m.userId,
    institutionId: m.institutionId,
    email: m.user.email,
    displayName: m.user.displayName,
    createdAt: m.createdAt.toISOString(),
  };
}

/** Admin reservation view — pickup code is NEVER included (staff-scope data). */
export interface AdminReservationDto {
  id: string;
  status: Reservation['status'];
  materialId: string;
  material: MaterialDto;
  institutionId: string;
  studentId: string;
  expiresAt: string;
  completedAt: string | null;
  createdAt: string;
}

type ReservationWithRefs = Reservation & {
  material: Material & { institution: Institution };
};

export function toAdminReservationDto(r: ReservationWithRefs): AdminReservationDto {
  return {
    id: r.id,
    status: r.status,
    materialId: r.materialId,
    material: toMaterialDto(r.material),
    institutionId: r.material.institutionId,
    studentId: r.studentId,
    expiresAt: r.expiresAt.toISOString(),
    completedAt: r.completedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}

export interface AdminAuditEventDto {
  id: string;
  action: string;
  actorId: string | null;
  institutionId: string | null;
  materialId: string | null;
  reservationId: string | null;
  metadata: unknown;
  details: unknown;
  actor: { id: string; displayName: string } | null;
  institution: { id: string; name: string } | null;
  material: { id: string; title: string } | null;
  reservation: { id: string; status: Reservation['status'] } | null;
  createdAt: string;
}

type AuditEventWithRefs = AuditEvent & {
  actor: Pick<User, 'id' | 'displayName'> | null;
  institution: Pick<Institution, 'id' | 'name'> | null;
  material: Pick<Material, 'id' | 'title'> | null;
  reservation: Pick<Reservation, 'id' | 'status'> | null;
};

const SENSITIVE_AUDIT_KEY =
  /password|passphrase|token|secret|credential|authorization|cookie|hash|digest|pickup.?code|image.?key|storage.?key|email|^key$|^__proto__$|^constructor$|^prototype$/i;
const MAX_AUDIT_STRING = 1000;
const MAX_AUDIT_DEPTH = 5;

function sanitizeAuditValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    return value.length > MAX_AUDIT_STRING ? `${value.slice(0, MAX_AUDIT_STRING)}…` : value;
  }
  if (depth >= MAX_AUDIT_DEPTH) return '[truncated]';
  if (Array.isArray(value)) return value.map((entry) => sanitizeAuditValue(entry, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_AUDIT_KEY.test(key)) continue;
      if (entry === undefined) continue;
      out[key] = sanitizeAuditValue(entry, depth + 1);
    }
    return out;
  }
  return null;
}

/** Defense-in-depth output sanitizer; historical rows are never rewritten. */
export function sanitizeAuditMetadata(metadata: unknown): unknown {
  return metadata == null ? null : sanitizeAuditValue(metadata, 0);
}

export function toAdminAuditEventDto(e: AuditEventWithRefs): AdminAuditEventDto {
  const details = sanitizeAuditMetadata(e.metadata);
  return {
    id: e.id,
    action: e.action,
    actorId: e.actorId,
    institutionId: e.institutionId,
    materialId: e.materialId,
    reservationId: e.reservationId,
    // Legacy field retained for backward compatibility; both fields are the
    // same sanitized event details and never expose secrets, codes or credentials.
    metadata: details,
    details,
    actor: e.actor ? { id: e.actor.id, displayName: e.actor.displayName } : null,
    institution: e.institution ? { id: e.institution.id, name: e.institution.name } : null,
    material: e.material ? { id: e.material.id, title: e.material.title } : null,
    reservation: e.reservation ? { id: e.reservation.id, status: e.reservation.status } : null,
    createdAt: e.createdAt.toISOString(),
  };
}
