-- PDF adjunto a la entrega, visible en Contratos.
ALTER TABLE "delivery" ADD COLUMN "document_url" TEXT;
ALTER TABLE "delivery" ADD COLUMN "document_name" TEXT;

-- Baja automática por falta de reporte OCS: se guarda el estado previo para restaurarlo
-- si el equipo vuelve a reportar. Las bajas manuales dejan estas columnas en NULL.
ALTER TABLE "equipment" ADD COLUMN "auto_baja_previous_status" TEXT;
ALTER TABLE "equipment" ADD COLUMN "auto_baja_at" TEXT;
