# Integración OCS, dashboard y alertas

## Objetivo

La aplicación consulta directamente la API de OCS Inventory y actualiza los
datos técnicos del inventario. No depende del archivo Excel que se utilizaba
para la exportación manual.

La sincronización se ejecuta automáticamente cada hora (`OCS_SYNC_INTERVAL_HOURS`) y también puede
iniciarse desde el dashboard por un administrador.

## Datos que OCS puede actualizar

- identificador OCS y hostname/activo;
- último usuario detectado (solo en notebooks; en puestos fijos no se sincroniza);
- marca, modelo y número de serie;
- procesador, RAM y almacenamiento;
- sistema operativo;
- fecha del último reporte.

OCS **no modifica** la persona asignada, el sector, la sede, el plano, los
comentarios ni los periféricos. Cada cambio técnico se registra en
`equipment_change_log` con origen `ocs`.

## Fichas duplicadas

Antes de vincular, cada sincronización busca fichas de la app que representen el
mismo equipo: mismo número de activo (sin distinguir mayúsculas ni sufijo de
dominio) o mismo ID de OCS. Se conserva la que reportó a OCS más recientemente;
las demás se borran, pasando antes su historial de cambios y sus puntos de mapa
a la ficha que queda, con constancia en `audit_log` (`borrado_duplicado_ocs`,
con los datos de la ficha borrada). Una ficha duplicada con entregas nunca se
borra: queda informada en `ocs_sync_log.error_details` (`equipment_duplicates`)
para resolverla a mano. El número de serie no se usa para esto. Se desactiva
con `OCS_DEDUPE_EQUIPMENT=false`.

## Baja y borrado automáticos

Se aplican al final de cada sincronización, solo a equipos vinculados a OCS:

- **más de 60 días sin reportar** (`OCS_BAJA_AFTER_DAYS`): el equipo pasa a
  `baja` y se guarda su estado anterior en `auto_baja_previous_status`;
- **vuelve a reportar** después de una baja automática: recupera su estado
  anterior. Las bajas manuales nunca se revierten, y un cambio manual de estado
  anula la baja automática;
- **más de 365 días sin reportar** (`OCS_DELETE_AFTER_DAYS`): el equipo se
  borra si no tiene entregas asociadas, y queda constancia en `audit_log`
  (`borrado_automatico_ocs`). Si tiene entregas, queda en `baja` para conservar
  el historial de contratos.

Un equipo sin fecha de reporte, o cuya ficha comparte activo o ID de OCS con otra, no se da de baja ni se borra. Si en una corrida
falla la lectura de más del 10 % de los equipos, no se aplica ninguna de estas
reglas. El detalle de cada corrida queda en `ocs_sync_log.error_details`
(`lifecycle`). Cada regla se desactiva con el valor `0`.

## Asociación segura

El orden de asociación es:

1. identificador OCS;
2. hostname/número de activo único;
3. número de serie válido y único.

Las coincidencias ambiguas se omiten y se registran como advertencias.

## Alta y asignación automáticas

- **Alta:** con `OCS_CREATE_MISSING=true` (valor en `compose.yml`), un equipo que
  aparece en OCS y no está en la app se da de alta como `disponible`, siempre que
  su nombre sea de inventario (`OCS_CREATE_NAME_PATTERN`, por defecto
  `^AR2150[LD]\d+$`) y haya reportado dentro del plazo de baja (60 días). Los
  demás se informan como descubiertos. Desde Nueva entrega también se puede dar de
  alta un equipo puntual desde OCS.
- **Usuarios de Sistemas:**
  - cuentas `adm.*`;
  - miembros de los grupos de Sistemas en AD, leídos de `sistemas-ad.txt` en la carpeta de
    datos. Ese archivo lo escribe cada hora ARAPP12 (unido al dominio, vía SSSD y sin
    credenciales propias) con `deploy/sistemas-ad.sh` y el timer
    `deploy/systemd/activos-sistemas-ad.timer`. Grupos en `SISTEMAS_AD_GROUPS`;
  - miembros de `/ARR-ITAC-IT` que entraron a Activos (Keycloak informa su usuario de AD);
  - la lista `OCS_IT_USERS`.
- **Alta con usuario:** si el usuario que informa OCS para un equipo nuevo no es de
  Sistemas, el equipo ya está entregado y se da de alta como `asignado` a ese usuario.
- **Asignación:** un equipo `disponible` que informa un usuario que no es de Sistemas
  pasa a `asignado` (queda en `equipment_change_log`).
- **Devoluciones:** cuando un equipo vuelve a `disponible` a mano, se anota el usuario
  que informa OCS en ese momento (`ocs_return_user`) y no se le reasigna; se asigna
  recién cuando aparece otra persona.

