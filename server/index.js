import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import express from "express";
import helmet from "helmet";
import multer from "multer";

import { requireAdmin, requireIdentity } from "./auth.js";
import { renderContractHtml } from "./contract-template.js";
import { extractDeliveryFromPdf } from "./delivery-pdf.js";
import { getEntityDefinition, parseFilter, parseSort, pickAllowed } from "./entity-registry.js";
import { getInventoryInsights, getInventoryReports } from "./inventory-insights.js";
import { createEquipmentFromOcs, isOcsSyncGloballyRunning, startOcsSync } from "./ocs-sync.js";
import { prisma } from "./prisma.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distPath = path.join(projectRoot, "dist");
const storagePath = path.resolve(process.env.STORAGE_PATH || path.join(projectRoot, "storage"));
const uploadPath = path.join(storagePath, "uploads");
const port = Number(process.env.PORT || 8080);
const appBasePath = `/${String(process.env.APP_BASE_PATH || "").replace(/^\/+|\/+$/g, "")}`.replace(/^\/$/, "");

fs.mkdirSync(uploadPath, { recursive: true });

const app = express();
app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "2mb" }));

const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
const administrableDeliveryStatuses = new Set(["pendiente", "firmado", "rechazado", "devuelto"]);

function safeRecord(record) {
  if (!record || typeof record !== "object") return record;
  const { acceptance_token_hash: _tokenHash, ...safe } = record;
  return safe;
}

// Un PDF de entrega solo puede apuntar a un archivo subido a esta misma aplicación.
function invalidDeliveryDocument(data) {
  if (data.document_url === undefined || data.document_url === null || data.document_url === "") return false;
  const value = String(data.document_url);
  return !value.startsWith(`${appBasePath}/uploads/`) || !value.toLowerCase().endsWith(".pdf") || value.includes("..");
}

// Activo comparable: sin espacios, mayúsculas, sin sufijo de dominio.
const assetKey = (value) => String(value || "").toUpperCase().replace(/\s+/g, "").split(".")[0];

function boundedLimit(rawLimit) {
  const parsed = Number.parseInt(String(rawLimit || "500"), 10);
  return Math.min(Math.max(Number.isFinite(parsed) ? parsed : 500, 1), 5000);
}

function sanitizeFileName(originalName) {
  const extension = path.extname(originalName).toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 10);
  const stem = path.basename(originalName, path.extname(originalName))
    .normalize("NFKD").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "archivo";
  return `${Date.now()}-${crypto.randomUUID()}-${stem}${extension}`;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: uploadPath,
    filename(_req, file, callback) {
      callback(null, sanitizeFileName(file.originalname));
    },
  }),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
  fileFilter(_req, file, callback) {
    const allowed = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "application/pdf"]);
    const accepted = allowed.has(file.mimetype);
    callback(accepted ? null : new Error("Tipo de archivo no permitido"), accepted);
  },
});

app.get("/api/health", asyncRoute(async (_req, res) => {
  await prisma.$queryRaw`SELECT 1`;
  res.json({ status: "ok", service: "control-entrega-de-activos" });
}));

app.get("/api/public/deliveries/:id/acceptance", asyncRoute(async (req, res) => {
  const token = typeof req.query.token === "string" ? req.query.token : "";
  if (!token) return res.status(400).json({ message: "Enlace inválido" });
  const delivery = await prisma.delivery.findFirst({ where: { id: req.params.id, acceptance_token_hash: sha256(token) } });
  if (!delivery) return res.status(404).json({ message: "Entrega no encontrada" });
  if (delivery.acceptance_token_expires_at && delivery.acceptance_token_expires_at < new Date()) {
    return res.status(410).json({ message: "El enlace venció" });
  }
  res.json(safeRecord(delivery));
}));

