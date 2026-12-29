import fs from "node:fs";
import pg from "pg";

const { Client } = pg;
const OCS_ADVISORY_LOCK_KEY = 240108;

// Equivalencias de sectores del AD (ver sector-map.json).
const sectorKey = (value) => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const SECTOR_MAP = (() => {
  try {
    const raw = JSON.parse(fs.readFileSync(new URL("./sector-map.json", import.meta.url), "utf8"));
    return Object.fromEntries(Object.entries(raw).filter(([key]) => !key.startsWith("_")).map(([key, value]) => [sectorKey(key), value]));
  } catch {
    return {};
  }
})();
const mapSector = (value) => {
  const key = sectorKey(value);
  return Object.prototype.hasOwnProperty.call(SECTOR_MAP, key) ? SECTOR_MAP[key] : String(value || "").trim();
};
// Sector de una persona del AD: el primer campo de OCS_AD_SECTOR_FIELDS que sea un sector. Se
// ignoran los valores marcados como "" en sector-map.json (Employee, EXTERNAL…) y los textos largos
// (más de 4 palabras, p. ej. descripciones de cuentas de servicio).
const adSector = (entry, config) => {
  for (const field of config.adSectorFields) {
    const sector = mapSector(entry?.[field]);
    if (sector && sector.split(/\s+/).length <= 4) return sector;
  }
  return "";
};
// Cuenta compartida (no es una persona): por nombre de usuario o por su descripción en el AD.
const isGenericAccount = (user, entry, config) => config.genericUserPattern.test(normalizeUser(user))
  || /generic|kiosk|cuenta (para|de servicio)/i.test(String(entry?.description || ""));

const technicalFields = [
  "asset_number",
  "type",
  "username",
  "brand",
  "model",
  "serial_number",
  "processor_model",
  "storage_capacity",
  "storage_type",
  "ram_amount",
  "ram_slots",
  "ram_speed",
  "ram_generation",
  "operating_system",
  "ocs_id",
  "ocs_lastdate",
  "ocs_is_outdated",
  "ocs_days_without_report",
  "year_estimate",
  "bios_date",
  "storage_used_percent",
  "ip_address",
];

// Campos que cambian solos en cada corrida y no cuentan como "actualizado".
const volatileFields = new Set(["ocs_days_without_report", "storage_used_percent", "ip_address"]);

const auditedFields = new Set([
  "asset_number",
  "type",
  "username",
  "brand",
  "model",
  "serial_number",
  "processor_model",
  "storage_capacity",
  "storage_type",
  "ram_amount",
  "ram_slots",
  "ram_speed",
  "ram_generation",
  "operating_system",
  "ocs_is_outdated",
]);

let activeSync = null;

async function acquireGlobalLock() {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const result = await client.query(
    "SELECT pg_try_advisory_lock($1) AS acquired",
    [OCS_ADVISORY_LOCK_KEY],
  );
  if (!result.rows[0]?.acquired) {
    await client.end();
    return null;
  }
  return async () => {
    try {
      await client.query("SELECT pg_advisory_unlock($1)", [OCS_ADVISORY_LOCK_KEY]);
    } finally {
      await client.end();
    }
  };
}

async function releaseGlobalLockSafely(releaseLock) {
  if (!releaseLock) return;
  try {
    await releaseLock();
  } catch (error) {
    console.error("No se pudo liberar el bloqueo global de OCS:", error);
  }
}

function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

