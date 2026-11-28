# RePassa — Backup & disaster recovery runbook (RC-07)

Audience: project owner/operators. This runbook is intentionally owner-operated: scripts never receive production secrets as command-line arguments, never write backups inside a RePassa Git worktree, and never mutate production during backup. The RC-07 validation used only disposable PostgreSQL clusters and fictional storage objects.

## 1. Decision and scope

Supabase Free does **not** provide scheduled downloadable backups, dashboard restoration to another project, or Point-in-Time Recovery. No paid upgrade is authorized, so RePassa uses two coordinated owner-operated exports:

1. **PostgreSQL logical backup** — `pg_dump` custom archive restricted to the application schema `public`, including `_prisma_migrations`, constraints, indexes and all application rows.
2. **Private Storage object export** — authenticated recursive export of `repassa-uploads`, preserving keys/directory layout, bytes, MIME types, sizes and SHA-256 checksums.

Why not Supabase CLI as the primary mechanism? The documented CLI dump flow normally requires Docker and produces separate role/schema/data files while intentionally excluding Supabase-managed schemas. RePassa needs a small, direct, owner-operated application-scope workflow on Windows without Docker. The implementation therefore uses official PostgreSQL 16+ client tools directly and follows the Supabase connection guidance.

### What is preserved

- users, institutions and memberships;
- donations/materials, reservations, histories and audit events;
- upload rows and relationships to object keys;
- refresh-session rows and password hashes (sensitive — encryption is mandatory);
- Prisma migration history in `_prisma_migrations`;
- constraints, indexes, enums and required relationships;
- Storage object bytes, keys, MIME types, inventory and checksums.

### What is not preserved by these artifacts

- Supabase Auth/service settings, API keys, project settings or dashboard configuration;
- Supabase managed schemas (`auth`, `storage`, `extensions`, `realtime`, etc.);
- Render/Vercel environment variables or secrets;
- objects uploaded after the database snapshot unless the Storage export later captures them as orphans;
- a single atomic database+object point in time (see §8).

## 2. Safety rules — non-negotiable

1. Never commit or upload real dumps, exported images, manifests containing operational detail beyond the approved concise manifest, password hashes, tokens or credentials.
2. Backup output must be outside the repository and every linked RePassa worktree. The scripts fail closed if a RePassa worktree path is chosen.
3. Do not paste connection strings or service keys into command lines, chat, tickets, logs or Git. Use hidden PowerShell input as shown below.
4. Run backup only with owner approval. Run restore only into a fresh empty replacement database/bucket — never overwrite production in place.
5. Keep the bucket private. Do not create permissive Storage policies for backup or recovery.
6. Treat dumps as sensitive personal data even though passwords and refresh tokens are stored as hashes.
7. Keep one encrypted copy in a different owner-controlled location from the primary copy.
8. Restore only owner-produced, checksum-verified RePassa archives. PostgreSQL documentation warns that a dump can contain commands chosen by the source database's privileged users; never restore an untrusted archive.

## 3. Prerequisites on Windows

### 3.1 PostgreSQL client tools

Use PostgreSQL client tools whose major version is the same as or newer than the database server. RC-07 validated PostgreSQL 16.16 on Windows x64 using the official EDB binary zip. Do not vendor the binaries into Git.

PowerShell example:

```powershell
$ToolsRoot = "$env:LOCALAPPDATA\PostgreSQL-16.16"
$Zip = "$env:TEMP\postgresql-16.16-2-windows-x64-binaries.zip"
Invoke-WebRequest `
  -Uri "https://sbp.enterprisedb.com/getfile.jsp?fileid=1260731" `
  -OutFile $Zip

$Expected = 'add1de261b150e6923266abee293f05050795e73f5356158aee4221a2170c073'
$Actual = (Get-FileHash $Zip -Algorithm SHA256).Hash.ToLowerInvariant()
if ($Actual -ne $Expected) { throw "PostgreSQL client zip checksum mismatch" }

Expand-Archive -Path $Zip -DestinationPath $ToolsRoot -Force
$PgBin = Join-Path $ToolsRoot 'pgsql\bin'
& (Join-Path $PgBin 'pg_dump.exe') --version
# expected: pg_dump (PostgreSQL) 16.16 or newer compatible 16.x/17.x client
```

If the production Supabase project is upgraded beyond PostgreSQL 16, obtain the matching newer official PostgreSQL client instead. Do not use a client older than the server major version.