app.post("/api/public/deliveries/:id/acceptance", asyncRoute(async (req, res) => {
  const token = typeof req.body?.token === "string" ? req.body.token : "";
  if (!token) return res.status(400).json({ message: "Enlace inválido" });
  const tokenHash = sha256(token);
  const delivery = await prisma.delivery.findFirst({ where: { id: req.params.id, acceptance_token_hash: tokenHash } });
  if (!delivery) return res.status(404).json({ message: "Entrega no encontrada" });
  const now = new Date();
  if (delivery.acceptance_token_expires_at && delivery.acceptance_token_expires_at < now) {
    return res.status(410).json({ message: "El enlace venció" });
  }
  if (delivery.status === "aceptado") return res.json(safeRecord(delivery));
  if (delivery.status !== "pendiente") return res.status(409).json({ message: "La entrega ya no está pendiente" });

  const result = await prisma.delivery.updateMany({
    where: {
      id: delivery.id,
      status: "pendiente",
      acceptance_token_hash: tokenHash,
      OR: [
        { acceptance_token_expires_at: null },
        { acceptance_token_expires_at: { gte: now } },
      ],
    },
    data: { status: "aceptado", acceptance_date: now.toISOString() },
  });

  const current = await prisma.delivery.findFirst({
    where: { id: delivery.id, acceptance_token_hash: tokenHash },
  });
  if (!current) return res.status(404).json({ message: "Entrega no encontrada" });
  if (result.count === 1 || current?.status === "aceptado") {
    return res.json(safeRecord(current));
  }
  if (current?.acceptance_token_expires_at && current.acceptance_token_expires_at < new Date()) {
    return res.status(410).json({ message: "El enlace venció" });
  }
  return res.status(409).json({ message: "La entrega ya no está pendiente" });
}));

// QR pegado en el equipo: información mínima, sin login. El código es aleatorio por equipo.
const QR_TOKEN = /^[a-f0-9]{32}$/;
app.get("/api/public/qr/:token", asyncRoute(async (req, res) => {
  if (!QR_TOKEN.test(req.params.token)) return res.status(404).json({ message: "Código no válido" });
  const item = await prisma.equipment.findUnique({
    where: { qr_token: req.params.token },
    select: { asset_number: true, ip_address: true, type: true, brand: true, model: true, ocs_lastdate: true },
  });
  if (!item) return res.status(404).json({ message: "Equipo no encontrado" });
  res.set("Cache-Control", "no-store").json(item);
}));

app.use("/api", requireIdentity);

app.get("/api/auth/me", asyncRoute(async (req, res) => {
  const identity = req.identity;
  await prisma.appUser.upsert({
    where: { issuer_subject: { issuer: identity.issuer, subject: identity.subject } },
    update: { email: identity.email, displayName: identity.name, realmRoles: identity.roles, groups: identity.groups },
    create: { issuer: identity.issuer, subject: identity.subject, email: identity.email, displayName: identity.name, realmRoles: identity.roles, groups: identity.groups },
  });
  res.json({
    id: identity.subject,
    email: identity.email,
    full_name: identity.name,
    role: identity.isAdmin ? "admin" : "user",
    groups: identity.groups,
    realm_roles: identity.roles,
  });
}));

app.get("/api/entities/:entity", asyncRoute(async (req, res) => {
  const definition = getEntityDefinition(req.params.entity);
  if (!definition) return res.status(404).json({ message: "Entidad desconocida" });
  const records = await prisma[definition.delegateName].findMany({
    where: parseFilter(req.query.filter, definition.fields),
    orderBy: parseSort(req.query.sort, definition.fields),
    take: boundedLimit(req.query.limit),
  });
  if (definition.name === "User") {
    return res.json(records.map((record) => ({
      id: record.id,
      email: record.email,
      full_name: record.displayName,
      role: record.groups?.includes?.(process.env.APP_ADMIN_GROUP || "/ARR-ITAC-IT") ? "admin" : "user",
      groups: record.groups,
      created_date: record.createdAt,
      updated_date: record.updatedAt,
    })));
  }
  res.json(records.map(safeRecord));
}));