// 0 desactiva la regla; un valor inválido usa el valor por defecto.
function daysSetting(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function readOptionalSecret(valueName, fileName) {
  const direct = String(process.env[valueName] || "").trim();
  if (direct) return direct;
  const filePath = String(process.env[fileName] || "").trim();
  if (!filePath) return "";
  return fs.readFileSync(filePath, "utf8").trim();
}

function ocsConfiguration() {
  const baseUrl = String(process.env.OCS_BASE_URL || "").trim().replace(/\/+$/, "");
  if (!baseUrl) throw new Error("OCS_BASE_URL no está configurada");
  return {
    baseUrl,
    user: readOptionalSecret("OCS_USER", "OCS_USER_FILE"),
    password: readOptionalSecret("OCS_PASSWORD", "OCS_PASSWORD_FILE"),
    timeoutMs: positiveNumber(process.env.OCS_TIMEOUT_MS, 20_000),
    concurrency: Math.min(positiveNumber(process.env.OCS_CONCURRENCY, 6), 12),
    warningHours: positiveNumber(process.env.OCS_WARNING_HOURS, 24),
    createMissing: process.env.OCS_CREATE_MISSING === "true",
    bajaAfterDays: daysSetting(process.env.OCS_BAJA_AFTER_DAYS, 60),
    deleteAfterDays: daysSetting(process.env.OCS_DELETE_AFTER_DAYS, 365),
    // Si falla la lectura de demasiados equipos, no se aplican bajas ni borrados en esa corrida.
    maxErrorRatioForLifecycle: 0.1,
    dedupeEquipment: process.env.OCS_DEDUPE_EQUIPMENT !== "false",
    // Alta automática: solo equipos con nombre de inventario que reportaron hace poco (los demás
    // pasarían a baja enseguida). Evita dar de alta servidores, VMs o nombres temporales.
    itGroup: process.env.APP_ADMIN_GROUP || "/ARR-ITAC-IT",
    itUsers: String(process.env.OCS_IT_USERS || "").split(",").map(normalizeUser).filter(Boolean),
    // Departamentos del AD que son Sistemas (sus usuarios cuentan como Sistemas).
    itDepartments: String(process.env.OCS_IT_DEPARTMENTS || "RRHH/IT,Sistemas").split(",").map(sectorKey).filter(Boolean),
    // De qué campos del AD sale el sector, en orden: el primero que tenga valor.
    adSectorFields: String(process.env.OCS_AD_SECTOR_FIELDS || "description,department").split(",").map((field) => field.trim()).filter(Boolean),
    // Cuentas compartidas (no son personas): no se les completa el nombre.
    genericUserPattern: new RegExp(process.env.OCS_GENERIC_USER_PATTERN || "^argu-", "i"),
    // Directorio del AD (usuario -> nombre, departamento) que escribe ARAPP12 cada hora.
    adDirectoryFile: process.env.OCS_AD_DIRECTORY_FILE
      || (process.env.STORAGE_PATH ? `${process.env.STORAGE_PATH.replace(/\/+$/, "")}/directorio-ad.json` : ""),
    // false = previsualización: se registra qué nombres y sectores se completarían, sin escribirlos.
    adApply: process.env.OCS_AD_APPLY === "true",
    itUsersFile: process.env.OCS_IT_USERS_FILE
      || (process.env.STORAGE_PATH ? `${process.env.STORAGE_PATH.replace(/\/+$/, "")}/sistemas-ad.txt` : ""),
    createNamePattern: new RegExp(process.env.OCS_CREATE_NAME_PATTERN || "^AR2150[LD]\\d+$", "i"),
  };
}

function requestHeaders(config) {
  const headers = { Accept: "application/json" };
  if (config.user && config.password) {
    headers.Authorization = `Basic ${Buffer.from(`${config.user}:${config.password}`).toString("base64")}`;
  }
  return headers;
}

async function requestJson(config, endpoint) {
  const url = `${config.baseUrl}/${String(endpoint).replace(/^\/+/, "")}`;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: requestHeaders(config),
        signal: AbortSignal.timeout(config.timeoutMs),
      });
      if (!response.ok) {
        const error = new Error(`OCS respondió HTTP ${response.status} en ${endpoint}`);
        error.retryable = response.status === 429 || response.status >= 500;
        throw error;
      }
      return await response.json();
    } catch (error) {
      lastError = error;
      if (attempt === 2 || error.retryable === false) break;
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function fetchSection(config, computerId, section) {
  const response = await requestJson(config, `computer/${computerId}/${section}`);
  const wrapper = response && typeof response === "object" ? response[String(computerId)] : null;
  return wrapper?.[section] ?? response?.[section] ?? null;
}

function firstRecord(value) {
  if (Array.isArray(value)) return value.find(Boolean) || {};
  return value && typeof value === "object" ? value : {};
}

function parseOcsDate(value) {
  if (!value) return null;
  let normalized = String(value).trim().replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) normalized += "T00:00:00";
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function reportAge(value) {
  const parsed = parseOcsDate(value);
  if (!parsed) return { hours: null, days: null };
  const hours = Math.max(0, (Date.now() - parsed.getTime()) / 3_600_000);
  return { hours, days: hours / 24 };
}

// OCS informa DISKSIZE en MB (MiB): un disco de 240 GB llega como 228934. Se muestra en GB
// decimales, como figura en la etiqueta del disco (240 GB, 512 GB, 1 TB).
function diskSizeInGb(value) {
  const sizeMb = Number(value);
  if (!Number.isFinite(sizeMb) || sizeMb <= 0) return "";
  const gb = (sizeMb * 1024 * 1024) / 1e9;
  if (gb >= 1000) return `${Number((gb / 1000).toFixed(1))} TB`;
  return `${Math.round(gb)} GB`;
}

// El modelo del disco llega en NAME (MODEL suele ser "//./PHYSICALDRIVE0"). La mayoría de los SSD
// no dicen "SSD" en el nombre, así que se reconocen por familia de modelo (relevado en OCS, 2026-12).
const NVME_MODELS = [
  /NVME|\bNVM\b/, /^KINGSTON SNV/, /^SAMSUNG MZ(VL|AL|9)/, /^UMIS RP/, /KIOXIA|^KBG|^KXG/,
  /^SK ?HYNIX[_ ]?(HFS\d+GE|BC|PC)/, /^BC\d{3}/, /^MICRON MTFDK(CD|BA|BB)/, /^INTEL SSDPE/,
  /^WDC? PC SN/, /^WD (GREEN|BLUE|BLACK) SN/, /^ADATA LEGEND/, /^HS-SSD-(FUTURE|WAVE\(P\))/,
];
const SSD_MODELS = [
  /SSD|SOLID/, /^KINGSTON (SA400|SUV|SKC|SEDC)/, /^WDC? WDS/, /^ADATA S[UX]/, /^PNY CS/,
  /^CT\d+(MX|BX)/, /^SAMSUNG MZ7/, /^MICRON MTFDDA/,
];
const HDD_MODELS = [
  /^ST\d{3,5}(DM|LM|VX|NM|DX|VM|AS)/, /^WDC? WD\d/, /^TOSHIBA (DT|MQ|HDW|MG)/, /^HGST/, /^HITACHI/,
  /^SAMSUNG HD\d/, /^MAXTOR/,
];

// "NVMe" | "SSD" | "HDD"; null si hay disco pero el modelo no se reconoce (mejor sin dato que un
// HDD falso); undefined si no hay disco.
function storageType(entry) {
  const name = String(entry.NAME || "").trim().toUpperCase();
  const model = String(entry.MODEL || "").trim().toUpperCase();
  const text = name || (model.startsWith("//") ? "" : model);
  if (!text) return entry && Number(entry.DISKSIZE) > 0 ? null : undefined;
  if (NVME_MODELS.some((pattern) => pattern.test(text))) return "NVMe";
  if (SSD_MODELS.some((pattern) => pattern.test(text))) return "SSD";
  if (HDD_MODELS.some((pattern) => pattern.test(text))) return "HDD";
  return null;
}

const nonFixedStorage = /CD-?ROM|DVD|REMOVABLE|EXTRA[ÍI]BLE|USB|CARD READER|LECTOR|FLASH|FLOPPY/;

// OCS lista todas las unidades (lectoras, pendrives, lectores de tarjetas). Antes se tomaba la
// primera, que muchas veces era la lectora de DVD: capacidad vacía y tipo "HDD". Ahora se elige
// el disco fijo de mayor tamaño.
function primaryStorage(storages) {
  const list = (Array.isArray(storages) ? storages : [storages])
    .filter((entry) => entry && typeof entry === "object");
  const fixed = list.filter((entry) => {
    const text = `${entry.TYPE || ""} ${entry.DESCRIPTION || ""} ${entry.MODEL || ""} ${entry.NAME || ""}`.toUpperCase();
    return Number(entry.DISKSIZE) > 0 && !nonFixedStorage.test(text);
  });
  fixed.sort((a, b) => Number(b.DISKSIZE) - Number(a.DISKSIZE));
  return fixed[0] || {};
}

function validSerial(value) {
  const serial = String(value || "").trim();
  if (!serial) return "";
  const invalid = ["S/N", "NONE", "UNKNOWN", "DEFAULT STRING", "TO BE FILLED BY O.E.M."];
  return invalid.includes(serial.toUpperCase()) ? "" : serial;
}

function normalizeKey(value) {
  return String(value || "").trim().toUpperCase();
}

// Hostname/activo comparable: sin espacios ni sufijo de dominio ("AR2150L012.ad.itac.com.ar" → "AR2150L012").
function assetKey(value) {
  return normalizeKey(value).replace(/\s+/g, "").split(".")[0];
}

function inferType(assetNumber) {
  const key = normalizeKey(assetNumber);
  if (key.startsWith("AR2150L")) return "notebook";
  if (key.startsWith("AR2150E")) return "escaner";
  return "cpu";
}

// Año de una fecha de OCS en cualquiera de sus formatos (dd/mm/aaaa, mm/dd/aaaa, aaaa-mm-dd).
function yearOf(value) {
  const match = String(value || "").match(/(?:^|\D)((?:19|20)\d{2})(?:\D|$)/);
  const year = match ? Number(match[1]) : null;
  return year && year >= 1995 && year <= new Date().getFullYear() ? year : null;
}

// Año aproximado del equipo: el más antiguo entre la fecha del BIOS (cambia si se actualiza el
// BIOS) y el alta del agente en OCS (DEVICEID termina en AAAA-MM-DD-hh-mm-ss; cambia al reinstalar).
function estimateYear(hardware, biosEntry) {
  const deviceYear = yearOf(String(hardware.DEVICEID || "").match(/(\d{4})-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}$/)?.[1]);
  const years = [yearOf(biosEntry.BDATE), deviceYear].filter(Boolean);
  return years.length ? Math.min(...years) : null;
}

