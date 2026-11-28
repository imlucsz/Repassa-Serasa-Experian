# RC-07 evidence — Free-tier backup, disaster recovery and operational closure

Date: 2026-11-28
Branch: `chore/RC-07-backup-recovery`
Current verified `origin/main` before RC-07: `1c650ffbf694a689c3d1a6bf46e8775b6b22574a`
Application baseline: unchanged RC-05/RC-06 validated application code; RC-07 adds backup/recovery tooling, tests and documentation only.

## 1. Final recommendation

**CONDITIONAL GO** for adopting the implemented owner-operated Free-tier backup/DR workflow.

The workflow was actually executed end-to-end on disposable PostgreSQL 16 infrastructure and fictional storage doubles. Database backup, database restore, private Storage export, Storage restore, database-to-object consistency verification, real backend startup, synthetic login, material retrieval and exact image-byte retrieval all passed.

This is **not** a claim that production backups are already protected. Production readiness remains conditional on explicit owner execution:

1. owner-approved real read-only production backup using the documented commands;
2. encrypted primary and separate owner-controlled copies;
3. restore rehearsal into a fresh replacement/disposable target — never over production;
4. acceptance of the manual write-freeze/consistency procedure and the manual presentation warm-up plan.

No production database, production Storage object, Supabase dashboard setting, Render resource, Vercel resource or paid service was accessed or mutated.

## 2. Scope and boundaries

Implemented:

- `backend/scripts/backup/backup-database.mjs` — owner-operated logical PostgreSQL backup;
- `backend/scripts/backup/restore-database.mjs` — safe restore into an empty replacement database;
- `backend/scripts/backup/backup-storage.mjs` — private Supabase Storage export;
- `backend/scripts/backup/restore-storage.mjs` — no-overwrite restore into an empty private replacement bucket;
- `backend/scripts/backup/verify-backup-set.mjs` — artifact integrity plus read-only database-to-object consistency verification;
- `backend/scripts/backup/lib/backup-utils.mjs` — shared secure process, checksum, PostgreSQL, Git-worktree, destination-safety and retry helpers;
- `tests/backup/rc07-restore-verification.mjs` — disposable end-to-end proof and failure-path harness;
- `tests/backup/local-storage-double.mjs` — loopback-only in-memory Storage double for the owner's local restore rehearsal;
- `docs/repassa/BACKUP-RECOVERY.md` — owner Windows runbook, retention, recovery, session handling and presentation contingency;
- `docs/repassa/evidence/rc-07/rc07-restore-report.json` — machine-generated synthetic verification summary.

Not performed:

- no production connection or export of real user data;
- no production mutation, object deletion, bucket policy change or bucket visibility change;
- no creation of Supabase S3 credentials or dashboard settings;
- no paid backup/PITR/project upgrade;
- no deployment or infrastructure change;
- no frontend redesign or application behavior change;
- no real personal data in committed evidence.

## 3. Official-documentation constraints used

Relevant official guidance consulted and applied:

- Supabase database backups: https://supabase.com/docs/guides/platform/backups
  - Free projects are advised to export data regularly and maintain off-site backups.
  - Database backups do not include Storage objects, only metadata; deleted objects require separate protection.
- Supabase connection guidance: https://supabase.com/docs/guides/database/connecting-to-postgres
  - migrations, `pg_dump`, backup/restore and replication should use the direct connection;
  - Session pooler is the IPv4 fallback; Transaction pooler is not the backup/restore choice.
- Supabase CLI dump reference: https://supabase.com/docs/reference/cli/supabase-db-dump
  - documented CLI dump flow depends on Docker and separates roles/schema/data concerns; this host has neither Supabase CLI nor Docker, so direct PostgreSQL tools were the smaller owner-operated path.
- PostgreSQL `pg_dump`: https://www.postgresql.org/docs/16/app-pgdump.html
  - consistent logical backup even while the database is in use;
  - custom format is compressed and restorable selectively with `pg_restore`;
  - client must not be older than the server major version.
