-- Primer usuario que informó OCS para el equipo (normalmente alguien de Sistemas). Si OCS
-- informa otro usuario mientras el equipo está disponible, la sincronización lo pasa a asignado.
ALTER TABLE "equipment" ADD COLUMN "ocs_first_user" TEXT;
