// Plantilla de la "Normativa corporativa de portátiles" que se firma en cada entrega de notebook.
// El texto es el del modelo vigente (Constancia de Entrega de Notebook). Solo se completan los
// datos de la entrega; para cambiar cláusulas o firmante, editar las constantes de este archivo.

const COMPANY = {
  name: "NEPHROLOGY S.A.",
  footerAddress: "Austria 2008 (CP1425APQ) Ciudad Autónoma de Buenos Aires- Argentina",
  phone: "Tel:. 011-3987-7200",
};

const REPRESENTATIVE = {
  inBody: "Sra. Gomez Coll Julieta María, DNI 36.194.528",
  signatureName: "Julieta Gomez Coll",
  signatureTitle: "Gerente de Recursos Humanos y Sistemas",
  signatureCompany: "Nephrology S.A",
};

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
})[character]);

// Campo a completar: el dato subrayado, o una línea vacía para completar a mano.
function field(value, width = "12em") {
  const text = String(value ?? "").trim();
  return text
    ? `<span class="field">${escapeHtml(text)}</span>`
    : `<span class="field empty" style="min-width:${width}">&nbsp;</span>`;
}

function longDate(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T12:00:00Z`) : new Date(text);
  if (Number.isNaN(parsed.getTime())) return text;
  return new Intl.DateTimeFormat("es-AR", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
    .format(parsed);
}

// El modelo dice "..., <localidad> de Buenos Aires". Si la localidad ya es la Ciudad Autónoma de
// Buenos Aires, no se repite "de Buenos Aires".
function locality(city) {
  const text = String(city ?? "").trim();
  if (!text) return `${field("", "10em")} de <strong>Buenos Aires</strong>`;
  if (/buenos aires/i.test(text)) return field(text);
  return `${field(text)} de <strong>Buenos Aires</strong>`;
}

const pageChrome = `
  <div class="logo" aria-label="ITAC Instituto de Trasplantes y Alta Complejidad">
    <span class="logo-mark">ITAC</span>
    <span class="logo-text">Instituto de Trasplantes<br>y Alta Complejidad</span>
  </div>`;

const pageFooter = `
  <footer>
    <span>${COMPANY.name}</span><span>${COMPANY.footerAddress}</span><br>${COMPANY.phone}
  </footer>`;

export function renderContractHtml(delivery) {
  const date = longDate(delivery.delivery_date);
  const brandModel = [delivery.equipment_brand, delivery.equipment_model].filter(Boolean).join(" ");

  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>Normativa corporativa de portátiles · ${escapeHtml(delivery.recipient_name)} · ${escapeHtml(delivery.equipment_asset)}</title>
<style>
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #e5e7eb; font-family: Calibri, Carlito, "Segoe UI", Arial, sans-serif; color: #111; }
  .toolbar { position: sticky; top: 0; z-index: 2; display: flex; justify-content: center; gap: 12px; padding: 10px; background: #1f2937; }
  .toolbar button { font: 600 14px system-ui, sans-serif; padding: 8px 18px; border: 0; border-radius: 6px; background: #f97316; color: #fff; cursor: pointer; }
  .page { position: relative; width: 210mm; min-height: 297mm; margin: 16px auto; padding: 32mm 22mm 30mm; background: #fff; box-shadow: 0 2px 10px rgb(0 0 0 / .15); font-size: 11pt; line-height: 1.75; }
  .logo { position: absolute; top: 10mm; left: 22mm; display: flex; flex-direction: column; color: #f37021; line-height: 1; }
  .logo-mark { font: 300 30pt/1 "Segoe UI", Arial, sans-serif; letter-spacing: 1px; }
  .logo-text { font: 600 7pt/1.15 Arial, sans-serif; margin-top: 2px; padding-left: 4px; }
  footer { position: absolute; left: 22mm; right: 22mm; bottom: 12mm; border-bottom: 1px solid #000; font: 10pt "Times New Roman", serif; line-height: 1.25; padding-bottom: 2px; }
  footer span + span { margin-left: 18px; }
  .date-line { text-align: right; margin: 0 0 22px; }
  h1 { text-align: center; font-size: 11pt; text-decoration: underline; margin: 0 0 22px; }
  p { margin: 0 0 16px; text-align: justify; }
  .clause { font-weight: bold; text-decoration: underline; }
  .field { display: inline-block; min-width: 9em; border-bottom: 1px solid #000; padding: 0 4px; line-height: 1.3; font-family: Arial, sans-serif; font-size: 10pt; }
  .closing { font-weight: bold; font-style: italic; margin-top: 30px; }
  table.devices { width: 100%; border-collapse: collapse; margin: 6px 0 24px; }
  table.devices th { background: #000; color: #fff; padding: 4px; font-size: 11pt; }
  table.devices td { border: 1px solid #000; height: 18mm; text-align: center; font-family: Arial, sans-serif; font-size: 10pt; }
  .signatures { display: grid; grid-template-columns: 1fr 1fr; gap: 10mm; margin-top: 22mm; text-align: center; line-height: 1.35; }
  .signatures > div { border-top: 2px solid #000; padding-top: 4px; }
  .signer { display: block; text-align: left; font-family: Arial, sans-serif; font-size: 10pt; }
  @media print {
    body { background: #fff; }
    .toolbar { display: none; }
    .page { margin: 0; box-shadow: none; page-break-after: always; break-after: page; }
    .page:last-of-type { page-break-after: auto; break-after: auto; }
  }
</style>
</head>
<body>
<div class="toolbar"><button type="button" onclick="window.print()">Imprimir / Guardar PDF</button></div>

<section class="page">
  ${pageChrome}
  <p class="date-line">Buenos Aires, ${field(date, "11em")}</p>
  <h1>NORMATIVA CORPORATIVA DE PORTATILES</h1>
  <p>Entre NEPHROLOGY S.A., domiciliada en Austria 2008, CP1425, de la Ciudad Autónoma de Buenos Aires, representada en este acto por la <strong>${REPRESENTATIVE.inBody}</strong> en su carácter de apoderada (en adelante, la “Compañía”) por una parte, y por la otra parte, el <strong>Sr/a.</strong> ${field(delivery.recipient_name, "16em")}<strong>, DNI</strong> ${field(delivery.recipient_dni, "8em")}<strong>, con domicilio real en</strong> ${field(delivery.recipient_address, "18em")}, ${locality(delivery.recipient_city)} (en adelante, la “Empleada”), se acuerda celebrar el presente convenio, sujeto a las siguientes cláusulas y condiciones:</p>
  <p><span class="clause">PRIMERA</span>: La Compañía concede en calidad de préstamo de uso gratuito al Empleado, y este acepta, una notebook marca ${field(delivery.equipment_brand, "8em")}, modelo ${field(delivery.equipment_model, "8em")} con número de serie ${field(delivery.equipment_serial, "8em")} para desempeñar sus tareas en la compañía.</p>
  <p><span class="clause">SEGUNDA</span>: El responsable de un equipo portátil es aquel Empleado al que se le haya facilitado para desempeñar sus tareas. En el inventario de activos debe quedar reflejado el identificador del equipo y su responsable, así como el uso que se da al portátil, y el software y hardware que son requeridos por el Empleado.</p>
  <p>La manipulación de los ordenadores portátiles queda restringida al departamento responsable de su mantenimiento. Por tanto, queda prohibido que el Empleado instale software o modifique las configuraciones sin autorización del departamento competente ya que estas modificaciones pueden comprometer la integridad del equipo y por extensión de los sistemas de la empresa.</p>
  <p><span class="clause">TERCERA</span>: En los equipos portátiles hay que tener especial cuidado con la información que se almacena. Por tanto, toda la información corporativa que no sea estrictamente necesaria para el desarrollo de las tareas del Empleado no debe almacenarse en el equipo. En cualquier caso, toda la información confidencial debe almacenarse cifrada. Previo a la devolución del equipo, la información debe ser eliminada del equipo.</p>
  <p><span class="clause">CUARTA</span>: Hay que tener especial cuidado con las redes a las que conecte el equipo portátil. Las conexiones a redes ajenas a las de la organización deben quedar reducidas a aquellas estrictamente necesarias para ejecutar las tareas propias del Empleado, y siempre que sean redes conocidas y privadas. La conexión a redes no confiables pone en peligro la seguridad del equipo y por extensión, la de toda la organización.</p>
  ${pageFooter}
</section>

<section class="page">
  ${pageChrome}
  <p>Si se sospecha la infección por virus u otro software malicioso, el Empleado debe notificar a la mayor brevedad posible al personal técnico responsable.</p>
  <p><span class="clause">QUINTA</span>: El equipo no debe quedar expuesto a altas temperaturas que puedan dañar sus componentes o impedir que se pueda acceder a la información almacenada en el mismo.<br>En ningún caso se debe dejar el portátil solo en un automóvil ni dejarlo visible o fácilmente accesible. Si se trabaja con él en lugares donde al finalizar la jornada no se garantice la custodia del equipo, éste debe quedar anclado con un candado de seguridad o guardado en un armario de seguridad.<br>En caso de robo o pérdida del equipo el Empleado debe notificar de manera inmediata al personal técnico responsable, facilitando toda la información posible acerca del hecho.</p>
  <p><span class="clause">SEXTA</span>: el Empleado es el responsable del equipo portátil que se le ha facilitado para el correcto desempeño de sus tareas. Por tanto, es ésta la que debe garantizar la seguridad tanto del equipo como de la información que contiene.</p>
  <p><span class="clause">SEPTIMA:</span> Ante la extinción del vínculo laboral, ya sea por finalización de contrato o renuncia, el Empleado se compromete a la devolución del equipo en un periodo de 2 días hábiles en igual estado al que el entregado, salvo el deterioro por el uso normal del mismo.</p>
  <p><span class="clause">OCTAVA</span>: el Empleado deberá restituir la herramienta prestada conforme lo establecido en la cláusula anterior. Si la restitución no se realizara en la forma y términos acordados, la Empleada deberá abonar en concepto de cláusula penal la suma de $1000.- (PESOS MIL) por cada día de atraso. La herramienta prestada deberá ser devuelta en el estado en que se halle sin perjuicio de la indemnización que pudiera corresponder como consecuencia del deterioro por mal uso o uso irregular de las mismas.</p>
  <p><span class="clause">NOVENA</span>: Si el Empleado no restituyere la cosa por haber perdido la misma o por su propia culpa, abonará a la Compañía el valor total de la misma.</p>
  <p><span class="clause">DECIMA</span>: La herramienta prestada es de propiedad exclusiva de la Compañía con todos los derechos y atribuciones inherentes a ese derecho.</p>
  <p class="closing">Esta normativa es de obligado cumplimiento, así como todas las relativas a la seguridad de los sistemas de la información que disponga la organización.</p>
  ${pageFooter}
</section>

<section class="page">
  ${pageChrome}
  <table class="devices">
    <thead><tr><th>Nombre del dispositivo</th><th>Marca / Modelo</th><th>N° de Serie</th></tr></thead>
    <tbody><tr>
      <td>${field(delivery.equipment_asset, "8em")}</td>
      <td>${field(brandModel, "8em")}</td>
      <td>${field(delivery.equipment_serial, "8em")}</td>
    </tr></tbody>
  </table>
  <p>El Empleado confirma haber recibido el equipo en perfectas condiciones de estado y con su transformador. Asimismo, se compromete a cumplir con todas las normas establecidas en los incisos anteriores.</p>
  <p><strong>EN PRUEBA DE CONFORMIDAD</strong> se firman dos ejemplares de un mismo tenor, uno para el Empleado y uno para la Compañía, en la Ciudad Autónoma de Buenos Aires al ${field(date, "10em")}.</p>
  <div class="signatures">
    <div>Firma del Empleado<span class="signer">${escapeHtml(delivery.recipient_name)}</span></div>
    <div>${REPRESENTATIVE.signatureName}<br>${REPRESENTATIVE.signatureTitle}<br>${REPRESENTATIVE.signatureCompany}</div>
  </div>
  ${pageFooter}
</section>
</body>
</html>`;
}
