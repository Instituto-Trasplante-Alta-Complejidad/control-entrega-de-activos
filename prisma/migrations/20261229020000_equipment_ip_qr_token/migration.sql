-- IP informada por OCS y código aleatorio por equipo para el QR público (no se puede adivinar,
-- así nadie recorre los equipos cambiando un número en la dirección).
ALTER TABLE "equipment" ADD COLUMN "ip_address" TEXT;
ALTER TABLE "equipment" ADD COLUMN "qr_token" TEXT DEFAULT replace((gen_random_uuid())::text, '-'::text, ''::text);
UPDATE "equipment" SET "qr_token" = replace((gen_random_uuid())::text, '-'::text, ''::text) WHERE "qr_token" IS NULL;
CREATE UNIQUE INDEX "equipment_qr_token_key" ON "equipment"("qr_token");