- PostgreSQL `pg_restore`: https://www.postgresql.org/docs/16/app-pgrestore.html
  - archive list/selective restore behavior used for the pre-existing `public` schema wrapper;
  - official warning that untrusted dumps can execute commands chosen by source superusers — the runbook restricts restore to owner-produced checksum-verified archives.
- Supabase Storage object listing/API: https://supabase.com/docs/reference/javascript/v1/storage-from-list and https://supabase.github.io/storage/
  - recursive list pagination, file/folder distinction, object metadata, bucket detail and object endpoints.

## 4. Design decisions

### 4.1 PostgreSQL backup

Decision: `pg_dump` custom archive (`-Fc`) restricted to schema `public`, with `--no-owner`, `--no-privileges`, `--quote-all-identifiers` and compression.

Rationale:

- RePassa application tables, enums, constraints, indexes and `_prisma_migrations` live in `public`;
- restricting scope avoids attempting to export Supabase-managed schemas such as `auth` and `storage`;
- custom format is compressed, portable and supports `pg_restore --list` / `--use-list` verification;
- owner/ACL restoration is unnecessary for the single-application deployment model and reduces cross-project restore friction.

The backup script performs only read operations: SELECT verification queries plus `pg_dump`. Credentials are transported to PostgreSQL clients through libpq environment variables, never command-line arguments. Inherited `PG*` variables are scrubbed before controlled connection variables are set. Remote non-loopback connections default to `PGSSLMODE=verify-full`; weak modes (`disable`, `allow`, `prefer`, `require`) are rejected, and the runbook uses the Supabase root CA certificate explicitly.

Write-consistency control: application table counts are collected immediately before and after `pg_dump`. If counts change, the backup fails and instructs the operator to stop writes and rerun. This does not make database and Storage one atomic snapshot; it is a practical low-cost guard for the small MVP dataset.

### 4.2 Database restore

Decision: restore only into an empty replacement database. The script refuses targets containing existing RePassa tables or application enum types. It also requires `--target-kind disposable|replacement` and `--expected-host`, prints non-secret host/port/database/user identity for remote confirmation, refuses known production identities and treats remote destinations without enough non-secret production identity information as ambiguous. Remote targets require typing a target-specific `RESTAURAR <database>@<host>:<port>` phrase in an interactive terminal.

Implementation detail: `pg_dump --schema=public` includes `CREATE SCHEMA public`, while every PostgreSQL database already has `public`. The restore script uses `pg_restore --list` and documented `--use-list` filtering to omit only the pre-existing schema/COMMENT wrapper, retaining all application objects and data. Restore uses one transaction, `--exit-on-error`, `--no-owner` and `--no-privileges`.

Post-restore verification checks:

- exact row counts for all nine application/migration tables;
- exact applied Prisma migration names;
- required indexes including `reservation_one_active_per_material`, `uploads_key_key` and `users_email_key`;
- required foreign/check constraints;
- zero invalid constraints;
- at least ten foreign keys (14 in the current schema).

### 4.3 Storage export/restore

Decision: use the existing Supabase Storage REST shape with the server-only service-role key. No S3 endpoint activation, dashboard mutation, public bucket or permissive policy is required.

Export properties:

- verifies the bucket `public` flag is false before export;
- recursively paginates folders and files;
- supports retry with backoff;
- writes atomically through temporary files;
- preserves object keys and directory structure;
- records MIME type, size, SHA-256, MD5 and Supabase eTag when available;
- compares simple hexadecimal eTags to downloaded MD5 bytes;
- detects incomplete/truncated downloads and read-back checksum failures;
- records failures in the manifest and exits nonzero.

Restore properties:

- accepts only a complete verified export manifest;
- verifies local object size/SHA-256 before upload;
- verifies replacement bucket privacy;
- requires an empty target bucket;
- requires explicit target kind plus expected non-secret host and rejects known production Supabase project destinations;
- uploads with `x-upsert=false` and never deletes/overwrites;
- separates upload retries from readback retries; ambiguous upload outcomes are resolved by verifying existing bytes without overwriting;
- reads back every uploaded object and verifies exact byte count and SHA-256;
- fails closed on unexpected redirects rather than forwarding authenticated Storage requests;
- validates object-key path containment and rejects symbolic-link path components;
- requires interactive target-specific `RESTAURAR <host>/<bucket>` confirmation for non-loopback targets.