### 3.2 Choose the correct Supabase connection

- Preferred: Supabase **direct connection** on port `5432` for `pg_dump`/backup/restore.
- If the owner machine/network cannot use the direct connection (for example IPv6-only direct host on an IPv4-only network), use the **Session pooler** on port `5432` as the documented fallback.
- Do **not** use the Transaction pooler on port `6543` for backup/restore.
- Remote PostgreSQL connections refuse weak TLS modes. The scripts require `verify-full` or `verify-ca`; they do not silently accept `require`, `prefer`, `allow` or `disable` for a remote host.
- Download the project/root PostgreSQL CA certificate from the Supabase dashboard Database Settings into owner-controlled storage. Pass its path with `--ssl-root-cert` or include `sslrootcert` plus `sslmode=verify-full` in the connection URL. The certificate is not a password, but keep it intact and do not commit it.
- The scripts scrub inherited `PG*` variables before setting the explicit connection environment, so a stray `PGSERVICE`, `PGPASSFILE`, `PGSSLMODE` or `PGSSLROOTCERT` cannot silently redirect or weaken the operation.

The exact connection string remains in the owner-controlled Supabase secret store/dashboard. Do not write it in this file.

### 3.3 Secret environment entry

Use PowerShell hidden input. These examples deliberately do not echo or persist the value in the command line:

```powershell
# Database URL for backup
$secure = Read-Host 'DATABASE_URL' -AsSecureString
$env:DATABASE_URL = [System.Net.NetworkCredential]::new('', $secure).Password
Remove-Variable secure

# Supabase service-role key for Storage backup
$secure = Read-Host 'SUPABASE_SERVICE_ROLE_KEY' -AsSecureString
$env:SUPABASE_SERVICE_ROLE_KEY = [System.Net.NetworkCredential]::new('', $secure).Password
Remove-Variable secure

$env:SUPABASE_URL = 'https://<project-ref>.supabase.co'
$env:SUPABASE_STORAGE_BUCKET = 'repassa-uploads'
```

After the operation:

```powershell
Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
Remove-Item Env:RESTORE_DATABASE_URL -ErrorAction SilentlyContinue
Remove-Item Env:SUPABASE_SERVICE_ROLE_KEY -ErrorAction SilentlyContinue
Remove-Item Env:RESTORE_SUPABASE_SERVICE_ROLE_KEY -ErrorAction SilentlyContinue
```

## 4. Routine backup procedure

Recommended cadence:

- weekly while active development continues;
- immediately before significant deployments or data corrections;
- a verified write-frozen backup before the 12/12 presentation;
- before any operational password reset, migration or demo-content cleanup.

For the most consistent backup, pause demo writes during the export. The database script counts application rows immediately before and after `pg_dump`; if counts change during the dump, it fails and tells the operator to rerun during a write freeze.

PowerShell:

```powershell
cd C:\path\to\Repassa-Serasa-Experian
$BackupRoot = 'E:\Repassa-Backups\2026-12-11-pre-presentation'
$PgRootCert = 'E:\Repassa-Backups\supabase-root-ca.cer'
# Choose encrypted owner-controlled paths outside every Git worktree.

# 1. Database
node backend\scripts\backup\backup-database.mjs `
  --out "$BackupRoot\db" `
  --pg-bin $PgBin `
  --ssl-root-cert $PgRootCert `
  --label pre-presentation

# 2. Private Storage objects
node backend\scripts\backup\backup-storage.mjs `
  --out "$BackupRoot\storage"