// % ocupado de la unidad del sistema (C:, o la unidad fija más grande). OCS informa MB.
function systemDriveUsage(drives) {
  const list = (Array.isArray(drives) ? drives : [drives])
    .filter((drive) => drive && Number(drive.TOTAL) > 0 && !/CD|REMOVABLE|NETWORK/i.test(String(drive.TYPE || "")));
  const drive = list.find((item) => String(item.LETTER || "").toUpperCase().startsWith("C"))
    || list.sort((a, b) => Number(b.TOTAL) - Number(a.TOTAL))[0];
  if (!drive) return null;
  const total = Number(drive.TOTAL);
  const free = Math.min(Math.max(Number(drive.FREE) || 0, 0), total);
  return Math.round(((total - free) / total) * 1000) / 10;
}

// Usuario sin dominio, conservando cómo está escrito ("ITAC\\rgonnph" -> "rgonnph").
function plainUser(value) {
  return String(value || "").trim().split("\\").pop().split("@")[0].trim();
}

// Último usuario que inició sesión: USERID de OCS es el usuario con sesión abierta durante el
// inventario y llega vacío si no había nadie logueado. Por eso se lee también la clave de registro
// LogonUI\LastLoggedOnSAMUser, que OCS recolecta si está configurada en "Registro" con un nombre
// que contenga "LastLogged" (ver docs/OCS-INTEGRATION.md).
function lastLoggedUser(hardware, registry) {
  const current = plainUser(hardware.USERID);
  if (current) return current;
  const entries = (Array.isArray(registry) ? registry : [registry]).filter(Boolean);
  const entry = entries.find((item) => /last.?logged/i.test(String(item.NAME || "")) && String(item.REGVALUE || "").trim());
  return plainUser(entry?.REGVALUE);
}

function normalizeOcsRecord(computerId, hardware, bios, storages, memories, drives = null, registry = null) {
  const biosEntry = firstRecord(bios);
  const storageEntry = primaryStorage(storages);
  const memoryList = Array.isArray(memories) ? memories : [];
  const validMemories = memoryList.filter((item) => Number(item?.CAPACITY) > 0);
  const firstMemory = firstRecord(validMemories);
  // RAM instalada = suma de los módulos. hardware.MEMORY es la RAM visible para Windows (resta lo
  // reservado para el video integrado: 8 GB aparecen como 6991 MB) y se usa solo si no hay módulos.
  const installedMb = validMemories.reduce((sum, item) => sum + Number(item.CAPACITY), 0);
  const memoryMb = installedMb > 0 ? installedMb : Number(hardware.MEMORY);
  const memorySpeed = Number(firstMemory.SPEED);
  const assetNumber = String(hardware.NAME || "").trim();
  const lastDate = String(hardware.LASTDATE || "").trim();
  const age = reportAge(lastDate);
  const memoryDescription = `${firstMemory.TYPE || ""} ${firstMemory.DESCRIPTION || ""}`.toUpperCase();
  const generation = memoryDescription.match(/DDR[2-5]/)?.[0] || "";

  return {
    asset_number: assetNumber,
    type: inferType(assetNumber),
    username: lastLoggedUser(hardware, registry),
    brand: String(biosEntry.SMANUFACTURER || "").trim(),
    model: String(biosEntry.SMODEL || "").trim(),
    serial_number: validSerial(biosEntry.SSN),
    processor_model: String(hardware.PROCESSORT || "").replace(/\s+/g, " ").trim(),
    storage_capacity: diskSizeInGb(storageEntry.DISKSIZE),
    storage_type: storageType(storageEntry),
    ram_amount: ramLabel(memoryMb, installedMb > 0),
    ram_slots: validMemories.length || undefined,
    ram_speed: Number.isFinite(memorySpeed) && memorySpeed > 0 ? `${memorySpeed} MHz` : "",
    ram_generation: generation,
    operating_system: String(hardware.OSNAME || "").trim(),
    ocs_id: Number(computerId),
    ocs_lastdate: lastDate,
    year_estimate: estimateYear(hardware, biosEntry),
    bios_date: String(biosEntry.BDATE || "").trim(),
    storage_used_percent: systemDriveUsage(drives),
    ip_address: String(hardware.IPADDR || "").trim(),
    ocs_is_outdated: age.hours === null,
    ocs_days_without_report: age.days,
  };
}

function addToIndex(index, value, record) {
  const key = normalizeKey(value);
  if (!key) return;
  const records = index.get(key) || [];
  if (!records.some((item) => item.id === record.id)) records.push(record);
  index.set(key, records);
}

function buildIndexes(records) {
  const indexes = { byOcsId: new Map(), byAsset: new Map(), bySerial: new Map() };
  for (const record of records) {
    addToIndex(indexes.byOcsId, record.ocs_id, record);
    addToIndex(indexes.byAsset, assetKey(record.asset_number), record);
    addToIndex(indexes.bySerial, validSerial(record.serial_number), record);
  }
  return indexes;
}

function uniqueMatch(index, value) {
  const matches = index.get(normalizeKey(value)) || [];
  return matches.length === 1 ? { record: matches[0], conflict: false }
    : { record: null, conflict: matches.length > 1 };
}

function findMatch(indexes, candidate) {
  for (const [index, value, method] of [
    [indexes.byOcsId, candidate.ocs_id, "ocs_id"],
    [indexes.byAsset, assetKey(candidate.asset_number), "asset_number"],
    [indexes.bySerial, validSerial(candidate.serial_number), "serial_number"],
  ]) {
    if (!value) continue;
    const match = uniqueMatch(index, value);
    if (match.conflict) return { record: null, method, conflict: true };
    if (match.record) return { record: match.record, method, conflict: false };
  }
  return { record: null, method: null, conflict: false };
}

function comparable(value) {
  return value === null || value === undefined ? "" : String(value).trim();
}

function changedData(existing, candidate) {
  const data = {};
  const audit = [];
  for (const field of technicalFields) {
    const value = candidate[field];
    // Disco presente pero de tipo desconocido: se borra el tipo anterior (antes todo quedaba "HDD").
    if (field === "storage_type" && value === null && existing.storage_type) {
      data.storage_type = null;
      audit.push({ field, before: existing.storage_type, after: "" });
      continue;
    }
    if (value === "" || value === null || value === undefined || Number.isNaN(value)) continue;
    if (comparable(existing[field]) === comparable(value)) continue;
    // Mismo equipo escrito distinto (mayúsculas, sufijo de dominio): no reescribir el activo.
    if (field === "asset_number" && assetKey(existing[field]) === assetKey(value)) continue;
    // El último usuario que informa OCS solo se sincroniza en notebooks; en los puestos fijos
    // cambia todo el tiempo y no identifica a quién está asignado el equipo.
    if (field === "username" && (data.type ?? existing.type) !== "notebook") continue;
    data[field] = value;
    if (auditedFields.has(field)) audit.push({ field, before: existing[field], after: value });
  }
  return { data, audit };
}