### 4.4 Complete backup-set verification

`verify-backup-set.mjs` now performs artifact verification before relationship verification:

- database manifest completeness and required verification markers;
- database archive existence, byte size, SHA-256 checksum and `pg_restore --list` readability;
- Storage manifest completeness, failure status, object counts and total bytes;
- every exported object file's existence, containment, size and SHA-256 checksum;
- exact database row counts and Prisma migration names compared with the database manifest.

The operator must declare `--database-role restored` or `--database-role source`. Restored snapshots are preferred because they are fixed; source mode is documented as weaker write-freeze evidence because production rows can change. The read-only relationship check then fails when:

- an `uploads` row references a missing object;
- object size differs from `uploads.size_bytes`;
- object MIME type differs from `uploads.content_type`;
- a material `image_key` lacks the required upload-record relationship.

Objects present in Storage but not referenced by the recovered database are warnings. They can represent post-snapshot writes or incomplete-upload residue and must not be deleted automatically. Incomplete manifests cannot receive a successful verification result even if the operator manually edits counts.

## 5. Synthetic verification environment

Host/tooling:

- Windows/MSYS `MINGW64_NT-10.0-26200`
- Node.js `v24.14.0`
- npm `11.9.0`
- `embedded-postgres` `16.16.0-beta.19`
- checksum-verified official PostgreSQL 16.16 Windows x64 client zip
- client zip SHA-256 verified: `add1de261b150e6923266abee293f05050795e73f5356158aee4221a2170c073`

The harness created:

- two independent disposable PostgreSQL 16 clusters (source and empty target);
- two loopback Supabase-Storage-shaped doubles (source and empty target);
- synthetic users/institution/membership/material/reservation/audit/upload/refresh-session rows;
- one referenced fictional JPEG object and one nested fictional orphan WebP object;
- no production or personal data.

Temporary backup artifacts were created under the OS temp directory, outside every RePassa worktree, and removed. Disposable PostgreSQL/backend/mock processes were stopped. The only committed evidence is non-secret metadata in this directory.

## 6. End-to-end verification results

Final command:

```bash
PGBIN=$(cygpath -m /tmp/repassa-rc07-tools/pg16/pgsql/bin)
time node tests/backup/rc07-restore-verification.mjs --pg-bin "$PGBIN"
```

Result: **pass, exit 0**. Wall time: **23.748 seconds** including disposable cluster startup, migrations, backup, resume verification, restores, owner-local Storage-double restore, backup-set artifact verification, failure checks, backend build/startup and smoke probes.

Machine report: `rc07-restore-report.json`.

### Database results

| Check | Result |
|---|---|
| database backup exit | 0 |
| archive readable by `pg_restore --list` | pass |
| database restore exit | 0 |
| restore core elapsed time | **114 ms** |
| `_prisma_migrations` rows | 2/2 |
| migration names exact | `20261120014024_init`, `20261124230000_institution_approval_status` |
| `prisma migrate deploy` after restore | exit 0/no-op compatible |
| foreign keys | 14 |
| invalid constraints | 0 |

Restored synthetic row counts:

| Table | Rows |
|---|---:|
| users | 2 |
| institutions | 1 |
| memberships | 1 |
| materials | 1 |
| reservations | 1 |
| refresh_sessions | 1 |
| audit_events | 1 |
| uploads | 1 |
| `_prisma_migrations` | 2 |

### Storage results