```

Expected database artifacts:

- `repassa-db-<label>-<timestamp>.pgdump` — custom compressed archive;
- `repassa-db-<label>-<timestamp>.manifest.json` — concise non-secret manifest with checksum, sizes, table counts, migration names and tool versions;
- `SHA256SUMS.txt` — convenience checksum line.

Expected Storage artifacts:

- `objects/<original-key>` — byte-identical object files in their original directory shape;
- `repassa-storage-<timestamp>.manifest.json` — inventory, SHA-256/MD5, MIME type, size and retry/failure status;
- `storage-inventory.json` — concise object inventory without credentials.

The Storage exporter paginates recursively, retries transient failures, writes objects atomically, detects incomplete downloads and compares simple hexadecimal Supabase eTags with downloaded MD5 bytes when available. A mismatch or missing object makes the export incomplete and returns a failing exit code.

**The export is not yet a complete backup set.** Completion requires the explicit verification step in §8: both manifests must be complete, the database archive checksum must match, every exported object file checksum must match, and database-to-object consistency must pass. Prefer running that check against a restored snapshot as in the first-backup rehearsal in §16. If time is short, `--database-role source` may be used during a write freeze as weaker immediate evidence, but later production writes can invalidate that comparison and it is not the preferred final evidence.

Database and Storage exports remain **separate, non-atomic snapshots**. Write freezing plus immediate sequential exports reduces skew but cannot make the two systems atomic. Orphan objects are tolerated as warnings because they may have been created after the database snapshot; missing database-referenced objects are fatal.

## 5. Encryption, copies and retention

The scripts deliberately do not encrypt artifacts themselves; encryption is an owner-controlled storage decision.

Minimum acceptable arrangement:

1. primary backup directory on a BitLocker-protected or otherwise owner-controlled encrypted drive/container;
2. one separate encrypted copy under owner control (for example another encrypted drive or a cloud location protected by client-side encryption);
3. no unencrypted copy in Downloads, Desktop, a repository worktree, chat attachments or shared team folders;
4. rehearsal database directories, restored object files, temporary restore reports and any copied backup fragments must remain inside the same encrypted owner-controlled boundary until securely deleted. Production-derived personal data must not be staged in `%TEMP%`, another unencrypted disk, a repository worktree or a cloud-synced folder.

Suggested retention for the current MVP scale:

| Backup type | Retain | Delete when |
|---|---:|---|
| weekly development backup | 4 most recent | a newer verified weekly backup exists and the older retention window expired |
| pre-deployment backup | at least 30 days | the deployment is stable and a newer verified pre-deployment backup exists |
| pre-presentation verified backup | until owner explicitly closes the event/incident window | owner approval after presentation and post-event backup |
| corrupted/incomplete exports | do not retain as recovery candidates | delete after diagnosis; never mix them with verified backups |

Deletion is an owner action. Remove the whole dated backup directory from encrypted storage; then empty the encrypted cloud/trash location if applicable. Do not delete the only verified pre-presentation copy.

## 6. Disaster recovery — database

Database restore intentionally supports only a fresh empty target. It refuses a target that already contains RePassa application tables. This prevents accidental production overwrite.

### 6.1 Create/prepare the target

For a real disaster, the owner creates a fresh replacement PostgreSQL database/project or a controlled disposable database. Do not point the script at the production database. The replacement target must be empty of RePassa tables.

The restore script requires an explicit non-secret destination declaration:

- `--target-kind disposable` for a loopback disposable rehearsal database;
- `--target-kind replacement` for a real replacement database;
- `--expected-host` matching the hostname in the restore URL.

For a remote replacement target, also provide non-secret production identity variables so the script can positively reject production. Copy these parts from the production Connect string; do **not** include the password:

```powershell
$env:REPASSA_PRODUCTION_DATABASE_HOST = '<production-db-host>'
$env:REPASSA_PRODUCTION_DATABASE_PORT = '5432'
$env:REPASSA_PRODUCTION_DATABASE_NAME = 'postgres'
$env:REPASSA_PRODUCTION_DATABASE_USER = '<production-db-user>'
```

If the source `DATABASE_URL` is still present in the same owner shell, its non-secret host/port/database/user identity is also compared automatically; the password is never printed. A remote restore without enough non-secret identity information is ambiguous and refused. A destination matching the production identity — or the known production Supabase direct database host — is refused before any connection or restore operation.

Use hidden input for the **separate** restore variable:

```powershell
$secure = Read-Host 'RESTORE_DATABASE_URL' -AsSecureString
$env:RESTORE_DATABASE_URL = [System.Net.NetworkCredential]::new('', $secure).Password
Remove-Variable secure
```

### 6.2 Restore and verify

```powershell
cd C:\path\to\Repassa-Serasa-Experian
$BackupRoot = 'E:\Repassa-Backups\2026-12-11-pre-presentation'
$Dump = Get-ChildItem "$BackupRoot\db\*.pgdump" | Select-Object -First 1
$Manifest = Get-ChildItem "$BackupRoot\db\*.manifest.json" | Select-Object -First 1

node backend\scripts\backup\restore-database.mjs `
  --dump $Dump.FullName `
  --manifest $Manifest.FullName `
  --out "$BackupRoot\restore-verification" `
  --target-kind replacement `
  --expected-host '<replacement-db-host>' `
  --ssl-root-cert $PgRootCert `
  --pg-bin $PgBin
```

