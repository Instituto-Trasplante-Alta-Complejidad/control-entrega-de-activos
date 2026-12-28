-- La asignación automática pasa a basarse en si el usuario de OCS es de Sistemas, no en el
-- primer usuario. La columna guarda ahora solo el usuario que devolvió el equipo (para no
-- reasignárselo); los valores anteriores eran "primer usuario" y se descartan.
ALTER TABLE "equipment" RENAME COLUMN "ocs_first_user" TO "ocs_return_user";
UPDATE "equipment" SET "ocs_return_user" = NULL;