async function mapWithConcurrency(items, limit, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index], index);
    }
  });
  await Promise.all(runners);
}

async function updateExisting(prisma, existing, candidate, actor) {
  const { data, audit } = changedData(existing, candidate);
  if (Object.keys(data).length === 0) return { updated: false, record: existing };
  const operations = [prisma.equipment.update({ where: { id: existing.id }, data })];
  if (audit.length > 0) {
    operations.push(prisma.equipmentChangeLog.createMany({
      data: audit.map((change) => ({
        equipment_id: existing.id,
        asset_number: candidate.asset_number || existing.asset_number,
        field_name: change.field,
        old_value: comparable(change.before),
        new_value: comparable(change.after),
        source: "ocs",
        ocs_lastdate: candidate.ocs_lastdate,
        created_by: actor,
      })),
    }));
  }
  const [record] = await prisma.$transaction(operations);
  // Los días sin reporte cambian en cada corrida; no cuentan como "actualizado".
  const updated = Object.keys(data).some((field) => !volatileFields.has(field));
  return { updated, record };
}

const STANDARD_RAM_GB = [1, 2, 3, 4, 6, 8, 12, 16, 20, 24, 32, 48, 64, 96, 128];

function ramLabel(megabytes, fromModules) {
  if (!Number.isFinite(megabytes) || megabytes <= 0) return "";
  const gb = megabytes / 1024;
  if (fromModules) return `${Math.round(gb)} GB`;
  // Sin módulos: la RAM visible queda por debajo de la instalada; se toma el tamaño estándar siguiente.
  return `${STANDARD_RAM_GB.find((size) => size >= gb - 0.05) || Math.round(gb)} GB`;
}

// Usuario de OCS comparable: sin dominio ("ITAC\\juan" o "juan@itac" -> "juan"), en minúsculas.
function normalizeUser(value) {
  return String(value || "").trim().toLowerCase().split("\\").pop().split("@")[0].trim();
}

// Usuarios de Sistemas: cuentas "adm.*", miembros del grupo de IT en AD que entraron a la app (su
// usuario de AD llega por Keycloak en cada ingreso y queda en app_user) y la lista OCS_IT_USERS.
const RETURNED_MARKER = "__devuelto__";

async function loadItUsers(prisma, config, directory = {}) {
  const users = new Set(config.itUsers);
  // Usuarios del AD cuyo departamento es Sistemas (p. ej., "RRHH/IT").
  for (const [user, entry] of Object.entries(directory)) {
    const values = [entry?.department, entry?.description].map(sectorKey);
    if (values.some((value) => config.itDepartments.includes(value))) users.add(normalizeUser(user));
  }
  // Miembros del grupo de Sistemas en AD: ARAPP12 (unido al dominio) los escribe cada hora en este
  // archivo con "getent group"; ver docs/OCS-INTEGRATION.md. Si falta, se usan las otras fuentes.
  if (config.itUsersFile) {
    try {
      const text = await fs.promises.readFile(config.itUsersFile, "utf8");
      for (const line of text.split(/[\r\n,]+/)) {
        const name = normalizeUser(line);
        if (name) users.add(name);
      }
    } catch (error) {
      if (error.code !== "ENOENT") console.error("No se pudo leer la lista de Sistemas de AD:", error.message);
    }
  }
  const appUsers = await prisma.appUser.findMany({ select: { displayName: true, groups: true } });
  for (const user of appUsers) {
    const groups = Array.isArray(user.groups) ? user.groups : [];
    if (groups.includes(config.itGroup)) {
      const name = normalizeUser(user.displayName);
      if (name) users.add(name);
    }
  }
  return users;
}

async function loadDirectory(config) {
  if (!config.adDirectoryFile) return {};
  try {
    return JSON.parse(await fs.promises.readFile(config.adDirectoryFile, "utf8")) || {};
  } catch (error) {
    if (error.code !== "ENOENT") console.error("No se pudo leer el directorio de AD:", error.message);
    return {};
  }
}

// Nombre y sector desde el AD para un equipo asignado a un usuario que no es de Sistemas. Se
// completan los campos vacíos y se mantienen actualizados los que ya completó el AD; lo cargado a
// mano o por contrato (marca *_from_ad apagada) no se toca.
async function applyDirectory(prisma, record, candidate, status, context) {
  const { directory, itUsers, actor, details, config } = context;
  const user = normalizeUser(candidate.username);
  if (!user || status !== "asignado" || isItUser(user, itUsers)) return;
  const entry = directory[user];
  if (!entry) return;
  const wanted = {
    assigned_to: isGenericAccount(user, entry, config) ? "" : String(entry.name || "").trim(),
    department: adSector(entry, config),
  };
  const changes = {};
  for (const field of ["assigned_to", "department"]) {
    const current = String(record[field] || "").trim();
    const ownedByAd = !current || record[`${field}_from_ad`];
    if (ownedByAd && wanted[field] && wanted[field] !== current) {
      changes[field] = wanted[field];
      changes[`${field}_from_ad`] = true;
    }
  }
  const visible = Object.fromEntries(Object.entries(changes).filter(([field]) => !field.endsWith("_from_ad")));
  if (Object.keys(visible).length === 0) return;
  if (details.ad_directory.length < 1000) details.ad_directory.push({ asset: record.asset_number, user, ...visible, applied: config.adApply });
  if (!config.adApply) return;
  await prisma.$transaction([
    prisma.equipment.update({ where: { id: record.id }, data: changes }),
    prisma.equipmentChangeLog.createMany({
      data: Object.entries(visible).map(([field, value]) => ({
        equipment_id: record.id,
        asset_number: record.asset_number,
        field_name: field,
        old_value: String(record[field] || ""),
        new_value: value,
        source: "ad",
        ocs_lastdate: candidate.ocs_lastdate,
        created_by: actor,
      })),
    }),
  ]);
}

function isItUser(user, itUsers) {
  const name = normalizeUser(user);
  return Boolean(name) && (name.startsWith("adm.") || itUsers.has(name));
}

function canAutoCreate(candidate, config) {
  if (!config.createMissing || !config.createNamePattern.test(assetKey(candidate.asset_number))) return false;
  const age = reportAge(candidate.ocs_lastdate);
  const maxDays = config.bajaAfterDays > 0 ? config.bajaAfterDays : 60;
  return age.days !== null && age.days <= maxDays;
}

