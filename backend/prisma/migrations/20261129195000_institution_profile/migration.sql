ALTER TABLE "institutions"
    ADD COLUMN "display_name" TEXT,
    ADD COLUMN "logo_key" TEXT;

CREATE UNIQUE INDEX "institutions_logo_key_key" ON "institutions"("logo_key");

ALTER TABLE "institutions"
    ADD CONSTRAINT "institutions_logo_key_fkey"
    FOREIGN KEY ("logo_key") REFERENCES "uploads"("key") ON DELETE SET NULL ON UPDATE CASCADE;
