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
- Use SSL (`sslmode=require` is the script default for non-loopback targets).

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
# Choose an encrypted owner-controlled drive/container outside every Git worktree.

# 1. Database
node backend\scripts\backup\backup-database.mjs `
  --out "$BackupRoot\db" `
  --pg-bin $PgBin `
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

## 5. Encryption, copies and retention

The scripts deliberately do not encrypt artifacts themselves; encryption is an owner-controlled storage decision.

Minimum acceptable arrangement:

1. primary backup directory on a BitLocker-protected or otherwise owner-controlled encrypted drive/container;
2. one separate encrypted copy under owner control (for example another encrypted drive or a cloud location protected by client-side encryption);
3. no unencrypted copy in Downloads, Desktop, a repository worktree, chat attachments or shared team folders.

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
  --pg-bin $PgBin
```

For a remote replacement database, the script requires typing `RESTAURAR` interactively. It verifies manifest checksum/size before connecting, filters only the pre-existing `public` schema wrapper through `pg_restore --use-list`, restores in one transaction, verifies exact table counts and migration names, checks required constraints/indexes and writes a restore report.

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
5. use the replacement project's service-role key, not a key pasted into chat.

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
  --out "$BackupRoot\restore-verification"
```

The script verifies each local object checksum before upload, uploads with no-overwrite mode, downloads each restored object and verifies byte count plus SHA-256. Any failure is written to the report and returns a failing exit code.

## 8. Cross-check database-to-object consistency

After both restores, run the read-only relationship check against the recovered database:

```powershell
node backend\scripts\backup\verify-backup-set.mjs `
  --storage-manifest $StorageManifest.FullName `
  --out "$BackupRoot\restore-verification" `
  --pg-bin $PgBin
```

Fatal conditions:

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

- PostgreSQL logical restore core time: **0.112 seconds** for the small synthetic dataset;
- complete synthetic harness wall time including two disposable clusters, migrations, backups, resume verification, restores, failure checks, backend build/startup and smoke probes: **18.524 seconds** in the final validation run;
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
- database-referenced object missing from the Storage manifest.

See `evidence/rc-07/rc07-restore-report.json` and `evidence/rc-07/RC-07-EVIDENCE.md`.

## 13. Presentation contingency — 12/12

No additional service or production provisioning is required.

### T-1 day

- take the write-frozen pre-presentation backup;
- restore it once into disposable/replacement infrastructure if time permits;
- confirm the manifest checksum and relationship report;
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
