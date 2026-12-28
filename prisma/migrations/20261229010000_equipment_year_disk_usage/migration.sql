-- Datos de OCS para filtrar equipos: año aproximado (BIOS / alta en OCS), fecha del BIOS y
-- porcentaje ocupado de la unidad del sistema.
ALTER TABLE "equipment" ADD COLUMN "year_estimate" INTEGER;
ALTER TABLE "equipment" ADD COLUMN "bios_date" TEXT;
ALTER TABLE "equipment" ADD COLUMN "storage_used_percent" DOUBLE PRECISION;