For a loopback disposable rehearsal use `--target-kind disposable --expected-host 127.0.0.1` and omit `--ssl-root-cert`. For a remote replacement database, the script prints the non-secret host, port, database, user and target kind, then requires typing a target-specific phrase such as `RESTAURAR postgres@<replacement-db-host>:5432`. It verifies destination safety before connecting, verifies manifest checksum/size, filters only the pre-existing `public` schema wrapper through `pg_restore --use-list`, restores in one transaction, verifies exact table counts and migration names, checks required constraints/indexes and writes a restore report.

Then verify Prisma sees the restored migration history:

```powershell
cd backend
$env:DATABASE_URL = $env:RESTORE_DATABASE_URL
node node_modules\prisma\build\index.js migrate deploy
cd ..
```

`migrate deploy` should be a no-op when both migrations were restored correctly. Do not run `migrate reset` or `db push`.

## 7. Disaster recovery — private Storage

Storage restore also supports only an empty replacement bucket and never deletes or overwrites existing objects (`x-upsert=false`).

Owner preparation in a disaster:

1. create or select the replacement Supabase project/bucket;
2. keep `repassa-uploads` private (`public=false`);
3. allow only JPEG, PNG and WebP consistent with production configuration;
4. do not create permissive Storage policies — the backend's server-side service-role access remains the controlled path;
5. use the replacement project's service-role key, not a key pasted into chat;
6. set the non-secret production project URL so the restore script can positively exclude it:

```powershell
$env:REPASSA_PRODUCTION_SUPABASE_URL = 'https://<production-project-ref>.supabase.co'
```

If the source `SUPABASE_URL` remains in the same shell, its non-secret project host is also compared automatically. A matching production destination is refused even if the bucket name or key differs. A remote destination without either identifier is ambiguous and refused.

PowerShell:

```powershell
$secure = Read-Host 'RESTORE_SUPABASE_SERVICE_ROLE_KEY' -AsSecureString
$env:RESTORE_SUPABASE_SERVICE_ROLE_KEY = [System.Net.NetworkCredential]::new('', $secure).Password
Remove-Variable secure
$env:RESTORE_SUPABASE_URL = 'https://<replacement-project-ref>.supabase.co'
$env:RESTORE_SUPABASE_STORAGE_BUCKET = 'repassa-uploads'

$StorageManifest = Get-ChildItem "$BackupRoot\storage\repassa-storage-*.manifest.json" | Select-Object -First 1
node backend\scripts\backup\restore-storage.mjs `
  --storage-manifest $StorageManifest.FullName `
  --out "$BackupRoot\restore-verification" `
  --target-kind replacement `
  --expected-host '<replacement-project-ref>.supabase.co'
```

For a loopback rehearsal use `--target-kind disposable --expected-host 127.0.0.1`. A remote restore prints the non-secret project host, bucket and target kind, then requires a target-specific phrase such as `RESTAURAR <replacement-project-ref>.supabase.co/repassa-uploads`.

The script verifies each local object checksum before upload, uploads with no-overwrite mode, downloads each restored object and verifies byte count plus SHA-256. Upload retries and readback retries are deliberately separate: if an upload outcome is ambiguous, the script verifies the now-existing object bytes instead of overwriting or blindly retrying the upload. Authenticated Storage requests use manual redirect handling and fail closed on any unexpected redirect rather than forwarding the service key to another host.

If the operating system or terminal interrupts a restore, the target bucket may be partially populated even though no object was overwritten. Treat it as an incomplete rehearsal/recovery target: inspect the partial state, do not rerun over it, and create another fresh empty bucket unless the owner deliberately removes objects from the replacement bucket as a documented recovery action. Never delete production objects for this purpose.

## 8. Complete backup-set verification

Do not declare a backup set complete immediately after the two exporters exit successfully. Run the explicit verifier. It performs four independent checks:

1. database manifest completeness and required backup verification markers;
2. database archive existence, byte size, SHA-256 checksum and `pg_restore --list` readability;
3. Storage manifest completeness, count consistency and every exported object file's size plus SHA-256 checksum;
4. read-only database-to-object consistency, including exact row counts/migration names when compared with the database manifest.

Preferred final evidence uses the **restored** database snapshot:

```powershell
node backend\scripts\backup\verify-backup-set.mjs `
  --database-manifest $Manifest.FullName `
  --storage-manifest $StorageManifest.FullName `
  --database-role restored `
  --out "$BackupRoot\restore-verification" `
  --ssl-root-cert $PgRootCert `
  --pg-bin $PgBin
```

For a loopback rehearsal omit `--ssl-root-cert`. `RESTORE_DATABASE_URL` is the default database URL variable in restored mode.

A weaker immediate check may run against the source database only during the same write freeze:

```powershell
node backend\scripts\backup\verify-backup-set.mjs `
  --database-manifest $Manifest.FullName `
  --storage-manifest $StorageManifest.FullName `
  --database-role source `
  --database-url-env DATABASE_URL `
  --out "$BackupRoot\source-verification" `
  --ssl-root-cert $PgRootCert `
  --pg-bin $PgBin
```

Because production rows can change after the export, source-mode verification is not the preferred final evidence. If row counts no longer match the database manifest, verify a restored snapshot instead of weakening the check.

Fatal conditions:

- incomplete database or Storage manifest, recorded exporter failures or inconsistent manifest counts;
- database archive checksum/size mismatch or unreadable archive table of contents;
- missing, resized or checksum-mismatched exported object file;
- database row counts or migration names inconsistent with the database manifest;
- an `uploads` row references an object missing from the backup;
- object byte size or MIME type differs from the database row;
- a material `image_key` no longer has the required upload-record relationship.

Orphan objects are warnings, not automatic failure: an object may have been created after the database snapshot or be residue from an incomplete upload. Review them before deleting anything. Never delete production objects as part of RC-07 recovery validation.

## 9. Application cutover and secret/session handling

Only after database restore, storage restore and the relationship check pass should the owner consider pointing an application instance at the replacement infrastructure.

Required environment review (values remain secret):

- `DATABASE_URL` — replacement database connection;
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET`;
- existing application secrets such as `JWT_ACCESS_SECRET` and `PICKUP_CODE_SECRET` must be deliberately reused or rotated — never printed in reports.

Session consequences:

- The dump contains refresh-session rows but not raw refresh tokens. Valid cookies held by users correspond to hashes in those rows.
- If the same application secrets are reused, surviving refresh sessions may continue to work after recovery. This can be desirable in an ordinary infrastructure disaster.
- Rotating `JWT_ACCESS_SECRET` invalidates existing access tokens, but does **not** by itself revoke database-backed refresh sessions.
- If the incident involves credential/session compromise, the owner may force reauthentication after recovery with a deliberate SQL mutation such as:

```sql
UPDATE public.refresh_sessions
SET revoked_at = now()
WHERE revoked_at IS NULL;
```

That statement is a recovery decision, not part of the automated scripts. Record it in the incident log.

- Do not rotate `PICKUP_CODE_SECRET` casually: active pickup-code digests depend on the configured secret. Rotate only for compromise and expect active reservations to require operational reissue/cancellation.
- Rotate the Supabase service-role key if there is any chance it appeared in logs, chat, backup artifacts or an untrusted machine.

## 10. Recovery time evidence and expectations

RC-07 disposable synthetic validation measured:

- PostgreSQL logical restore core time: **0.114 seconds** for the small synthetic dataset;
- complete synthetic harness wall time including two disposable clusters, migrations, backups, resume verification, restores, owner-local Storage-double restore, backup-set artifact verification, failure checks, backend build/startup and smoke probes: **23.748 seconds** in the final validation run;
- migration deploy re-check after restore: exit `0`;
- Storage objects restored: **2 fictional objects / 56 bytes**, each read back and checksum-verified;
- full application recovery proof: real backend startup, synthetic login, material detail and exact image bytes all passed.

These measurements prove the mechanism on the current small schema/data shape. They are **not** a production RTO promise. For the presentation, plan operational recovery in the range of **15–30 minutes** because fresh project/bucket creation, secret entry, dashboard review, DNS/hosting cutover and human verification dominate the tiny logical restore time. Measure again if the production dataset grows materially.

## 11. What rollback means — separate layers

