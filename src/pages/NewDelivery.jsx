import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { AlertTriangle, CheckCircle2, DatabaseZap, FileText, Loader2, Send, Upload, X } from "lucide-react";

import { api } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";

const CITY_SUGGESTIONS = [
  "Ciudad Autónoma de Buenos Aires", "La Plata", "Mar del Plata", "Quilmes", "Lanús", "Lomas de Zamora",
  "Almirante Brown", "Morón", "Tigre", "San Isidro", "Vicente López", "General San Martín",
];
const MAX_PDF_BYTES = 20 * 1024 * 1024;

const emptyForm = () => ({
  recipient_name: "",
  recipient_email: "",
  recipient_dni: "",
  recipient_address: "",
  recipient_city: "Ciudad Autónoma de Buenos Aires",
  department: "",
  delivery_date: format(new Date(), "yyyy-MM-dd"),
});

const isPdf = (file) => file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");

// Resumen de lo que se leyó del PDF y de lo que hay que revisar.
function ExtractionSummary({ extraction, equipment, onCreateFromOcs, creatingFromOcs }) {
  const notes = [];
  if (!extraction.recognized) {
    notes.push(extraction.hasText
      ? "El PDF no tiene el formato de la Normativa corporativa de portátiles: completá los datos a mano."
      : "No se pudo leer texto del PDF (¿es un escaneo?): completá los datos a mano. El PDF queda adjunto igual.");
  } else {
    if (extraction.missing.length > 0) notes.push(`No se encontró en el PDF: ${extraction.missing.join(", ")}.`);
    if (!equipment) {
      notes.push(`No hay ningún equipo con el activo "${extraction.fields.equipment_asset || "—"}" ni la serie "${extraction.fields.equipment_serial || "—"}" en el inventario. Si figura en OCS, podés darlo de alta con sus datos; si no, elegilo a mano.`);
    } else {
      if (equipment.status !== "disponible") {
        notes.push(`El equipo ${equipment.asset_number} figura como "${equipment.status}"${equipment.assigned_to ? ` (asignado a ${equipment.assigned_to})` : ""}. Al registrar la entrega pasa a asignado a esta persona.`);
      }
      const pdfSerial = String(extraction.fields.equipment_serial || "").trim().toUpperCase();
      if (pdfSerial && pdfSerial !== String(equipment.serial_number || "").trim().toUpperCase()) {
        notes.push(`La serie del PDF (${extraction.fields.equipment_serial}) no coincide con la del inventario (${equipment.serial_number || "sin serie"}).`);
      }
    }
  }

  const ok = extraction.recognized && notes.length === 0;
  return (
    <div className={`rounded-lg border p-3 text-sm ${ok ? "border-green-200 bg-green-50 text-green-800" : "border-amber-200 bg-amber-50 text-amber-900"}`}>
      <p className="flex items-center gap-2 font-medium">
        {ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
        {ok ? "Datos completados desde el PDF. Revisalos y registrá la entrega." : "Datos completados desde el PDF, con observaciones:"}
      </p>
      {notes.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-6">
          {notes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      )}
      {extraction.recognized && !equipment && (extraction.fields.equipment_asset || extraction.fields.equipment_serial) && (
        <Button type="button" size="sm" variant="outline" className="mt-3 gap-2 bg-background" onClick={onCreateFromOcs} disabled={creatingFromOcs}>
          {creatingFromOcs ? <Loader2 className="h-4 w-4 animate-spin" /> : <DatabaseZap className="h-4 w-4" />}
          {creatingFromOcs ? "Buscando en OCS..." : `Dar de alta ${extraction.fields.equipment_asset || "el equipo"} desde OCS`}
        </Button>
      )}
    </div>
  );
}

export default function NewDelivery() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const fileInput = useRef(null);
  const [form, setForm] = useState(emptyForm);
  const [selectedEquipmentId, setSelectedEquipmentId] = useState("");
  const [attachment, setAttachment] = useState(null); // { file_url, document_name }
  const [extraction, setExtraction] = useState(null);
  const [markSigned, setMarkSigned] = useState(false);
  const [reading, setReading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [creatingFromOcs, setCreatingFromOcs] = useState(false);

  const { data: equipment = [] } = useQuery({
    queryKey: ["equipment"],
    queryFn: () => api.entities.Equipment.list("-created_date", 2000),
  });

  const selectableEquipment = useMemo(() => {
    const available = equipment.filter((item) => item.status === "disponible" && item.type === "notebook");
    const matched = extraction?.equipment;
    if (matched && !available.some((item) => item.id === matched.id)) {
      const full = equipment.find((item) => item.id === matched.id) || matched;
      return [full, ...available];
    }
    return available;
  }, [equipment, extraction]);
  const selectedEquipment = equipment.find((item) => item.id === selectedEquipmentId)
    || (extraction?.equipment?.id === selectedEquipmentId ? extraction.equipment : null);

  const setField = (field) => (event) => setForm((current) => ({ ...current, [field]: event.target.value }));

  const clearDocument = () => {
    setAttachment(null);
    setExtraction(null);
    setMarkSigned(false);
    if (fileInput.current) fileInput.current.value = "";
  };

  const readPdf = async (file) => {
    if (!file) return;
    if (!isPdf(file)) {
      toast({ title: "Archivo no válido", description: "Solo se pueden adjuntar archivos PDF", variant: "destructive" });
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      toast({ title: "Archivo demasiado grande", description: "El PDF puede pesar hasta 20 MB", variant: "destructive" });
      return;
    }
    setReading(true);
    try {
      const { data } = await api.functions.upload("extractDeliveryPdf", file);
      setAttachment({ file_url: data.file_url, document_name: data.document_name || file.name });
      setExtraction(data);
      // Un PDF subido es siempre el contrato firmado (se puede destildar).
      setMarkSigned(true);
      const fields = data.fields || {};
      setForm((current) => ({
        ...current,
        recipient_name: fields.recipient_name || current.recipient_name,
        recipient_dni: fields.recipient_dni || current.recipient_dni,
        recipient_address: fields.recipient_address || current.recipient_address,
        recipient_city: fields.recipient_city || current.recipient_city,
        delivery_date: fields.delivery_date || current.delivery_date,
      }));
      if (data.equipment) setSelectedEquipmentId(data.equipment.id);
      // El equipo no está en la app: se intenta darlo de alta desde OCS sin que haga falta tocar nada.
      else if (data.recognized && (fields.equipment_asset || fields.equipment_serial)) await createFromOcs(fields);
    } catch (error) {
      toast({ title: "No se pudo leer el PDF", description: error.message, variant: "destructive" });
    } finally {
      setReading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const createFromOcs = async (fields = extraction?.fields || {}) => {
    setCreatingFromOcs(true);
    try {
      const { data } = await api.functions.invoke("createEquipmentFromOcs", {
        asset: fields.equipment_asset || "",
        serial: fields.equipment_serial || "",
      });
      setExtraction((current) => ({ ...current, equipment: data.equipment, matchedBy: "ocs" }));
      setSelectedEquipmentId(data.equipment.id);
      await queryClient.invalidateQueries({ queryKey: ["equipment"] });
      toast({
        title: data.created ? "Equipo dado de alta desde OCS" : "El equipo ya estaba en el inventario",
        description: `${data.equipment.asset_number} — ${data.equipment.brand} ${data.equipment.model}`,
      });
    } catch (error) {
      toast({ title: "No se pudo dar de alta desde OCS", description: error.message, variant: "destructive" });
    } finally {
      setCreatingFromOcs(false);
    }
  };

  const registerDelivery = async () => {
    const created = await api.entities.Delivery.create({
      ...form,
      ...(attachment || {}),
      mark_signed: Boolean(attachment && markSigned),
      equipment_id: selectedEquipment.id,
      equipment_type: selectedEquipment.type,
      equipment_brand: selectedEquipment.brand,
      equipment_model: selectedEquipment.model,
      equipment_serial: selectedEquipment.serial_number,
      equipment_asset: selectedEquipment.asset_number,
    });
    await api.entities.Equipment.update(selectedEquipment.id, {
      status: "asignado",
      department: form.department,
      assigned_to: form.recipient_name,
      delivery_date: form.delivery_date,
    });
    return created;
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!selectedEquipment) {
      toast({ title: "Falta el equipo", description: "Elegí la notebook que se entrega", variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      const created = await registerDelivery();
      queryClient.invalidateQueries({ queryKey: ["equipment"] });
      queryClient.invalidateQueries({ queryKey: ["deliveries"] });
      toast({
        title: "Entrega registrada",
        description: created.status === "firmado" ? "Quedó registrada como firmada, con el PDF adjunto." : "La entrega quedó pendiente de firma.",
      });
      setForm(emptyForm());
      setSelectedEquipmentId("");
      clearDocument();
    } catch (error) {
      toast({ title: "No se pudo registrar la entrega", description: error.message, variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6 md:p-8">
      <div>
        <h1 className="text-2xl font-bold">Nueva Entrega</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Subí el PDF del contrato firmado: los datos del empleado y del equipo se completan solos.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Contrato (PDF)</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <input
              ref={fileInput}
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(event) => readPdf(event.target.files?.[0] || null)}
            />
            {attachment ? (
              <div className="flex items-center justify-between gap-2 rounded-lg bg-muted px-3 py-2 text-sm">
                <span className="flex min-w-0 items-center gap-2">
                  <FileText className="h-4 w-4 shrink-0 text-red-600" />
                  <a href={attachment.file_url} target="_blank" rel="noopener noreferrer" className="truncate underline-offset-2 hover:underline">
                    {attachment.document_name}
                  </a>
                </span>
                <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={clearDocument}>
                  <X className="h-4 w-4" /><span className="sr-only">Quitar PDF</span>
                </Button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => { event.preventDefault(); readPdf(event.dataTransfer.files?.[0] || null); }}
                disabled={reading}
                className="flex w-full flex-col items-center gap-2 rounded-lg border-2 border-dashed border-border px-4 py-8 text-sm text-muted-foreground transition hover:border-primary hover:bg-muted/40"
              >
                {reading ? <Loader2 className="h-6 w-6 animate-spin" /> : <Upload className="h-6 w-6" />}
                <span className="font-medium text-foreground">{reading ? "Leyendo el PDF..." : "Elegí o arrastrá el PDF del contrato"}</span>
                <span>Normativa corporativa de portátiles, hasta 20 MB. También podés completar todo a mano.</span>
              </button>
            )}
            {extraction && (
              <ExtractionSummary
                extraction={extraction}
                equipment={extraction.equipment}
                onCreateFromOcs={() => createFromOcs()}
                creatingFromOcs={creatingFromOcs}
              />
            )}
            {attachment && (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={markSigned} onCheckedChange={(checked) => setMarkSigned(checked === true)} />
                Registrar el contrato como firmado
                <span className="text-xs text-muted-foreground">{extraction?.signed ? "(el PDF trae la firma de DocuSign)" : "(el PDF subido es el contrato firmado)"}</span>
              </label>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Laptop a entregar</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Select value={selectedEquipmentId} onValueChange={setSelectedEquipmentId}>
              <SelectTrigger><SelectValue placeholder="Seleccionar notebook disponible..." /></SelectTrigger>
              <SelectContent>
                {selectableEquipment.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.asset_number} — {item.brand} {item.model} ({item.serial_number})
                    {item.status !== "disponible" ? ` · ${item.status}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectedEquipment && (
              <div className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg bg-muted p-3 text-sm">
                <p><span className="font-medium">Activo:</span> {selectedEquipment.asset_number}</p>
                <p><span className="font-medium">Marca:</span> {selectedEquipment.brand}</p>
                <p><span className="font-medium">Modelo:</span> {selectedEquipment.model}</p>
                <p><span className="font-medium">N° Serie:</span> {selectedEquipment.serial_number}</p>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Datos del destinatario</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="recipient_name">Nombre completo *</Label>
                <Input id="recipient_name" value={form.recipient_name} onChange={setField("recipient_name")} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="recipient_dni">DNI</Label>
                <Input id="recipient_dni" value={form.recipient_dni} onChange={setField("recipient_dni")} />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="recipient_email">Email</Label>
                <Input id="recipient_email" type="email" value={form.recipient_email} onChange={setField("recipient_email")} placeholder="Opcional" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="department">Gerencia / Sector</Label>
                <Input id="department" value={form.department} onChange={setField("department")} />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="recipient_address">Domicilio</Label>
              <Input id="recipient_address" value={form.recipient_address} onChange={setField("recipient_address")} />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="recipient_city">Localidad</Label>
                <Input id="recipient_city" list="city-suggestions" value={form.recipient_city} onChange={setField("recipient_city")} />
                <datalist id="city-suggestions">
                  {CITY_SUGGESTIONS.map((city) => <option key={city} value={city} />)}
                </datalist>
              </div>
              <div className="space-y-2">
                <Label htmlFor="delivery_date">Fecha de entrega *</Label>
                <Input id="delivery_date" type="date" value={form.delivery_date} onChange={setField("delivery_date")} required />
              </div>
            </div>
          </CardContent>
        </Card>

        <Button type="submit" className="w-full gap-2" size="lg" disabled={submitting || reading}>
          {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          {attachment && markSigned ? "Registrar entrega firmada" : "Registrar entrega"}
        </Button>
      </form>
    </div>
  );
}