| Check | Result |
|---|---|
| private-bucket preflight | pass |
| recursive pagination (`limit=1`) | pass |
| repeated export resume using verified existing files | pass |
| objects exported | 2/2 |
| bytes exported | 56 |
| SHA-256 recorded | pass |
| MD5/eTag comparison | pass |
| Storage restore read-back verification | pass |
| transient readback failure after successful upload | recovered through readback retries; exactly one upload per object |
| owner loopback Storage-double restore rehearsal | pass, exit 0 |
| backup-set manifest/archive/object checksum verification | pass |
| database-to-object relationship verification | pass with one intentional synthetic orphan warning |

### Application recovery proof

The real backend was built and started against the recovered database and restored object double. Checks:

| Check | Result |
|---|---|
| `/api/v1/health` | pass |
| synthetic account login | pass |
| recovered public material detail | pass |
| controlled image route | pass |
| exact recovered image bytes | pass |
| recovered image SHA-256 | `499af7b940c9579b2062696bdabd7b849ac18c9246e6f5abf6c5a52d4de43850` |

This demonstrates that the recovered database rows, migration history, object bytes and application configuration can jointly serve the application path. It does not validate a production cutover.

## 7. Failure-path and security verification

All seventeen negative checks passed — each dangerous, ambiguous or corrupted input was rejected:

| # | Failure path | Result |
|---:|---|---|
| 1 | corrupted database archive / manifest checksum mismatch | rejected before restore |
| 2 | backup output inside a RePassa Git worktree | refused |
| 3 | credentialed PostgreSQL URL passed as a command-line argument | refused |
| 4 | Storage object checksum mismatch | detected; export failed |
| 5 | incomplete/truncated Storage download | detected; export failed |
| 6 | public/non-private Storage bucket | refused during preflight |
| 7 | authenticated Storage redirect | refused before credential forwarding |
| 8 | missing database restore target identity | refused as ambiguous |
| 9 | remote database destination without production-exclusion identity | refused as ambiguous |
| 10 | weak remote PostgreSQL TLS mode (`sslmode=require`) | refused; verify-full/verify-ca required |
| 11 | known production database destination | rejected before restore |
| 12 | known production Supabase Storage destination | rejected before upload |
| 13 | database-referenced object missing from Storage manifest | backup-set verification failed |
| 14 | incomplete Storage manifest | backup-set verification failed |
| 15 | incomplete database manifest | backup-set verification failed |
| 16 | corrupted database archive presented to backup-set verifier | archive checksum verification failed |
| 17 | corrupted exported object file/checksum | object checksum verification failed |

Positive retry regression: two transient readback failures were injected after a successful upload. Restore recovered through the independent readback retry path; exactly one upload attempt occurred for each object and no overwrite was attempted.

Additional security properties implemented and exercised:

- service keys and database passwords are read only from environment variables;
- PostgreSQL passwords are passed to client processes through libpq environment variables, not argv;
- inherited `PG*` environment variables are scrubbed before controlled libpq variables are set;
- remote PostgreSQL TLS defaults to `verify-full` and weak modes fail closed;
- output paths must be outside the current RePassa repository and linked worktrees;
- backup/restore reports contain no credentials or raw tokens;
- object keys are validated against path traversal/absolute-path/backslash shapes before writing;
- existing filesystem components are checked so backup object paths do not use symbolic links to escape the owner-selected root;
- Storage downloads use atomic temporary-file writes;
- restore scripts refuse overwrite-in-place workflows;
- authenticated Storage requests use manual redirect handling and fail closed on redirects;
- observed backup/restore/migration tool output was scanned for the synthetic service keys and credentialed database URLs — none appeared;
- remote restores require interactive target-identity confirmation;
- untrusted dump restoration is documented as forbidden.

## 8. Regression verification

Commands run in this RC-07 worktree:

| Verification | Result |
|---|---|
| `node --check` for all five owner scripts, shared utility, harness and loopback rehearsal double | pass |
| backend `npm run lint` (`tsc --noEmit`) | pass |
| backend `npm run build` | pass |
| backend unit tests | **52/52 pass** |
| backend E2E tests on disposable PostgreSQL 16 | **128/128 pass** |
| RC-07 synthetic end-to-end recovery harness | pass, exit 0 |
| `git diff --check` | pass |
| `node scripts/agent-guard.mjs staged` | pass |