app.post("/api/entities/:entity", requireAdmin, asyncRoute(async (req, res) => {
  const definition = getEntityDefinition(req.params.entity);
  if (!definition || definition.readOnly) return res.status(404).json({ message: "Entidad desconocida" });
  const data = pickAllowed(req.body, definition.writableFields);
  if (definition.name === "Delivery" && invalidDeliveryDocument(data)) {
    return res.status(400).json({ message: "El documento de la entrega debe ser un PDF subido a la aplicación" });
  }
  data.created_by = data.created_by || req.identity.email;
  data.created_by_id = data.created_by_id || req.identity.subject;

  let acceptanceToken = null;
  let signedByPdf = false;
  if (definition.name === "Delivery") {
    // El PDF del contrato no trae el email: es opcional en el formulario.
    data.recipient_email = typeof data.recipient_email === "string" ? data.recipient_email.trim() : "";
    // Entrega cargada con el contrato ya firmado (p. ej., PDF de DocuSign).
    // Un PDF adjunto al dar de alta es el contrato firmado, salvo que se destilde.
    if (data.document_url && req.body?.mark_signed !== false) {
      data.status = "firmado";
      signedByPdf = true;
    }
    acceptanceToken = crypto.randomBytes(32).toString("base64url");
    data.acceptance_token_hash = sha256(acceptanceToken);
    data.acceptance_token_issued_at = new Date();
    data.acceptance_token_expires_at = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  }

  const created = await prisma[definition.delegateName].create({ data });
  if (signedByPdf) {
    await prisma.auditLog.create({
      data: {
        usuario_email: req.identity.email,
        usuario_nombre: req.identity.name,
        accion: "cambio_estado_contrato",
        entidad: "Delivery",
        entidad_id: created.id,
        entidad_label: [created.recipient_name, created.equipment_asset].filter(Boolean).join(" · "),
        valor_anterior: "pendiente",
        valor_nuevo: "firmado",
        observacion: `Entrega registrada con el contrato firmado adjunto (${created.document_name || "PDF"})`,
        fecha: new Date().toISOString(),
        created_by: req.identity.email,
        created_by_id: req.identity.subject,
      },
    });
  }
  const response = safeRecord(created);
  if (acceptanceToken) {
    response.acceptance_url = `${process.env.APP_URL || ""}/aceptar?id=${encodeURIComponent(created.id)}&token=${encodeURIComponent(acceptanceToken)}`;
  }
  res.status(201).json(response);
}));

app.patch("/api/entities/:entity/:id", requireAdmin, asyncRoute(async (req, res) => {
  const definition = getEntityDefinition(req.params.entity);
  if (!definition || definition.readOnly) return res.status(404).json({ message: "Entidad desconocida" });
  const data = pickAllowed(req.body, definition.writableFields);
  if (definition.name === "Delivery" && invalidDeliveryDocument(data)) {
    return res.status(400).json({ message: "El documento de la entrega debe ser un PDF subido a la aplicación" });
  }
  // Un cambio manual de estado anula la baja automática: OCS no debe "restaurar" encima.
  // (el formulario de edición reenvía el estado aunque no cambie: solo cuenta un cambio real).
  const currentEquipment = definition.name === "Equipment"
    && (data.status !== undefined || data.assigned_to !== undefined || data.department !== undefined)
    ? await prisma.equipment.findUnique({ where: { id: req.params.id }, select: { status: true, assigned_to: true, department: true } })
    : null;
  // Nombre o sector editados a mano (o por un contrato): dejan de seguir al AD.
  if (currentEquipment && data.assigned_to !== undefined && (data.assigned_to || "") !== (currentEquipment.assigned_to || "")) {
    data.assigned_to_from_ad = false;
  }
  if (currentEquipment && data.department !== undefined && (data.department || "") !== (currentEquipment.department || "")) {
    data.department_from_ad = false;
  }
  if (definition.name === "Equipment" && data.status !== undefined) {
    const current = currentEquipment;
    if (current && current.status !== data.status) {
      data.auto_baja_previous_status = null;
      data.auto_baja_at = null;
      // Vuelve a disponible (p. ej., una devolución): la próxima sincronización anota el usuario
      // que informe OCS en ese momento (quien lo devolvió) para no reasignárselo solo.
      if (data.status === "disponible") data.ocs_return_user = "__devuelto__";
    }
  }
  const updated = await prisma[definition.delegateName].update({ where: { id: req.params.id }, data });
  res.json(safeRecord(updated));
}));

app.delete("/api/entities/:entity/:id", requireAdmin, asyncRoute(async (req, res) => {
  const definition = getEntityDefinition(req.params.entity);
  if (!definition || definition.readOnly) return res.status(404).json({ message: "Entidad desconocida" });
  await prisma[definition.delegateName].delete({ where: { id: req.params.id } });
  res.status(204).end();
}));

app.delete("/api/entities/:entity", requireAdmin, asyncRoute(async (req, res) => {
  const definition = getEntityDefinition(req.params.entity);
  if (!definition || definition.readOnly) return res.status(404).json({ message: "Entidad desconocida" });
  const where = parseFilter(req.query.filter, definition.fields);
  if (Object.keys(where).length === 0) return res.status(400).json({ message: "Se requiere al menos un filtro" });
  const result = await prisma[definition.delegateName].deleteMany({ where });
  res.json({ deleted: result.count });
}));

