#!/bin/bash
# Escribe los usuarios de Sistemas (miembros de los grupos de AD indicados) en la carpeta de datos
# de Activos, para que la sincronización con OCS no les asigne los equipos que preparan.
# Corre en ARAPP12, que está unido al dominio: usa SSSD ("getent group") con la cuenta de máquina,
# sin credenciales propias. Grupos separados por espacio en SISTEMAS_AD_GROUPS.
set -euo pipefail

GROUPS_TO_READ="${SISTEMAS_AD_GROUPS:-arr-itac-it@ad.itac.com.ar}"
OUTPUT="${SISTEMAS_AD_OUTPUT:-/srv/docker/apps/control-entrega-activos/data/sistemas-ad.txt}"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

for group in $GROUPS_TO_READ; do
  if ! entry="$(getent group "$group")"; then
    echo "No se encontró el grupo $group en AD" >&2
    exit 1
  fi
  echo "$entry" | cut -d: -f4 | tr ',' '\n'
done | sed 's/@.*//' | tr '[:upper:]' '[:lower:]' | sed '/^$/d' | sort -u > "$TMP"

if [ ! -s "$TMP" ]; then
  echo "Los grupos no devolvieron miembros; se conserva la lista anterior" >&2
  exit 1
fi

install -m 0644 "$TMP" "$OUTPUT"
echo "Usuarios de Sistemas: $(wc -l < "$OUTPUT")"