// Equipo nuevo: si su usuario de OCS no es de Sistemas, ya está entregado y entra como asignado.
function creationData(candidate, itUsers = new Set(), directory = {}, config = null) {
  const data = { ...candidate };
  const deliveredTo = normalizeUser(candidate.username) && !isItUser(candidate.username, itUsers) ? candidate.username : null;
  // Equipo nuevo ya entregado: nombre y sector de la persona desde el AD.
  const person = deliveredTo ? directory[normalizeUser(deliveredTo)] : null;
  const generic = config ? isGenericAccount(deliveredTo, person, config) : false;
  if (person?.name && !generic) Object.assign(data, { assigned_to: person.name, assigned_to_from_ad: true });
  const sector = person && config ? adSector(person, config) : "";
  if (sector) Object.assign(data, { department: sector, department_from_ad: true });
  // El último usuario solo se guarda en notebooks (en puestos fijos cambia todo el tiempo).
  if (data.type !== "notebook") delete data.username;
  return {
    ...data,
    ocs_return_user: null,
    asset_number: candidate.asset_number || `OCS-${candidate.ocs_id}`,
    type: candidate.type || "cpu",
    brand: candidate.brand || "Sin datos",
    model: candidate.model || "Sin datos",
    serial_number: candidate.serial_number || "S/N",
    status: deliveredTo ? "asignado" : "disponible",
  };
}

// Asignación automática: un equipo disponible que informa un usuario que no es de Sistemas ya se
// entregó y pasa a asignado. Tras una devolución se ignora al usuario que lo devolvió.
// Devuelve el estado con el que queda el equipo.
async function applyAutoAssign(prisma, record, candidate, actor, details, itUsers) {
  const status = String(record.status || "").toLowerCase();
  const current = normalizeUser(candidate.username);
  if (!current) return status;
  if (record.ocs_return_user === RETURNED_MARKER) {
    await prisma.equipment.update({ where: { id: record.id }, data: { ocs_return_user: current } });
    return status;
  }
  if (status !== "disponible" || isItUser(current, itUsers)) return status;
  if (normalizeUser(record.ocs_return_user) === current) return status;
  // "Apellido y Nombre" (assigned_to) es el nombre real: no se completa con el usuario de Windows,
  // que ya queda en "Usuario" (username, solo notebooks).
  const assignedTo = record.assigned_to || null;
  await prisma.$transaction([
    prisma.equipment.update({ where: { id: record.id }, data: { status: "asignado", ocs_return_user: null } }),
    prisma.equipmentChangeLog.create({
      data: {
        equipment_id: record.id,
        asset_number: record.asset_number,
        field_name: "status",
        old_value: record.status || "disponible",
        new_value: "asignado",
        source: "ocs",
        ocs_lastdate: candidate.ocs_lastdate,
        created_by: actor,
      },
    }),
  ]);
  if (details.auto_assigned.length < 500) {
    details.auto_assigned.push({ asset: record.asset_number, user: current, assigned_to: assignedTo });
  }
  return "asignado";
}

function recordError(counters, details, computerId, error) {
  counters.errors += 1;
  if (details.errors.length < 200) details.errors.push({ computerId, message: error.message });
}

async function performSync(prisma, log, actor) {
  const counters = {
    total_ids: 0,
    skipped_outdated: 0,
    processed: 0,
    created: 0,
    updated: 0,
    no_changes: 0,
    deduplicated: 0,
    marked_outdated: 0,
    errors: 0,
  };
  const details = { errors: [], conflicts: [], discovered: [], ocs_duplicates: [], created: [], auto_assigned: [], ad_directory: [] };

  try {
    const config = ocsConfiguration();
    const idResponse = await requestJson(config, "computers/listID");
    const ids = Array.isArray(idResponse)
      ? [...new Set(idResponse.map((entry) => entry?.ID).filter((id) => id !== null && id !== undefined))]
      : [];
    if (ids.length === 0) throw new Error("OCS no devolvió identificadores de equipos");
    counters.total_ids = ids.length;
    await prisma.ocsSyncLog.update({ where: { id: log.id }, data: { total_ids: ids.length } });

    // Fase 1: leer la sección hardware de todos los IDs.
    const hardwareById = new Map();
    await mapWithConcurrency(ids, config.concurrency, async (computerId) => {
      try {
        const hardware = await fetchSection(config, computerId, "hardware");
        if (!hardware || typeof hardware !== "object") throw new Error("sección hardware vacía");
        hardwareById.set(computerId, hardware);
      } catch (error) {
        recordError(counters, details, computerId, error);
        counters.processed += 1;
      }
    });

    // Fase 2: OCS suele tener varios IDs para el mismo equipo (reinstalaciones, cambio de agente).
    // Igual que el script de exportación a Excel, se conserva solo el reporte más reciente por
    // hostname. Antes ganaba el que terminaba primero, y un registro viejo podía pisar al nuevo.
    const byHost = new Map();
    for (const [computerId, hardware] of hardwareById) {
      const key = assetKey(hardware.NAME) || `OCS-ID:${computerId}`;
      const time = parseOcsDate(hardware.LASTDATE)?.getTime() ?? -Infinity;
      const previous = byHost.get(key);
      if (!previous || time > previous.time) {
        if (previous) {
          counters.deduplicated += 1;
          if (details.ocs_duplicates.length < 200) {
            details.ocs_duplicates.push({ asset: key, kept: computerId, dropped: previous.computerId });
          }
        }
        byHost.set(key, { computerId, hardware, time });
      } else {
        counters.deduplicated += 1;
        if (details.ocs_duplicates.length < 200) {
          details.ocs_duplicates.push({ asset: key, kept: previous.computerId, dropped: computerId });
        }
      }
    }
    counters.processed += hardwareById.size - byHost.size;

    // Fase 3: detalle completo (BIOS, discos, memorias) para todos, también los que no reportan
    // hace más de OCS_WARNING_HOURS. Antes esos solo recibían "hardware", así que marca, modelo,
    // serie, disco y memoria nunca se actualizaban y no podían vincularse por número de serie.
    const candidates = [];
    await mapWithConcurrency([...byHost.values()], config.concurrency, async ({ computerId, hardware, time }) => {
      const [biosResult, storagesResult, memoriesResult, drivesResult, registryResult] = await Promise.allSettled([
        fetchSection(config, computerId, "bios"),
        fetchSection(config, computerId, "storages"),
        fetchSection(config, computerId, "memories"),
        fetchSection(config, computerId, "drives"),
        fetchSection(config, computerId, "registry"),
      ]);
      for (const result of [biosResult, storagesResult, memoriesResult, drivesResult]) {
        if (result.status === "rejected") recordError(counters, details, computerId, result.reason);
      }
      const candidate = normalizeOcsRecord(
        computerId,
        hardware,
        biosResult.status === "fulfilled" ? biosResult.value : null,
        storagesResult.status === "fulfilled" ? storagesResult.value : null,
        memoriesResult.status === "fulfilled" ? memoriesResult.value : null,
        drivesResult.status === "fulfilled" ? drivesResult.value : null,
        registryResult.status === "fulfilled" ? registryResult.value : null,
      );
      const age = reportAge(candidate.ocs_lastdate);
      candidate.ocs_is_outdated = age.hours === null || age.hours > config.warningHours;
      if (candidate.ocs_is_outdated) counters.skipped_outdated += 1;
      candidates.push({ candidate, time });
    });

    // Fase 4: vincular y actualizar en orden determinista, del reporte más reciente al más viejo.
    candidates.sort((a, b) => b.time - a.time || a.candidate.ocs_id - b.candidate.ocs_id);
    if (config.dedupeEquipment) {
      details.equipment_duplicates = await removeDuplicateEquipment(prisma, actor);
    }
    const directory = await loadDirectory(config);
    const itUsers = await loadItUsers(prisma, config, directory);
    const existingRecords = await prisma.equipment.findMany();
    const indexes = buildIndexes(existingRecords);
    const claimedEquipmentIds = new Set();

    for (const { candidate } of candidates) {
      const computerId = candidate.ocs_id;
      try {
        const match = findMatch(indexes, candidate);
        if (match.conflict) {
          counters.deduplicated += 1;
          if (details.conflicts.length < 200) {
            details.conflicts.push({ computerId, asset: candidate.asset_number, serial: candidate.serial_number, field: match.method });
          }
        } else if (match.record) {
          if (claimedEquipmentIds.has(match.record.id)) {
            counters.deduplicated += 1;
            if (details.conflicts.length < 200) {
              details.conflicts.push({ computerId, asset: candidate.asset_number, field: "equipment_claimed", method: match.method });
            }
          } else {
            claimedEquipmentIds.add(match.record.id);
            const result = await updateExisting(prisma, match.record, candidate, actor);
            if (result.updated) counters.updated += 1;
            else counters.no_changes += 1;
            const finalStatus = await applyAutoAssign(prisma, result.record, candidate, actor, details, itUsers);
            await applyDirectory(prisma, result.record, candidate, finalStatus, { directory, itUsers, actor, details, config });
            addToIndex(indexes.byOcsId, candidate.ocs_id, result.record);
            addToIndex(indexes.byAsset, assetKey(result.record.asset_number), result.record);
            addToIndex(indexes.bySerial, validSerial(result.record.serial_number), result.record);
          }
        } else if (canAutoCreate(candidate, config)) {
          const created = await prisma.equipment.create({ data: creationData(candidate, itUsers, config.adApply ? directory : {}, config) });
          counters.created += 1;
          if (details.created.length < 500) {
            details.created.push({ computerId, asset: created.asset_number, serial: created.serial_number, status: created.status, user: candidate.username });
          }
          claimedEquipmentIds.add(created.id);
          addToIndex(indexes.byOcsId, created.ocs_id, created);
          addToIndex(indexes.byAsset, assetKey(created.asset_number), created);
          addToIndex(indexes.bySerial, validSerial(created.serial_number), created);
        } else if (details.discovered.length < 500) {
          details.discovered.push({
            computerId,
            asset: candidate.asset_number,
            serial: candidate.serial_number,
            lastdate: candidate.ocs_lastdate,
            ...(candidate.ocs_is_outdated ? { reason: "outdated" } : {}),
          });
        }
      } catch (error) {
        recordError(counters, details, computerId, error);
      }
      counters.processed += 1;
      if (counters.processed % 25 === 0) {
        await prisma.ocsSyncLog.update({ where: { id: log.id }, data: counters });
      }
    }

    const linkedRecords = await prisma.equipment.findMany({ where: { ocs_id: { not: null } } });
    for (const record of linkedRecords) {
      const age = reportAge(record.ocs_lastdate);
      const outdated = age.hours === null || age.hours > config.warningHours;
      if (record.ocs_is_outdated !== outdated || (age.days !== null && comparable(record.ocs_days_without_report) !== comparable(age.days))) {
        await prisma.equipment.update({
          where: { id: record.id },
          data: { ocs_is_outdated: outdated, ocs_days_without_report: age.days },
        });
        if (outdated && !record.ocs_is_outdated) counters.marked_outdated += 1;
      }
    }

    details.lifecycle = await applyLifecycleRules(prisma, config, counters, actor);

    const status = counters.errors > 0 || details.conflicts.length > 0 ? "completed_with_warnings" : "completed";
    const finished = await prisma.ocsSyncLog.update({
      where: { id: log.id },
      data: {
        ...counters,
        finished_at: new Date().toISOString(),
        status,
        error_details: JSON.stringify(details),
      },
    });
    return finished;
  } catch (error) {
    await prisma.ocsSyncLog.update({
      where: { id: log.id },
      data: {
        ...counters,
        finished_at: new Date().toISOString(),
        status: "failed",
        errors: counters.errors + 1,
        error_details: JSON.stringify({ ...details, fatal: error.message }),
      },
    });
    throw error;
  }
}