## Último usuario

`USERID` de OCS es el usuario con la sesión abierta en el momento del inventario. Si el
inventario se hace sin nadie logueado (al encender o con la pantalla de inicio), llega vacío
y la app conserva el valor anterior. Para tener siempre el último que inició sesión, en OCS se
configura una clave de registro (Gestión/Configuración → Registro → Agregar):

- Nombre: `LastLoggedOnUser`
- Rama: `HKEY_LOCAL_MACHINE`
- Clave: `SOFTWARE\Microsoft\Windows\CurrentVersion\Authentication\LogonUI`
- Valor: `LastLoggedOnSAMUser`

La sincronización lee la sección `registry` y usa ese valor cuando `USERID` llega vacío.

## Año aproximado y uso de disco

- **Año aprox.** (`year_estimate`): el más antiguo entre el año de la fecha del BIOS y el del
  alta del agente en OCS (`DEVICEID`). Es aproximado: el BIOS cambia de fecha si se
  actualiza y el alta, si se reinstala el equipo.
- **Disco ocupado** (`storage_used_percent`): % usado de la unidad del sistema (C:), según
  las unidades lógicas de OCS. Con 90 % o más (`DISK_FULL_PERCENT`) aparece una alerta.
- En Alertas, la pestaña "Buscar equipos" filtra por RAM, año, disco ocupado, tipo de
  disco, tipo de equipo y estado, y exporta a Excel.

## Nombre y sector desde el AD

- ARAPP12 exporta cada hora el directorio de usuarios activos del AD con `deploy/directorio-ad.sh`
  (mismo timer `activos-sistemas-ad`): `sAMAccountName` → `displayName` (nombre completo),
  `department` (sector) y `physicalDeliveryOfficeName` (oficina), en `data/directorio-ad.json`.
  Usa la cuenta de máquina de ARAPP12 (keytab de SSSD + `ldapsearch` GSSAPI): sin credenciales.
- En cada sincronización, para los equipos **asignados** cuyo usuario de OCS no es de Sistemas, se
  completan "Apellido y Nombre" (`assigned_to`) y "Sector" (`department`) si están vacíos, y se
  mantienen actualizados los que ya completó el AD (`assigned_to_from_ad`, `department_from_ad`).
  Lo cargado a mano o por contrato apaga esa marca y no se pisa. Cada cambio queda en el historial
  con origen `ad`.
- **Sector:** el primer campo con valor de `OCS_AD_SECTOR_FIELDS` (por defecto `description`, el campo
  "Descripción" de la pestaña General, y si no `department`), unificado con `server/sector-map.json`
  (por ejemplo "Medical" → "Médico", "RRHH/IT" → "Sistemas").
- Los usuarios cuyo departamento o descripción es de Sistemas (`OCS_IT_DEPARTMENTS`, por defecto
  "RRHH/IT,Sistemas") cuentan como Sistemas.
- Cuentas compartidas (`OCS_GENERIC_USER_PATTERN`, por defecto `^argu-`): se completa el sector pero
  no el nombre.
- `OCS_AD_APPLY=false` deja la regla en previsualización: lo que se completaría queda en
  `ocs_sync_log.error_details.ad_directory`, sin escribir nada.

## Escáneres

Los equipos con activo `AR2150E…` son escáneres (tipo `escaner`): se muestran en "Impresoras y
escáneres" y no cuentan en Stock, alertas, Buscar equipos ni en los totales del Dashboard.

## IP y etiquetas QR

- **IP** (`ip_address`): `hardware.IPADDR` de OCS, actualizada en cada sincronización.
- **QR:** cada equipo tiene un código aleatorio (`qr_token`). El QR apunta a
  `/activos/qr/<código>`, una página pública (sin login) que muestra el número de equipo y la
  IP. Desde ahí, "Sistemas: cambiar estado" abre `/activos/qr/<código>/gestion`, que pide login
  y permite cambiar el estado (solo `/ARR-ITAC-IT`); el cambio queda en el historial con origen
  `qr`. Las etiquetas se imprimen desde "Imprimir QR".

## RAM

Se informa la RAM instalada: la suma de los módulos (`memories`). `hardware.MEMORY`
es la RAM visible para Windows, que descuenta la memoria de video integrada (un
equipo de 8 GB aparece con 6991 MB), y solo se usa si OCS no trae módulos.

## Fichas duplicadas

