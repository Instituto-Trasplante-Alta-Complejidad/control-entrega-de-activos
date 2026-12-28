# Control de entrega de activos | ITAC

Aplicación interna de IT para el inventario de equipos, las entregas de notebooks con su
contrato, impresoras, componentes, planos y la sincronización con OCS Inventory.

En producción corre en ARAPP12, en `https://apps.ad.itac.com.ar/activos/`, detrás de
Keycloak (Active Directory) y OAuth2 Proxy. Nació en Base44 y se migró a infraestructura
propia en octubre de 2026; ya no depende de Base44.

## Ramas

- **`main`**: la versión vigente. Es la que se despliega en ARAPP12 y sobre la que se trabaja.
- **`base44-original`**: el código original de Base44, solo como referencia histórica.

## Stack

- React 18 + Vite (interfaz, en `src/`), con componentes shadcn/ui.
- Node.js 24 + Express 5 (API, en `server/`).
- PostgreSQL 17 + Prisma 7 (esquema y migraciones en `prisma/`).
- Keycloak + Active Directory mediante OAuth2 Proxy; administran los miembros de `/ARR-ITAC-IT`.
- Docker Compose (`compose.yml`) para ARAPP12.

## Estructura

| Ruta | Contenido |
|---|---|
| `src/pages/` | Una página por sección: Dashboard, Stock, Nueva entrega, Contratos, Alertas, Reportes, Mapa, Impresoras, etc. |
| `src/api/client.js` | Cliente HTTP del backend (`api.entities`, `api.functions`, `api.uploadFile`). |
| `server/index.js` | API: entidades genéricas, funciones (`/api/functions/*`), subidas y archivos estáticos. |
| `server/auth.js` | Identidad desde los encabezados de OAuth2 Proxy; `requireAdmin`. |
| `server/entity-registry.js` | Entidades y campos que la API permite leer y escribir. |
| `server/ocs-sync.js` | Sincronización con OCS: vinculación, duplicados, baja y borrado automáticos. |
| `server/inventory-insights.js` | Alertas, dashboard y reportes técnicos. |
| `server/contract-template.js` | Texto de la *Normativa corporativa de portátiles* ("Ver contrato"). |
| `server/delivery-pdf.js` | Lectura del PDF firmado de esa normativa para completar una entrega. |
| `scripts/` | Sincronización OCS por consola e importador del export de Base44. |
| `docs/` | Despliegue en ARAPP12, migración de datos e integración con OCS. |

## Funciones principales

- **Nueva entrega:** se sube el PDF de la normativa firmada (por ejemplo, el de DocuSign) y
  se completan solos el empleado, el DNI, el domicilio, la fecha y el equipo, que se busca en
  el inventario por número de activo o de serie. Si el PDF viene firmado, la entrega queda
  como "Firmada". Todo se puede revisar o completar a mano antes de registrar.
- **Contratos:** seguimiento de firmas, "Ver contrato" (normativa lista para imprimir) y
  adjuntar o reemplazar el PDF firmado.
- **Alertas:** panel de resumen (por categoría, reporte a OCS, problemas más frecuentes) y
  lista agrupada por tipo y prioridad. Los equipos en baja no generan alertas.
- **OCS:** sincronización automática cada 24 h; detalle en
  [docs/OCS-INTEGRATION.md](docs/OCS-INTEGRATION.md) (incluye las reglas de duplicados, baja a
  los 60 días y borrado al año).

## Desarrollo

Requiere Node.js 24 y PostgreSQL 17.

```bash
npm ci
cp .env.example .env        # completar DATABASE_URL y lo necesario
npm run db:generate
npx prisma migrate deploy
npm run dev:server          # API en :8080
npm run dev                 # interfaz en :5173 (proxy de /api y /uploads al :8080)
```

Durante el desarrollo puede usarse `DEV_AUTH_BYPASS=true`; el servidor lo ignora cuando
`NODE_ENV=production`.

## Validaciones antes de subir cambios

```bash
npm run db:validate
npm run lint
npm run build
```

Cambios de esquema: agregar una migración nueva en `prisma/migrations/` (sin BOM, en UTF-8);
nunca editar una migración ya aplicada.

## Producción (ARAPP12)

El procedimiento completo está en [docs/DEPLOYMENT-ARAPP12.md](docs/DEPLOYMENT-ARAPP12.md).
En resumen, desde `/opt/docker/apps/control-entrega-activos`:

1. Backup validado de la base.
2. `git fetch` y `git merge --ff-only origin/main`.
3. Guardar la imagen actual con una etiqueta `rollback-AAAAMMDD-HHMMSS`.
4. `sudo docker compose build app`.
5. `sudo docker compose run --rm migrate` (si hay migraciones nuevas).
6. `sudo docker compose up -d --force-recreate app`.
7. Verificar que el contenedor corre la imagen nueva (ID de imagen y algún cambio del commit
   dentro de `/app/server/`), no solo que esté `healthy`.

`compose.yml` espera las redes externas `db-internal` y `proxy`, y los secretos y el
certificado interno bajo `/srv/docker/apps/control-entrega-activos/`. El único servicio
conectado a `proxy` es OAuth2 Proxy: la API y PostgreSQL no quedan publicados.

## Datos sensibles

No subir al repositorio:

- exportaciones JSON o ZIP, contratos firmados ni otros PDF reales;
- contraseñas y secretos OIDC, archivos `.env`;
- imágenes de planos reales;
- copias de la base de datos.
