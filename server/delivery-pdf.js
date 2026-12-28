// Lectura de la "Normativa corporativa de portátiles" firmada (PDF) para completar una entrega.
//
// El modelo es siempre el mismo (ver contract-template.js). Los datos pueden venir escritos dentro
// del texto (PDF generado desde la app o desde Word) o superpuestos sobre las líneas del formulario
// (DocuSign los dibuja unos puntos arriba o abajo de cada línea). Para que ambos casos se lean igual,
// primero se reconstruyen las líneas por coordenadas y recién después se buscan los datos junto a
// las etiquetas fijas del modelo ("Sr/a.", "DNI", "con domicilio real en", "marca", etc.).

import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const LINE_TOLERANCE = 6; // puntos: los valores de DocuSign quedan hasta ~5 pt fuera de la línea
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto",
  "septiembre", "octubre", "noviembre", "diciembre"];

const clean = (value) => String(value ?? "")
  .replace(/_{2,}/g, " ")
  .replace(/\s+/g, " ")
  .replace(/\s+([,.])/g, "$1")
  .trim()
  .replace(/^[,.\s]+|[,\s]+$/g, "");

function groupLines(items) {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const item of sorted) {
    const line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= LINE_TOLERANCE);
    if (line) line.items.push(item);
    else lines.push({ y: item.y, items: [item] });
  }
  for (const line of lines) line.items.sort((a, b) => a.x - b.x);
  return lines.sort((a, b) => b.y - a.y);
}

async function readPages(buffer) {
  const document = await getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    disableFontFace: true,
    verbosity: 0,
  }).promise;
  try {
    const pages = [];
    for (let number = 1; number <= document.numPages; number += 1) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      const items = content.items
        .filter((item) => item.str && item.str.trim())
        .map((item) => ({ text: item.str, x: item.transform[4], y: item.transform[5] }));
      const lines = groupLines(items);
      pages.push({ lines, text: lines.map((line) => line.items.map((item) => item.text).join(" ")).join("\n") });
    }
    return pages;
  } finally {
    await document.destroy();
  }
}

// "17 de diciembre de 2026" -> "2026-12-17"
export function parseSpanishDate(value) {
  const match = String(value || "").toLowerCase().match(/(\d{1,2})\s+de\s+([a-záéíóú]+)\s+(?:de|del)\s+(\d{4})/);
  if (!match) return "";
  const month = MONTHS.indexOf(match[2].normalize("NFD").replace(/[\u0300-\u036f]/g, "")) + 1;
  if (!month) return "";
  return `${match[3]}-${String(month).padStart(2, "0")}-${match[1].padStart(2, "0")}`;
}

const pick = (text, regex, group = 1) => clean(text.match(regex)?.[group]);

// Fila de la tabla final (Nombre del dispositivo | Marca / Modelo | N° de Serie): la primera línea
// con contenido de la página que contiene "confirma haber recibido el equipo".
function deviceRow(pages) {
  const page = pages.find((candidate) => /confirma haber recibido el equipo/i.test(candidate.text));
  if (!page) return {};
  for (const line of page.lines) {
    const cells = line.items.map((item) => clean(item.text)).filter(Boolean);
    if (/confirma haber recibido/i.test(cells.join(" "))) break;
    if (cells.length >= 3 && !/nombre del dispositivo/i.test(cells.join(" "))) {
      return { asset: cells[0], brandModel: cells[1], serial: cells[cells.length - 1] };
    }
  }
  return {};
}

export async function extractDeliveryFromPdf(buffer) {
  const pages = await readPages(buffer);
  const text = pages.map((page) => page.text).join("\n");
  const flat = text.replace(/_{2,}/g, " ").replace(/\s+/g, " ");

  if (!/NORMATIVA CORPORATIVA DE PORTATILES/i.test(flat)) {
    return {
      recognized: false,
      hasText: flat.trim().length > 0,
      fields: {},
      signed: false,
      missing: [],
    };
  }

  let city = pick(flat, /domicilio real en\s*.*?,\s*,?\s*(.*?)\s*(?:de\s+Buenos Aires\s*)?\(en adelante/i);
  if (/aut[oó]noma$/i.test(city)) city = `${city} de Buenos Aires`;
  const row = deviceRow(pages);
  const dateText = pick(flat, /Buenos Aires,\s*(\d{1,2}\s+de\s+[a-záéíóú]+\s+(?:de|del)\s+\d{4})/i)
    || pick(flat, /Buenos Aires al\s*(\d{1,2}\s+de\s+[a-záéíóú]+\s+(?:de|del)\s+\d{4})/i);

  const fields = {
    recipient_name: pick(flat, /Sr\s*\/\s*a\s*\.\s*(.*?)\s*,\s*DNI/i),
    recipient_dni: pick(flat, /DNI\s*([\d.\s]{7,14}?)\s*,\s*con domicilio/i).replace(/\s/g, ""),
    recipient_address: pick(flat, /domicilio real en\s*(.*?)\s*,/i),
    recipient_city: city,
    delivery_date: parseSpanishDate(dateText),
    equipment_brand: pick(flat, /notebook marca\s*(.*?)\s*,\s*modelo/i),
    equipment_model: pick(flat, /modelo\s*(.*?)\s*con número de serie/i),
    equipment_serial: pick(flat, /número de serie\s*(.*?)\s*para desempeñar/i) || row.serial || "",
    equipment_asset: row.asset || "",
  };

  const labels = {
    recipient_name: "nombre", recipient_dni: "DNI", recipient_address: "domicilio", recipient_city: "localidad",
    delivery_date: "fecha", equipment_brand: "marca", equipment_model: "modelo", equipment_serial: "número de serie",
    equipment_asset: "nombre del dispositivo",
  };

  return {
    recognized: true,
    hasText: true,
    fields,
    signed: /Docusign Envelope ID/i.test(flat),
    missing: Object.entries(fields).filter(([, value]) => !value).map(([key]) => labels[key]),
  };
}