Antes de vincular, cada sincronización busca fichas de la app que representen el
mismo equipo: mismo número de activo (sin distinguir mayúsculas ni sufijo de
dominio) o mismo ID de OCS. Se conserva la que reportó a OCS más recientemente;
las demás se borran, pasando antes su historial de cambios y sus puntos de mapa
a la ficha que queda, con constancia en `audit_log` (`borrado_duplicado_ocs`,
con los datos de la ficha borrada). Una ficha duplicada con entregas nunca se
borra: queda informada en `ocs_sync_log.error_details` (`equipment_duplicates`)
para resolverla a mano. El número de serie no se usa para esto. Se desactiva
con `OCS_DEDUPE_EQUIPMENT=false`.

## Baja y borrado automáticos

Se aplican al final de cada sincronización, solo a equipos vinculados a OCS:

- **más de 60 días sin reportar** (`OCS_BAJA_AFTER_DAYS`): el equipo pasa a
  `baja` y se guarda su estado anterior en `auto_baja_previous_status`;
- **vuelve a reportar** después de una baja automática: recupera su estado
  anterior. Las bajas manuales nunca se revierten, y un cambio manual de estado
  anula la baja automática;
- **más de 365 días sin reportar** (`OCS_DELETE_AFTER_DAYS`): el equipo se
  borra si no tiene entregas asociadas, y queda constancia en `audit_log`
  (`borrado_automatico_ocs`). Si tiene entregas, queda en `baja` para conservar
  el historial de contratos.

Un equipo sin fecha de reporte, o cuya ficha comparte activo o ID de OCS con otra, no se da de baja ni se borra. Si en una corrida
falla la lectura de más del 10 % de los equipos, no se aplica ninguna de estas
reglas. El detalle de cada corrida queda en `ocs_sync_log.error_details`
(`lifecycle`). Cada regla se desactiva con el valor `0`.

## Asociación segura

El orden de asociación es:

1. identificador OCS;
2. hostname/número de activo único;
3. número de serie válido y único.

Las coincidencias ambiguas se omiten y se registran como advertencias.

## Alta y asignación automáticas

- **Alta:** con `OCS_CREATE_MISSING=true` (valor en `compose.yml`), un equipo que
  aparece en OCS y no está en la app se da de alta como `disponible`, siempre que
  su nombre sea de inventario (`OCS_CREATE_NAME_PATTERN`, por defecto
  `^AR2150[LD]\d+$`) y haya reportado dentro del plazo de baja (60 días). Los
  demás se informan como descubiertos. Desde Nueva entrega también se puede dar de
  alta un equipo puntual desde OCS.
- **Primer usuario:** al dar de alta un equipo se guarda el primer usuario que
  informa OCS (`ocs_first_user`, normalmente alguien de Sistemas).
- **Asignación:** si un equipo `disponible` informa otro usuario, pasa a `asignado`
  (a ese usuario, si no tenía a quién). Queda en `equipment_change_log`.
- Cuando un equipo vuelve a `disponible` a mano (devolución), el usuario actual pasa
  a ser el nuevo punto de partida.

## Frecuencia y alertas

- sincronización: cada hora;
- alerta OCS: más de 24 horas sin reporte;
- alerta OCS crítica: más de 7 días sin reporte;
- reporte específico: más de 30 días sin reporte;
- hardware: RAM menor a 8 GB, disco HDD o sistema operativo antiguo;
- calidad de datos: series faltantes y activos/series duplicados;
- operación: entregas pendientes antiguas (el stock bajo de componentes no genera alertas).

Los valores se pueden ajustar mediante las variables de entorno documentadas
en `.env.example`.

La página **Reportes técnicos** permite descargar dos Excel: equipos con más de
30 días sin reportar y candidatos a renovación. Como el inventario no posee una
fecha de compra confiable, el segundo listado estima prioridad mediante RAM,
tipo de disco, sistema operativo y familia/generación del procesador, mostrando
siempre los motivos utilizados.

## Ejecución manual en ARAPP12

Desde `/opt/docker/apps/control-entrega-activos`:

```bash
sudo docker compose --profile tools run --rm ocs-sync
```

También se puede usar el botón **Sincronizar OCS** del dashboard. Solamente un
administrador puede iniciarla. Un bloqueo global en PostgreSQL evita que se
ejecuten dos sincronizaciones al mismo tiempo, incluso desde contenedores
distintos.

## Diagnóstico

```bash
sudo docker logs --since 30m control-entrega-activos

sudo docker compose --profile tools run --rm ocs-sync
```

El resultado de cada corrida queda en `ocs_sync_log`, incluyendo cantidades
procesadas, actualizadas, omitidas y errores de muestra.

## Red y seguridad

El contenedor de la aplicación se conecta a una red Docker de salida exclusiva
para consultar `inventario.ad.itac.com.ar`. La API OCS actual usa HTTP sin
credenciales. Si en el futuro se habilita autenticación Basic, debe preferirse
HTTPS y guardar usuario/contraseña como Docker secrets; nunca deben incluirse
en Git ni enviarse al navegador.