// Fichas de la app que representan el mismo equipo: mismo número de activo (sin distinguir
// mayúsculas ni sufijo de dominio) o mismo ID de OCS. Se conserva la que reportó a OCS más
// recientemente; las demás se borran pasando antes su historial y sus puntos de mapa a la que
// queda, con constancia en audit_log. Una ficha con entregas nunca se borra: queda informada para
// resolver a mano. El número de serie no se usa porque hay equipos distintos con series genéricas.
async function removeDuplicateEquipment(prisma, actor) {
  const records = await prisma.equipment.findMany();
  const deliveryCounts = new Map(
    (await prisma.delivery.groupBy({ by: ["equipment_id"], _count: { _all: true } }))
      .map((row) => [row.equipment_id, row._count._all]),
  );

  // Unión de fichas conectadas por activo o por ID de OCS.
  const parent = new Map(records.map((record) => [record.id, record.id]));
  const find = (id) => {
    while (parent.get(id) !== id) {
      parent.set(id, parent.get(parent.get(id)));
      id = parent.get(id);
    }
    return id;
  };
  const firstByKey = new Map();
  for (const record of records) {
    for (const key of [
      assetKey(record.asset_number) ? `asset:${assetKey(record.asset_number)}` : null,
      record.ocs_id !== null && record.ocs_id !== undefined ? `ocs:${record.ocs_id}` : null,
    ]) {
      if (!key) continue;
      if (!firstByKey.has(key)) firstByKey.set(key, record.id);
      else parent.set(find(record.id), find(firstByKey.get(key)));
    }
  }
  const groups = new Map();
  for (const record of records) {
    const root = find(record.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(record);
  }

  const summary = { deleted: [], kept_with_deliveries: [] };
  const now = new Date().toISOString();
  const time = (record) => parseOcsDate(record.ocs_lastdate)?.getTime() ?? -Infinity;

  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => (time(b) - time(a)) || (deliveryCounts.get(b.id) || 0) - (deliveryCounts.get(a.id) || 0)
      || new Date(b.updated_date).getTime() - new Date(a.updated_date).getTime());
    const [keeper, ...duplicates] = group;

    for (const duplicate of duplicates) {
      const item = {
        asset: duplicate.asset_number,
        ocs_id: duplicate.ocs_id,
        lastdate: duplicate.ocs_lastdate,
        assigned_to: duplicate.assigned_to,
        kept_id: keeper.id,
        kept_lastdate: keeper.ocs_lastdate,
      };
      if (deliveryCounts.get(duplicate.id)) {
        summary.kept_with_deliveries.push(item);
        continue;
      }
      await prisma.$transaction([
        prisma.equipmentChangeLog.updateMany({ where: { equipment_id: duplicate.id }, data: { equipment_id: keeper.id } }),
        prisma.mapaPunto.updateMany({ where: { equipo_id: duplicate.id }, data: { equipo_id: keeper.id } }),
        prisma.auditLog.create({
          data: {
            usuario_email: actor,
            accion: "borrado_duplicado_ocs",
            entidad: "Equipment",
            entidad_id: duplicate.id,
            entidad_label: [duplicate.asset_number, duplicate.serial_number].filter(Boolean).join(" · "),
            valor_anterior: JSON.stringify({
              status: duplicate.status, assigned_to: duplicate.assigned_to, department: duplicate.department,
              brand: duplicate.brand, model: duplicate.model, serial_number: duplicate.serial_number,
              ocs_id: duplicate.ocs_id, ocs_lastdate: duplicate.ocs_lastdate, comments: duplicate.comments,
            }),
            valor_nuevo: keeper.id,
            observacion: `Ficha duplicada; se conserva la que reportó a OCS más recientemente (${keeper.ocs_lastdate || "sin fecha"})`,
            fecha: now,
            created_by: actor,
          },
        }),
        prisma.equipment.delete({ where: { id: duplicate.id } }),
      ]);
      summary.deleted.push(item);
    }
  }
  return summary;
}