| Layer | Rollback/recovery mechanism | Owner action |
|---|---|---|
| Frontend code | Vercel deployment history / promote previous deployment | choose previous verified deployment |
| Backend code | Render deploy history / redeploy previous commit | choose previous verified commit; migrations normally remain additive |
| Schema migration defect | roll forward with corrective migration; restore backup only for disaster/data loss | never `migrate reset` shared/production |
| Database content | restore verified `.pgdump` into empty replacement target | §6 |
| Storage objects | restore verified object export into empty private bucket | §7 |
| Full application disaster | coordinated DB + Storage restore, consistency check, env cutover, smoke verification | §6–§9 |

Code rollback does not restore deleted rows or objects. Database restore does not restore missing Storage bytes. Storage restore does not repair inconsistent database rows. Full recovery requires all layers.

## 12. Failure behavior validated in RC-07

The synthetic end-to-end harness verified failing closed for:

- corrupted database archive / manifest checksum mismatch;
- attempted backup output inside a RePassa Git worktree;
- credentialed PostgreSQL URL passed as a command-line argument;
- Storage object checksum mismatch;
- incomplete/truncated Storage download;
- public/non-private Storage bucket preflight;
- authenticated Storage redirect (refused before credential forwarding);
- missing database restore target identity;
- ambiguous remote database destination without production-exclusion identity;
- weak remote PostgreSQL TLS mode;
- known production database destination;
- known production Supabase Storage destination;
- database-referenced object missing from the Storage manifest;
- incomplete Storage manifest presented for backup-set verification;
- incomplete database manifest presented for backup-set verification;
- corrupted database archive presented to backup-set verification;
- corrupted exported object file/checksum presented to backup-set verification.

It also positively verified that two transient readback failures after a successful upload were retried as readbacks without a repeated upload, preserving the no-overwrite guarantee.

See `evidence/rc-07/rc07-restore-report.json` and `evidence/rc-07/RC-07-EVIDENCE.md`.

## 13. Presentation contingency — 12/12

No additional service or production provisioning is required.

### T-1 day

- take the write-frozen pre-presentation backup;
- restore it once into disposable/replacement infrastructure if time permits;
- confirm the complete backup-set verification report against the restored snapshot;
- store the encrypted primary and separate copy;
- prepare the local fallback checkout and confirm dependencies are installed.

### T-60 minutes

- open `https://repassa-serasa-experian.vercel.app/` and the health endpoint;
- confirm direct backend `https://repassa-serasa-experian.onrender.com/api/v1/health` returns `{"status":"ok"}`;
- sign in once with the pre-approved synthetic demonstration accounts. Do not use real student data.

### T-15 minutes and T-2 minutes

- manually warm Render with `/api/v1/health` and one catalog request;
- keep the health tab open during the presentation;
- avoid unnecessary refreshes that create a cold-start delay at a bad moment.

### Fallback order

1. continue with hosted production if only a brief cold start occurs;
2. switch to the controlled local disposable stack (`node tests/live/start-disposable-stack.mjs`) with synthetic data;
3. if both interactive paths fail, play the approved original promotional film at `video/repassa-promo/out/repassa-promo-audio-final.mp4` and narrate the product flow.

## 14. Remaining operational risks

1. **No atomic cross-system snapshot:** database and object backups are separate. Write freezing plus immediate sequential exports minimizes but does not eliminate skew.
2. **Free Supabase backup absence:** recovery depends on owner discipline and encrypted off-site copies.
3. **Human-operated process:** weekly backups can be forgotten; the pre-presentation backup is the most important control.
4. **Small-scale validation:** synthetic RC-07 data is tiny; production timing must be re-measured after the first real owner-approved backup.
5. **Replacement-project setup is manual:** project/bucket creation, secret placement and Render/Vercel environment changes cannot be externally validated without production mutation.
6. **Orphan objects require judgment:** they can represent post-snapshot uploads or incomplete-upload residue; do not delete them automatically.

## 15. RC-07 operational recommendation

**CONDITIONAL GO** for adopting this workflow as the free-tier backup/DR control.

Conditions before relying on it for the presentation:

1. the owner performs one real read-only production backup with explicit approval and verifies the manifests without sharing secrets or real data;
2. the owner stores encrypted primary and separate copies;
3. the owner performs or witnesses one restore rehearsal using that real backup into a fresh replacement/disposable target, never production;
4. the write-freeze and presentation warm-up procedures in §13 are accepted as manual operational controls.

Until those owner actions occur, RC-07 proves the tooling and recovery design on synthetic infrastructure but does **not** claim production backup readiness merely because scripts exist.

## 16. Owner's first real backup + local restore rehearsal