app.post("/api/functions/getMapData", asyncRoute(async (_req, res) => {
  const [equipment, printers] = await Promise.all([
    prisma.equipment.findMany({ orderBy: { updated_date: "desc" }, take: 2000 }),
    prisma.printer.findMany({ orderBy: { updated_date: "desc" }, take: 500 }),
  ]);
  res.json({ equipment, printers });
}));

app.post("/api/functions/dashboard", asyncRoute(async (_req, res) => {
  const [insights, ocsSyncRunning] = await Promise.all([
    getInventoryInsights(prisma),
    isOcsSyncGloballyRunning(),
  ]);
  res.json({ ...insights, ocsSyncRunning });
}));

app.post("/api/functions/inventoryAlerts", asyncRoute(async (_req, res) => {
  const insights = await getInventoryInsights(prisma);
  res.json({
    generatedAt: insights.generatedAt,
    thresholds: insights.thresholds,
    alerts: insights.alerts,
    // Para el panel de la página de Alertas.
    ocs: insights.ocs,
    equipment: { total: insights.equipment.total, active: insights.equipment.active, byStatus: insights.equipment.byStatus },
    lastSync: insights.lastSync
      ? { created_date: insights.lastSync.created_date, status: insights.lastSync.status, finished_at: insights.lastSync.finished_at }
      : null,
  });
}));

app.post("/api/functions/updateDeliveryStatus", requireAdmin, asyncRoute(async (req, res) => {
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids = [...new Set(rawIds.filter((id) => typeof id === "string" && id.trim()).map((id) => id.trim()))];
  const status = typeof req.body?.status === "string" ? req.body.status.trim() : "";

  if (ids.length === 0) return res.status(400).json({ message: "Seleccioná al menos un contrato" });
  if (ids.length > 500) return res.status(400).json({ message: "Se pueden actualizar hasta 500 contratos por vez" });
  if (!administrableDeliveryStatuses.has(status)) {
    return res.status(400).json({ message: "Estado de contrato inválido para una modificación administrativa" });
  }

  const deliveries = await prisma.delivery.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      status: true,
      recipient_name: true,
      equipment_asset: true,
    },
  });
  const changes = deliveries.filter((delivery) => delivery.status !== status && delivery.status !== "aceptado");

  if (changes.length === 0) {
    return res.json({ requested: ids.length, updated: 0, omitted: ids.length, status });
  }

  const updatedCount = await prisma.$transaction(async (transaction) => {
    const auditEntries = [];
    const now = new Date();

    for (const delivery of changes) {
      const result = await transaction.delivery.updateMany({
        where: {
          id: delivery.id,
          status: delivery.status,
          NOT: { status: "aceptado" },
        },
        data: { status },
      });
      if (result.count !== 1) continue;

      auditEntries.push({
        usuario_email: req.identity.email,
        usuario_nombre: req.identity.name,
        accion: "cambio_estado_contrato",
        entidad: "Delivery",
        entidad_id: delivery.id,
        entidad_label: [delivery.recipient_name, delivery.equipment_asset].filter(Boolean).join(" · "),
        valor_anterior: delivery.status || "pendiente",
        valor_nuevo: status,
        observacion: status === "firmado"
          ? "Firma manual o histórica registrada desde el panel administrativo"
          : "Estado modificado desde el panel administrativo",
        fecha: now.toISOString(),
        created_by: req.identity.email,
        created_by_id: req.identity.subject,
      });
    }

    if (auditEntries.length > 0) {
      await transaction.auditLog.createMany({ data: auditEntries });
    }
    return auditEntries.length;
  }, { timeout: 30_000 });

  res.json({
    requested: ids.length,
    updated: updatedCount,
    omitted: ids.length - updatedCount,
    status,
  });
}));