function lifecycleItem(record, age) {
  return {
    asset: record.asset_number,
    serial: record.serial_number,
    ocs_id: record.ocs_id,
    lastdate: record.ocs_lastdate,
    days: age.days === null ? null : Math.floor(age.days),
  };
}

// Equipos vinculados a OCS según los días sin reportar:
// - más de deleteAfterDays y sin entregas: se borran (queda constancia en audit_log);
// - más de bajaAfterDays: pasan a "baja", guardando el estado anterior;
// - si un equipo dado de baja automáticamente vuelve a reportar, recupera su estado anterior.
// Las bajas manuales (sin auto_baja_previous_status) nunca se tocan. Sin fecha de reporte no se
// hace nada: una fecha desconocida no prueba que el equipo esté fuera de uso.
async function applyLifecycleRules(prisma, config, counters, actor) {
  const summary = { baja: [], restored: [], deleted: [], kept_with_deliveries: [] };
  const limit = 500;
  const errorRatio = counters.total_ids > 0 ? counters.errors / counters.total_ids : 1;
  if (errorRatio > config.maxErrorRatioForLifecycle) {
    return { ...summary, skipped: `Demasiados errores de lectura (${counters.errors} de ${counters.total_ids}); no se aplicaron bajas ni borrados` };
  }

  const linked = await prisma.equipment.findMany({ where: { ocs_id: { not: null } } });
  const withDeliveries = new Set(
    (await prisma.delivery.findMany({ select: { equipment_id: true }, distinct: ["equipment_id"] }))
      .map((delivery) => delivery.equipment_id),
  );
  const now = new Date().toISOString();
  // Fichas que todavía comparten activo o ID de OCS (p. ej., duplicados con entregas): su fecha
  // puede estar vieja por el conflicto, así que la regla no actúa sobre ellas.
  const shared = new Map();
  for (const record of linked) {
    for (const key of [`ocs:${record.ocs_id}`, `asset:${assetKey(record.asset_number)}`]) {
      shared.set(key, (shared.get(key) || 0) + 1);
    }
  }
  const isShared = (record) => (shared.get(`ocs:${record.ocs_id}`) || 0) > 1
    || (assetKey(record.asset_number) && (shared.get(`asset:${assetKey(record.asset_number)}`) || 0) > 1);
  summary.skipped_shared = [];

  for (const record of linked) {
    if (isShared(record)) {
      if (summary.skipped_shared.length < limit) summary.skipped_shared.push({ asset: record.asset_number, ocs_id: record.ocs_id });
      continue;
    }
    const age = reportAge(record.ocs_lastdate);
    const status = String(record.status || "").toLowerCase();
    const autoBaja = Boolean(record.auto_baja_previous_status);

    if (age.days === null) continue;

    if (config.deleteAfterDays > 0 && age.days > config.deleteAfterDays) {
      if (!withDeliveries.has(record.id)) {
        await prisma.$transaction([
          prisma.auditLog.create({
            data: {
              usuario_email: actor,
              accion: "borrado_automatico_ocs",
              entidad: "Equipment",
              entidad_id: record.id,
              entidad_label: [record.asset_number, record.serial_number].filter(Boolean).join(" · "),
              valor_anterior: JSON.stringify({
                status: record.status, brand: record.brand, model: record.model, assigned_to: record.assigned_to,
                ocs_id: record.ocs_id, ocs_lastdate: record.ocs_lastdate,
              }),
              observacion: `Sin reportar a OCS hace ${Math.floor(age.days)} días (límite ${config.deleteAfterDays}) y sin entregas asociadas`,
              fecha: now,
              created_by: actor,
            },
          }),
          prisma.equipment.delete({ where: { id: record.id } }),
        ]);
        if (summary.deleted.length < limit) summary.deleted.push(lifecycleItem(record, age));
        continue;
      }
      if (summary.kept_with_deliveries.length < limit) summary.kept_with_deliveries.push(lifecycleItem(record, age));
    }

    if (config.bajaAfterDays > 0 && age.days > config.bajaAfterDays) {
      if (status === "baja") continue;
      await prisma.$transaction([
        prisma.equipment.update({
          where: { id: record.id },
          data: { status: "baja", auto_baja_previous_status: record.status || "disponible", auto_baja_at: now },
        }),
        prisma.equipmentChangeLog.create({
          data: {
            equipment_id: record.id,
            asset_number: record.asset_number,
            field_name: "status",
            old_value: record.status || "",
            new_value: "baja",
            source: "ocs",
            ocs_lastdate: record.ocs_lastdate,
            created_by: actor,
          },
        }),
      ]);
      if (summary.baja.length < limit) summary.baja.push(lifecycleItem(record, age));
      continue;
    }

    if (status === "baja" && autoBaja) {
      await prisma.$transaction([
        prisma.equipment.update({
          where: { id: record.id },
          data: { status: record.auto_baja_previous_status, auto_baja_previous_status: null, auto_baja_at: null },
        }),
        prisma.equipmentChangeLog.create({
          data: {
            equipment_id: record.id,
            asset_number: record.asset_number,
            field_name: "status",
            old_value: "baja",
            new_value: record.auto_baja_previous_status,
            source: "ocs",
            ocs_lastdate: record.ocs_lastdate,
            created_by: actor,
          },
        }),
      ]);
      if (summary.restored.length < limit) summary.restored.push({ ...lifecycleItem(record, age), status: record.auto_baja_previous_status });
    } else if (status !== "baja" && autoBaja) {
      // Alguien cambió el estado a mano por otra vía: la baja automática ya no aplica.
      await prisma.equipment.update({ where: { id: record.id }, data: { auto_baja_previous_status: null, auto_baja_at: null } });
    }
  }

  return {
    ...summary,
    counts: {
      baja: summary.baja.length,
      restored: summary.restored.length,
      deleted: summary.deleted.length,
      kept_with_deliveries: summary.kept_with_deliveries.length,
    },
    thresholds: { bajaAfterDays: config.bajaAfterDays, deleteAfterDays: config.deleteAfterDays },
  };
}