This is the concise acceptance procedure for the first owner-approved production export. It is read-only against production and uses only loopback disposable recovery infrastructure. Do not paste real secret values into chat, Git or tickets. Choose paths on an encrypted owner-controlled drive; `E:\Repassa-Backups` below is an example, not a requirement.

### Step 1 — open PowerShell in the repository and define non-secret paths/identifiers

```powershell
cd C:\path\to\Repassa-Serasa-Experian
$BackupRoot = 'E:\Repassa-Backups\first-real-backup'
$RehearsalRoot = "$BackupRoot\local-rehearsal"
$PgRootCert = 'E:\Repassa-Backups\supabase-root-ca.cer'
New-Item -ItemType Directory -Force -Path $BackupRoot, $RehearsalRoot | Out-Null

# Non-secret identity copied from the production Connect string/project URL; no passwords here.
$env:REPASSA_PRODUCTION_DATABASE_HOST = '<production-db-host>'
$env:REPASSA_PRODUCTION_DATABASE_PORT = '5432'
$env:REPASSA_PRODUCTION_DATABASE_NAME = 'postgres'
$env:REPASSA_PRODUCTION_DATABASE_USER = '<production-db-user>'
$env:REPASSA_PRODUCTION_SUPABASE_URL = 'https://<production-project-ref>.supabase.co'
```

Confirm `$PgBin` and `$PgRootCert` exist. The root CA certificate comes from Supabase Database Settings; production direct connection is preferred, with Session pooler only as the documented IPv4 fallback.

### Step 2 — enter production secrets through hidden input

```powershell
$secure = Read-Host 'DATABASE_URL' -AsSecureString
$env:DATABASE_URL = [System.Net.NetworkCredential]::new('', $secure).Password
Remove-Variable secure

$secure = Read-Host 'SUPABASE_SERVICE_ROLE_KEY' -AsSecureString
$env:SUPABASE_SERVICE_ROLE_KEY = [System.Net.NetworkCredential]::new('', $secure).Password
Remove-Variable secure

$env:SUPABASE_URL = 'https://<production-project-ref>.supabase.co'
$env:SUPABASE_STORAGE_BUCKET = 'repassa-uploads'
```

### Step 3 — pause demo writes and run the two read-only exports

```powershell
node backend\scripts\backup\backup-database.mjs `
  --out "$BackupRoot\db" `
  --pg-bin $PgBin `
  --ssl-root-cert $PgRootCert `
  --label first-real

node backend\scripts\backup\backup-storage.mjs `
  --out "$BackupRoot\storage"
```

If either exits nonzero, stop. Do not mix that incomplete export with verified backups.

### Step 4 — identify the produced manifests

```powershell
$DbManifest = Get-ChildItem "$BackupRoot\db\repassa-db-*.manifest.json" |
  Sort-Object Name | Select-Object -Last 1
$DbManifestData = Get-Content $DbManifest.FullName -Raw | ConvertFrom-Json
$Dump = Join-Path $DbManifest.DirectoryName $DbManifestData.dump.file
$StorageManifest = Get-ChildItem "$BackupRoot\storage\repassa-storage-*.manifest.json" |
  Sort-Object Name | Select-Object -Last 1
```

### Step 5 — start a loopback disposable PostgreSQL cluster and Storage double

If port `55439` or `55440` is already in use, choose a different free loopback port and update both the process argument and corresponding restore URL consistently.

```powershell
$env:LOCAL_STORAGE_SERVICE_KEY = -join ((1..48) | ForEach-Object {
  [char](Get-Random -Minimum 97 -Maximum 123)
})

$PgOut = "$RehearsalRoot\pg.out.log"
$PgErr = "$RehearsalRoot\pg.err.log"
$PgProcess = Start-Process -FilePath 'node' `
  -ArgumentList @('backend\test\helpers\pg-daemon.mjs','55439',"`"$RehearsalRoot\pg`"") `
  -WorkingDirectory (Get-Location).Path `
  -RedirectStandardOutput $PgOut -RedirectStandardError $PgErr `
  -PassThru -WindowStyle Hidden

$StorageOut = "$RehearsalRoot\storage.out.log"
$StorageErr = "$RehearsalRoot\storage.err.log"
$StorageProcess = Start-Process -FilePath 'node' `
  -ArgumentList @('tests\backup\local-storage-double.mjs','--port','55440') `
  -WorkingDirectory (Get-Location).Path `
  -RedirectStandardOutput $StorageOut -RedirectStandardError $StorageErr `
  -PassThru -WindowStyle Hidden