// Sube el PDF de la normativa firmada, lo lee y devuelve los datos para completar la entrega,
// junto con el equipo del inventario que le corresponde (por número de activo o de serie).
app.post("/api/functions/extractDeliveryPdf", requireAdmin, upload.single("file"), asyncRoute(async (req, res) => {
  if (!req.file) return res.status(400).json({ message: "Archivo requerido" });
  if (req.file.mimetype !== "application/pdf") {
    fs.rm(req.file.path, { force: true }, () => {});
    return res.status(400).json({ message: "El archivo debe ser un PDF" });
  }

  let extraction;
  try {
    extraction = await extractDeliveryFromPdf(await fs.promises.readFile(req.file.path));
  } catch (error) {
    console.error("No se pudo leer el PDF de la entrega:", error);
    extraction = { recognized: false, hasText: false, fields: {}, signed: false, missing: [] };
  }

  const { equipment_asset: asset, equipment_serial: serial } = extraction.fields;
  let equipment = null;
  let matchedBy = null;
  if (asset || serial) {
    const candidates = await prisma.equipment.findMany({
      select: { id: true, asset_number: true, type: true, brand: true, model: true, serial_number: true, status: true, assigned_to: true },
    });
    const byAsset = asset ? candidates.filter((item) => assetKey(item.asset_number) === assetKey(asset)) : [];
    const bySerial = serial
      ? candidates.filter((item) => String(item.serial_number || "").trim().toUpperCase() === serial.trim().toUpperCase())
      : [];
    if (byAsset.length === 1) [equipment, matchedBy] = [byAsset[0], "asset_number"];
    else if (bySerial.length === 1) [equipment, matchedBy] = [bySerial[0], "serial_number"];
  }

  res.json({
    file_url: `${appBasePath}/uploads/${encodeURIComponent(req.file.filename)}`,
    document_name: req.file.originalname,
    ...extraction,
    equipment,
    matchedBy,
  });
}));

// Alta de un equipo que está en OCS pero no en el inventario (desde Nueva entrega).
app.post("/api/functions/createEquipmentFromOcs", requireAdmin, asyncRoute(async (req, res) => {
  const asset = typeof req.body?.asset === "string" ? req.body.asset.trim() : "";
  const serial = typeof req.body?.serial === "string" ? req.body.serial.trim() : "";
  const result = await createEquipmentFromOcs(prisma, { asset, serial }, req.identity.email || req.identity.subject);
  res.status(result.created ? 201 : 200).json(result);
}));

const QR_STATUSES = new Set(["disponible", "asignado", "en_reparacion", "baja"]);

// Equipo completo a partir del código del QR (para la pantalla de gestión, con login).
app.post("/api/functions/qrEquipment", asyncRoute(async (req, res) => {
  const token = typeof req.body?.token === "string" ? req.body.token : "";
  if (!QR_TOKEN.test(token)) return res.status(404).json({ message: "Código no válido" });
  const item = await prisma.equipment.findUnique({ where: { qr_token: token } });
  if (!item) return res.status(404).json({ message: "Equipo no encontrado" });
  res.json(item);
}));

// Cambio de estado desde el QR (solo Sistemas). Mismas reglas que un cambio manual de estado.
app.post("/api/functions/qrSetStatus", requireAdmin, asyncRoute(async (req, res) => {
  const token = typeof req.body?.token === "string" ? req.body.token : "";
  const status = typeof req.body?.status === "string" ? req.body.status : "";
  if (!QR_TOKEN.test(token)) return res.status(404).json({ message: "Código no válido" });
  if (!QR_STATUSES.has(status)) return res.status(400).json({ message: "Estado no válido" });
  const item = await prisma.equipment.findUnique({ where: { qr_token: token } });
  if (!item) return res.status(404).json({ message: "Equipo no encontrado" });
  if (item.status === status) return res.json(item);

  const [updated] = await prisma.$transaction([
    prisma.equipment.update({
      where: { id: item.id },
      data: {
        status,
        auto_baja_previous_status: null,
        auto_baja_at: null,
        ...(status === "disponible" ? { ocs_return_user: "__devuelto__" } : {}),
      },
    }),
    prisma.equipmentChangeLog.create({
      data: {
        equipment_id: item.id,
        asset_number: item.asset_number,
        field_name: "status",
        old_value: item.status || "",
        new_value: status,
        source: "qr",
        created_by: req.identity.email,
        created_by_id: req.identity.subject,
      },
    }),
  ]);
  res.json(updated);
}));

