-- OPS-01: explicit optimistic-concurrency token for staff material edits.
-- Existing rows start at 0; every material mutation increments the value in
-- the same transaction as the state/metadata change.
ALTER TABLE "materials"
    ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;
