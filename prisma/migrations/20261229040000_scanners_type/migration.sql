-- Los escáneres (activo AR2150E...) pasan a su propio tipo y se muestran en Impresoras.
UPDATE "equipment" SET "type" = 'escaner' WHERE upper("asset_number") LIKE 'AR2150E%';