app.post("/api/functions/attachDeliveryDocument", requireAdmin, asyncRoute(async (req, res) => {
  const deliveryId = typeof req.body?.deliveryId === "string" ? req.body.deliveryId : "";
  const documentUrl = typeof req.body?.document_url === "string" ? req.body.document_url : "";
  const documentName = typeof req.body?.document_name === "string" ? req.body.document_name.slice(0, 200) : "";
  if (!deliveryId || !documentUrl) return res.status(400).json({ message: "Entrega y documento requeridos" });
  if (invalidDeliveryDocument({ document_url: documentUrl })) {
    return res.status(400).json({ message: "El documento de la entrega debe ser un PDF subido a la aplicación" });
  }
  const delivery = await prisma.delivery.findUnique({ where: { id: deliveryId } });
  if (!delivery) return res.status(404).json({ message: "Entrega no encontrada" });

  // Subir el PDF del contrato significa que está firmado (salvo los aceptados en línea, que ya lo están).
  const markSigned = delivery.status !== "aceptado" && delivery.status !== "firmado";
  const statusAudit = markSigned ? [prisma.auditLog.create({
    data: {
      usuario_email: req.identity.email,
      usuario_nombre: req.identity.name,
      accion: "cambio_estado_contrato",
      entidad: "Delivery",
      entidad_id: delivery.id,
      entidad_label: [delivery.recipient_name, delivery.equipment_asset].filter(Boolean).join(" · "),
      valor_anterior: delivery.status || "pendiente",
      valor_nuevo: "firmado",
      observacion: "Contrato firmado adjuntado en PDF",
      fecha: new Date().toISOString(),
      created_by: req.identity.email,
      created_by_id: req.identity.subject,
    },
  })] : [];
  const [updated] = await prisma.$transaction([
    prisma.delivery.update({
      where: { id: deliveryId },
      data: { document_url: documentUrl, document_name: documentName || null, ...(markSigned ? { status: "firmado" } : {}) },
    }),
    ...statusAudit,
    prisma.auditLog.create({
      data: {
        usuario_email: req.identity.email,
        usuario_nombre: req.identity.name,
        accion: delivery.document_url ? "reemplazo_pdf_entrega" : "adjunto_pdf_entrega",
        entidad: "Delivery",
        entidad_id: delivery.id,
        entidad_label: [delivery.recipient_name, delivery.equipment_asset].filter(Boolean).join(" · "),
        valor_anterior: delivery.document_name || delivery.document_url || null,
        valor_nuevo: documentName || documentUrl,
        fecha: new Date().toISOString(),
        created_by: req.identity.email,
        created_by_id: req.identity.subject,
      },
    }),
  ]);
  res.json(safeRecord(updated));
}));

app.post("/api/functions/inventoryReports", asyncRoute(async (_req, res) => {
  res.json(await getInventoryReports(prisma));
}));

app.post("/api/functions/ocsSyncStatus", asyncRoute(async (_req, res) => {
  const [lastSync, running] = await Promise.all([
    prisma.ocsSyncLog.findFirst({ orderBy: { created_date: "desc" } }),
    isOcsSyncGloballyRunning(),
  ]);
  res.json({ running, lastSync });
}));

app.post("/api/functions/syncOcs", requireAdmin, asyncRoute(async (req, res) => {
  const result = await startOcsSync(prisma, req.identity.email || req.identity.subject || "manual");
  if (!result.started) {
    return res.status(409).json({ message: "Ya hay una sincronización OCS en curso", ...result });
  }
  rearmOcsAfter(result.completion);
  res.status(202).json({ started: true, logId: result.log.id });
}));

app.post("/api/functions/generateContractPdf", asyncRoute(async (req, res) => {
  const deliveryId = req.body?.deliveryId;
  if (!deliveryId) return res.status(400).json({ message: "deliveryId requerido" });
  const delivery = await prisma.delivery.findUnique({ where: { id: deliveryId } });
  if (!delivery) return res.status(404).json({ message: "Entrega no encontrada" });
  res.type("html").send(renderContractHtml(delivery));
}));

app.post("/api/uploads", requireAdmin, upload.single("file"), (req, res) => {
  if (!req.file) return res.status(400).json({ message: "Archivo requerido" });
  res.status(201).json({ file_url: `${appBasePath}/uploads/${encodeURIComponent(req.file.filename)}` });
});

app.use("/uploads", requireIdentity, express.static(uploadPath, { fallthrough: false }));

if (fs.existsSync(distPath)) {
  app.use(express.static(distPath, { index: false }));
  app.get(/.*/, (_req, res) => res.sendFile(path.join(distPath, "index.html")));
}

app.use((req, res) => res.status(404).json({ message: `Ruta no encontrada: ${req.method} ${req.path}` }));
app.use((error, _req, res, _next) => {
  console.error(error);
  const status = Number(error.status || error.statusCode || 500);
  res.status(status).json({ message: status >= 500 ? "Error interno del servidor" : error.message });
});