No frontend files were changed; frontend regression was not relevant to this tooling-only task. No historical count is treated as RC-07 evidence except the explicitly referenced RC-05/RC-06 baseline context.

## 9. Owner-operated production execution checklist

Do not share secret values in the PR or chat. The owner should mark only yes/no and non-secret observations:

1. PostgreSQL client tools installed/checksum-verified; client major is same/newer than production server.
2. Correct connection selected: direct connection preferred; Session pooler only as IPv4 fallback; Transaction pooler not used.
3. Production write freeze/demo quiet window chosen.
4. `backup-database.mjs` completed; manifest checksum and row/migration counts present.
5. `backup-storage.mjs` completed; bucket private preflight passed; zero failures in manifest.
6. Database and object exports moved to encrypted owner-controlled storage.
7. A separate encrypted copy exists under owner control.
8. Restore rehearsal target is fresh/empty and is not production.
9. Database restore report passes row/migration/constraint checks.
10. Storage restore report passes read-back checksums.
11. `verify-backup-set.mjs --database-role restored` passes all manifest, archive-checksum, object-checksum, snapshot-count and database-to-object checks; any orphan warnings are understood.
12. Optional recovered-backend smoke check passes with synthetic credentials before any cutover decision.

## 10. Findings and residual risks

No P0/P1 application defect was introduced or discovered.

Operational residuals:

1. **R-1 / high operational dependency:** Free Supabase has no managed downloadable backup/PITR safety net. If the owner does not perform and encrypt the manual backups, there is no recovery point.
2. **R-2 / consistency limitation:** PostgreSQL and Storage exports are not one atomic cross-system snapshot. Write freezing, immediate sequential export and relationship verification mitigate but do not eliminate skew.
3. **R-3 / untested production scale:** synthetic proof used 56 object bytes and a tiny database. The mechanism is architecturally appropriate for the MVP, but the first real backup should measure duration and artifact size.
4. **R-4 / manual replacement infrastructure:** creating a replacement Supabase project/bucket and updating Render secrets are owner dashboard operations. They are documented but were not executed because production mutation is outside scope.
5. **R-5 / session policy requires incident judgment:** restored refresh rows may preserve sessions when secrets are reused. Compromise incidents require deliberate revocation/key rotation as documented.
6. **R-6 / sensitive artifacts:** database dumps include personal data, password hashes and refresh-session hashes. Unencrypted storage would be a serious operational security failure even though the scripts are correct.

## 11. Reproducibility

Prerequisites: backend dependencies installed with `npm ci`; PostgreSQL 16+ client tools available; no production credentials required.

Synthetic validation command used on this Windows host:

```bash
cd /c/Users/Administrator/Documents/Repassa-RC-07/backend
npm ci

cd /c/Users/Administrator/Documents/Repassa-RC-07
PGBIN=$(cygpath -m /tmp/repassa-rc07-tools/pg16/pgsql/bin)
node tests/backup/rc07-restore-verification.mjs --pg-bin "$PGBIN" \
  --evidence-out docs/repassa/evidence/rc-07/rc07-restore-report.json
```

The `/tmp/repassa-rc07-tools` directory is host-local validation tooling and intentionally not committed. Owner-facing commands are in `../../BACKUP-RECOVERY.md`.

## 12. Cleanup evidence

The final harness reported:

- temporary root removed: true;
- disposable PostgreSQL stopped: true;
- mock Storage stopped: true.

The checksum-verified PostgreSQL client tool directory used for validation was host-local only, contained no RePassa data, was not committed and was removed after final verification.

## 13. Final release-closure position

RC-07 closes the last RC-06 backup/restore ownership gap at the **design, tooling and synthetic-proof** level. It does not close the operational gap until the owner executes §9. Therefore the correct release posture remains:

**CONDITIONAL GO** — production use of this workflow is approved for owner execution, but presentation-critical reliance requires the owner-run real backup and restore rehearsal.