async function createLog(prisma, actor) {
  return prisma.ocsSyncLog.create({
    data: {
      started_at: new Date().toISOString(),
      status: "running",
      total_ids: 0,
      processed: 0,
      created: 0,
      updated: 0,
      no_changes: 0,
      errors: 0,
      created_by: actor,
    },
  });
}

export function isOcsSyncRunning() {
  return Boolean(activeSync);
}

export async function isOcsSyncGloballyRunning() {
  if (activeSync) return true;
  const releaseLock = await acquireGlobalLock();
  if (!releaseLock) return true;
  await releaseGlobalLockSafely(releaseLock);
  return false;
}

export async function startOcsSync(prisma, actor = "manual") {
  if (activeSync) return { started: false, reason: "already_running" };
  activeSync = Promise.resolve();
  let releaseLock;
  try {
    releaseLock = await acquireGlobalLock();
    if (!releaseLock) {
      activeSync = null;
      return { started: false, reason: "already_running" };
    }
  } catch (error) {
    activeSync = null;
    throw error;
  }

  let log;
  try {
    log = await createLog(prisma, actor);
  } catch (error) {
    try {
      await releaseGlobalLockSafely(releaseLock);
    } finally {
      activeSync = null;
    }
    throw error;
  }
  activeSync = performSync(prisma, log, actor)
    .catch((error) => console.error("Sincronización OCS fallida:", error))
    .finally(async () => {
      try {
        await releaseGlobalLockSafely(releaseLock);
      } finally {
        activeSync = null;
      }
    });
  return { started: true, log, completion: activeSync };
}

export async function runOcsSync(prisma, actor = "scheduled") {
  if (activeSync) throw new Error("Ya hay una sincronización OCS en curso");
  activeSync = Promise.resolve();
  let releaseLock;
  try {
    releaseLock = await acquireGlobalLock();
  } catch (error) {
    activeSync = null;
    throw error;
  }
  if (!releaseLock) {
    activeSync = null;
    throw new Error("Ya hay una sincronización OCS en curso en otra instancia");
  }
  let log;
  try {
    log = await createLog(prisma, actor);
  } catch (error) {
    try {
      await releaseGlobalLockSafely(releaseLock);
    } finally {
      activeSync = null;
    }
    throw error;
  }
  activeSync = performSync(prisma, log, actor).finally(async () => {
    try {
      await releaseGlobalLockSafely(releaseLock);
    } finally {
      activeSync = null;
    }
  });
  return activeSync;
}


// Da de alta en la app un equipo que existe en OCS pero no en el inventario. La sincronización da de
// alta sola los equipos nuevos con nombre de inventario; esto cubre lo que todavía no sincronizó o
// lo que no cumple esa regla. Se usa desde Nueva entrega cuando el PDF nombra un equipo que no está. Busca el ID de OCS en los "descubiertos" de la última
// sincronización y, si no está, recorre OCS por hostname o serie. Si OCS tiene varios registros del
// mismo equipo, usa el de reporte más reciente.
export async function createEquipmentFromOcs(prisma, { asset, serial }, actor) {
  const wantedAsset = assetKey(asset);
  const wantedSerial = validSerial(serial).toUpperCase();
  if (!wantedAsset && !wantedSerial) throw Object.assign(new Error("Falta el número de activo o de serie"), { status: 400 });

  const sameEquipment = (record) => (wantedAsset && assetKey(record.asset_number) === wantedAsset)
    || (wantedSerial && validSerial(record.serial_number).toUpperCase() === wantedSerial);
  const existing = (await prisma.equipment.findMany()).find(sameEquipment);
  if (existing) return { equipment: existing, created: false };

  const config = ocsConfiguration();
  const matches = (name, ssn) => (wantedAsset && assetKey(name) === wantedAsset)
    || (wantedSerial && validSerial(ssn).toUpperCase() === wantedSerial);

  let candidateIds = [];
  const lastLog = await prisma.ocsSyncLog.findFirst({ where: { NOT: { error_details: null } }, orderBy: { created_date: "desc" } });
  try {
    const discovered = JSON.parse(lastLog?.error_details || "{}").discovered || [];
    candidateIds = discovered.filter((item) => matches(item.asset, item.serial)).map((item) => item.computerId);
  } catch {
    candidateIds = [];
  }

  if (candidateIds.length === 0) {
    const idResponse = await requestJson(config, "computers/listID");
    const ids = Array.isArray(idResponse) ? idResponse.map((entry) => entry?.ID).filter((id) => id !== null && id !== undefined) : [];
    await mapWithConcurrency(ids, config.concurrency, async (computerId) => {
      try {
        const hardware = await fetchSection(config, computerId, "hardware");
        if (hardware && wantedAsset && assetKey(hardware.NAME) === wantedAsset) candidateIds.push(computerId);
      } catch {
        // un equipo que no responde no impide buscar el resto
      }
    });
  }

  let best = null;
  for (const computerId of new Set(candidateIds)) {
    const hardware = await fetchSection(config, computerId, "hardware");
    if (!hardware) continue;
    const time = parseOcsDate(hardware.LASTDATE)?.getTime() ?? -Infinity;
    if (!best || time > best.time) best = { computerId, hardware, time };
  }
  if (!best) throw Object.assign(new Error("El equipo no figura en OCS"), { status: 404 });

  const [bios, storages, memories, drives, registry] = await Promise.all([
    fetchSection(config, best.computerId, "bios").catch(() => null),
    fetchSection(config, best.computerId, "storages").catch(() => null),
    fetchSection(config, best.computerId, "memories").catch(() => null),
    fetchSection(config, best.computerId, "drives").catch(() => null),
    fetchSection(config, best.computerId, "registry").catch(() => null),
  ]);
  const candidate = normalizeOcsRecord(best.computerId, best.hardware, bios, storages, memories, drives, registry);
  const age = reportAge(candidate.ocs_lastdate);
  candidate.ocs_is_outdated = age.hours === null || age.hours > config.warningHours;
  if (candidate.storage_type === null) delete candidate.storage_type;

  const directory = await loadDirectory(config);
  const created = await prisma.equipment.create({
    data: creationData(candidate, await loadItUsers(prisma, config, directory), config.adApply ? directory : {}, config),
  });
  await prisma.auditLog.create({
    data: {
      usuario_email: actor,
      accion: "alta_desde_ocs",
      entidad: "Equipment",
      entidad_id: created.id,
      entidad_label: [created.asset_number, created.serial_number].filter(Boolean).join(" · "),
      valor_nuevo: JSON.stringify({ ocs_id: created.ocs_id, ocs_lastdate: created.ocs_lastdate, brand: created.brand, model: created.model }),
      observacion: "Alta desde OCS al registrar una entrega",
      fecha: new Date().toISOString(),
      created_by: actor,
    },
  });
  return { equipment: created, created: true };
}