const server = app.listen(port, "0.0.0.0", () => {
  console.log(`control-entrega-de-activos escuchando en 0.0.0.0:${port}`);
});

let ocsTimer = null;

function clearOcsTimer() {
  if (!ocsTimer) return;
  clearTimeout(ocsTimer);
  ocsTimer = null;
}

function scheduleOcsRetry(error) {
  const retryMinutes = Number(process.env.OCS_RETRY_INTERVAL_MINUTES || 60);
  const retryMs = (Number.isFinite(retryMinutes) && retryMinutes > 0 ? retryMinutes : 60) * 60_000;
  console.error(`Se reintentará programar OCS en ${Math.round(retryMs / 60_000)} minutos:`, error);
  clearOcsTimer();
  ocsTimer = setTimeout(() => {
    ocsTimer = null;
    scheduleNextOcsSync().catch(scheduleOcsRetry);
  }, retryMs);
  ocsTimer.unref?.();
}

function ocsScheduleIntervals() {
  const intervalHours = Number(process.env.OCS_SYNC_INTERVAL_HOURS || 24);
  const intervalMs = (Number.isFinite(intervalHours) && intervalHours > 0 ? intervalHours : 24) * 3_600_000;
  const retryMinutes = Number(process.env.OCS_RETRY_INTERVAL_MINUTES || 60);
  const retryMs = (Number.isFinite(retryMinutes) && retryMinutes > 0 ? retryMinutes : 60) * 60_000;
  return { intervalMs, retryMs };
}

async function readOcsScheduleState() {
  const { intervalMs, retryMs } = ocsScheduleIntervals();
  let lastSync = await prisma.ocsSyncLog.findFirst({ orderBy: { created_date: "desc" } });
  const globallyRunning = await isOcsSyncGloballyRunning();

  if (lastSync?.status === "running" && !globallyRunning) {
    await prisma.ocsSyncLog.updateMany({
      where: { id: lastSync.id, status: "running" },
      data: {
        status: "failed",
        finished_at: new Date().toISOString(),
        errors: (lastSync.errors || 0) + 1,
        error_details: JSON.stringify({ fatal: "Sincronización interrumpida por reinicio del servicio" }),
      },
    });
    lastSync = await prisma.ocsSyncLog.findFirst({ orderBy: { created_date: "desc" } });
  }

  const elapsedMs = lastSync ? Date.now() - lastSync.created_date.getTime() : intervalMs;
  const targetInterval = lastSync && ["failed", "completed_with_warnings"].includes(lastSync.status)
    ? retryMs
    : intervalMs;
  return { globallyRunning, elapsedMs: Math.max(0, elapsedMs), targetInterval, retryMs };
}

async function runScheduledOcsSync() {
  ocsTimer = null;
  try {
    const state = await readOcsScheduleState();
    if (!state.globallyRunning && state.elapsedMs >= state.targetInterval) {
      const result = await startOcsSync(prisma, "automatico-24h");
      if (result.started && result.completion) await result.completion;
    }
  } catch (error) {
    console.error("No se pudo iniciar la sincronización OCS automática:", error);
  }

  try {
    await scheduleNextOcsSync();
  } catch (error) {
    scheduleOcsRetry(error);
  }
}

async function scheduleNextOcsSync() {
  if (!process.env.OCS_BASE_URL || process.env.OCS_AUTO_SYNC === "false") {
    clearOcsTimer();
    return;
  }

  const state = await readOcsScheduleState();
  const delayMs = state.globallyRunning
    ? state.retryMs
    : Math.max(60_000, state.targetInterval - state.elapsedMs);

  clearOcsTimer();
  ocsTimer = setTimeout(runScheduledOcsSync, delayMs);
  ocsTimer.unref?.();
  console.log(`Próxima sincronización OCS programada en ${Math.round(delayMs / 60_000)} minutos`);
}

function rearmOcsAfter(completion) {
  clearOcsTimer();
  Promise.resolve(completion)
    .catch((error) => console.error("La sincronización OCS manual finalizó con error:", error))
    .finally(() => scheduleNextOcsSync())
    .catch(scheduleOcsRetry);
}

scheduleNextOcsSync().catch(scheduleOcsRetry);

async function shutdown(signal) {
  console.log(`Cierre solicitado por ${signal}`);
  clearOcsTimer();
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
