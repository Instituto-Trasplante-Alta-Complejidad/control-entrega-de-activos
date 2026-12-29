#!/bin/bash
# Escribe el directorio de usuarios del AD (usuario -> nombre, descripción, departamento, oficina) en la
# carpeta de datos de Activos, para completar "Apellido y Nombre" y "Sector" de los equipos.
# Corre en ARAPP12 con su cuenta de máquina (keytab de SSSD): sin credenciales propias, solo lectura.
set -euo pipefail

REALM="${AD_REALM:-AD.ITAC.COM.AR}"
PRINCIPAL="${AD_MACHINE_PRINCIPAL:-$(hostname -s | tr '[:lower:]' '[:upper:]')\$@${REALM}}"
LDAP_URI="${AD_LDAP_URI:-ldap://ardc01.ad.itac.com.ar}"
BASE_DN="${AD_USERS_BASE:-OU=AR,DC=ad,DC=itac,DC=com,DC=ar}"
OUTPUT="${DIRECTORIO_AD_OUTPUT:-/srv/docker/apps/control-entrega-activos/data/directorio-ad.json}"

export KRB5CCNAME="$(mktemp)"
LDIF="$(mktemp)"
trap 'kdestroy -q 2>/dev/null || true; rm -f "$KRB5CCNAME" "$LDIF"' EXIT

kinit -k "$PRINCIPAL"
# Usuarios activos (sin las cuentas deshabilitadas), paginado.
ldapsearch -LLL -o ldif-wrap=no -E pr=500/noprompt -Y GSSAPI -Q -H "$LDAP_URI" -b "$BASE_DN" \
  "(&(objectCategory=person)(objectClass=user)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))" \
  sAMAccountName displayName description department physicalDeliveryOfficeName > "$LDIF"

python3 - "$LDIF" "$OUTPUT" <<'PY'
import base64, json, os, sys, tempfile

source, output = sys.argv[1], sys.argv[2]
users, entry = {}, {}

def flush():
    sam = entry.get("sAMAccountName", "").strip().lower()
    if sam:
        users[sam] = {
            "name": entry.get("displayName", "").strip(),
            "department": entry.get("department", "").strip(),
            "description": entry.get("description", "").strip(),
            "office": entry.get("physicalDeliveryOfficeName", "").strip(),
        }

with open(source, encoding="utf-8") as handle:
    for line in handle:
        line = line.rstrip("\n")
        if not line:
            flush(); entry = {}; continue
        if line.startswith("#") or ":" not in line:
            continue
        key, _, value = line.partition(":")
        if value.startswith(":"):  # "attr:: base64" (texto con acentos)
            value = base64.b64decode(value[1:].strip()).decode("utf-8", "replace")
        entry[key] = value.strip()
flush()

if len(users) < 50:
    sys.exit(f"Solo {len(users)} usuarios: se conserva el directorio anterior")
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(output))
with os.fdopen(fd, "w", encoding="utf-8") as handle:
    json.dump(users, handle, ensure_ascii=False, sort_keys=True)
os.chmod(tmp, 0o644)
os.replace(tmp, output)
print(f"Directorio AD: {len(users)} usuarios")
PY