Start-Sleep -Seconds 15
if ($PgProcess.HasExited) { Get-Content $PgErr; throw 'disposable PostgreSQL failed' }
if ($StorageProcess.HasExited) { Get-Content $StorageErr; throw 'local Storage double failed' }

$env:RESTORE_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:55439/repassa_test'
$env:RESTORE_SUPABASE_URL = 'http://127.0.0.1:55440'
$env:RESTORE_SUPABASE_SERVICE_ROLE_KEY = $env:LOCAL_STORAGE_SERVICE_KEY
$env:RESTORE_SUPABASE_STORAGE_BUCKET = 'repassa-uploads'
```

The PostgreSQL credentials above are fixed disposable local-test credentials, not production secrets. Both services bind only to `127.0.0.1`. The Storage double is in-memory and disappears when stopped; it is a rehearsal control, not a production emulator.

### Step 6 — restore the real backup into the loopback targets

```powershell
node backend\scripts\backup\restore-database.mjs `
  --dump $Dump `
  --manifest $DbManifest.FullName `
  --out "$RehearsalRoot\reports" `
  --target-kind disposable `
  --expected-host 127.0.0.1 `
  --pg-bin $PgBin

cd backend
$env:DATABASE_URL = $env:RESTORE_DATABASE_URL
node node_modules\prisma\build\index.js migrate deploy
cd ..

node backend\scripts\backup\restore-storage.mjs `
  --storage-manifest $StorageManifest.FullName `
  --out "$RehearsalRoot\reports" `
  --target-kind disposable `
  --expected-host 127.0.0.1
```

### Step 7 — verify the complete backup set against the restored snapshot

```powershell
node backend\scripts\backup\verify-backup-set.mjs `
  --database-manifest $DbManifest.FullName `
  --storage-manifest $StorageManifest.FullName `
  --database-role restored `
  --out "$RehearsalRoot\reports" `
  --pg-bin $PgBin
```

Only after this passes should the backup directory be called a complete verified backup set. Review any orphan-object warning before deciding what it means; do not delete production objects.

### Step 8 — stop rehearsal processes and control temporary data

```powershell
Stop-Process -Id @($PgProcess.Id, $StorageProcess.Id) -Force

# If a forced stop leaves a disposable postgres child behind, stop only processes
# whose command line contains this rehearsal directory. Do not use this pattern
# against production or any other database path.
Get-CimInstance Win32_Process -Filter "name='postgres.exe'" |
  Where-Object { $_.CommandLine -like "*$RehearsalRoot*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

The rehearsal database and downloaded production-derived objects are sensitive. Keep `$RehearsalRoot` inside encrypted owner-controlled storage while needed. After the owner confirms the reports, delete the rehearsal directory as an explicit owner action:

```powershell
Remove-Item $RehearsalRoot -Recurse -Force
```

Keep the original verified `db` and `storage` export directories in encrypted storage; do not delete them as part of rehearsal cleanup.

### Step 9 — clear session variables

```powershell
Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
Remove-Item Env:RESTORE_DATABASE_URL -ErrorAction SilentlyContinue
Remove-Item Env:SUPABASE_SERVICE_ROLE_KEY -ErrorAction SilentlyContinue
Remove-Item Env:RESTORE_SUPABASE_SERVICE_ROLE_KEY -ErrorAction SilentlyContinue
Remove-Item Env:LOCAL_STORAGE_SERVICE_KEY -ErrorAction SilentlyContinue
Remove-Item Env:REPASSA_PRODUCTION_DATABASE_HOST -ErrorAction SilentlyContinue
Remove-Item Env:REPASSA_PRODUCTION_DATABASE_PORT -ErrorAction SilentlyContinue
Remove-Item Env:REPASSA_PRODUCTION_DATABASE_NAME -ErrorAction SilentlyContinue
Remove-Item Env:REPASSA_PRODUCTION_DATABASE_USER -ErrorAction SilentlyContinue
Remove-Item Env:REPASSA_PRODUCTION_SUPABASE_URL -ErrorAction SilentlyContinue
```

Record only non-secret results: date, artifact sizes, checksums, duration, pass/fail and any orphan count. Do not paste connection strings, service keys, dumps, production images or personal data into the PR or chat.
