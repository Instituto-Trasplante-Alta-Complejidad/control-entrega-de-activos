-- Marca los campos que completó el AD: esos se mantienen actualizados con el AD; si alguien los
-- edita a mano (o los carga un contrato), la marca se apaga y el AD ya no los toca.
ALTER TABLE "equipment" ADD COLUMN "assigned_to_from_ad" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "equipment" ADD COLUMN "department_from_ad" BOOLEAN NOT NULL DEFAULT false;
