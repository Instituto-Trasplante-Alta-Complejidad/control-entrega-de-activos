import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/components/ui/use-toast";
import { FileText, Loader2, Send, X } from "lucide-react";
import { format } from "date-fns";

export default function NewDelivery() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [selectedEquipmentId, setSelectedEquipmentId] = useState("");
  const [pdfFile, setPdfFile] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [fileInputKey, setFileInputKey] = useState(0);

  const [form, setForm] = useState({
    recipient_name: "",
    recipient_email: "",
    recipient_dni: "",
    recipient_address: "",
    recipient_city: "Ciudad Autónoma de Buenos Aires",
    department: "",
    delivery_date: format(new Date(), "yyyy-MM-dd"),
  });

  const { data: equipment = [] } = useQuery({
    queryKey: ["equipment"],
    queryFn: () => base44.entities.Equipment.list("-created_date", 500),
  });

  const filteredEquipment = equipment.filter((e) => e.status === "disponible" && e.type === "notebook");
  const selectedEquipment = equipment.find((e) => e.id === selectedEquipmentId);

  const choosePdf = (file) => {
    if (!file) return setPdfFile(null);
    const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
    if (!isPdf) {
      toast({ title: "Archivo no válido", description: "Solo se pueden adjuntar archivos PDF", variant: "destructive" });
      setFileInputKey((key) => key + 1);
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      toast({ title: "Archivo demasiado grande", description: "El PDF puede pesar hasta 20 MB", variant: "destructive" });
      setFileInputKey((key) => key + 1);
      return;
    }
    setPdfFile(file);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!selectedEquipmentId) {
      toast({ title: "Error", description: "Seleccioná un equipo", variant: "destructive", duration: 1500 });
      return;
    }
    setSubmitting(true);
    try {
      await registerDelivery();
    } catch (error) {
      toast({ title: "No se pudo registrar la entrega", description: error.message, variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  const registerDelivery = async () => {
    let document = {};
    if (pdfFile) {
      const uploaded = await base44.integrations.Core.UploadFile({ file: pdfFile });
      document = { document_url: uploaded.file_url, document_name: pdfFile.name };
    }
    const deliveryData = {
      ...document,
      ...form,
      equipment_id: selectedEquipmentId,
      equipment_type: selectedEquipment.type,
      equipment_brand: selectedEquipment.brand,
      equipment_model: selectedEquipment.model,
      equipment_serial: selectedEquipment.serial_number,
      equipment_asset: selectedEquipment.asset_number,
      status: "pendiente",
    };
    await base44.entities.Delivery.create(deliveryData);
    await base44.entities.Equipment.update(selectedEquipmentId, {
      status: "asignado",
      department: form.department,
      assigned_to: form.recipient_name,
      delivery_date: form.delivery_date,
    });
    queryClient.invalidateQueries({ queryKey: ["equipment"] });
    queryClient.invalidateQueries({ queryKey: ["deliveries"] });
    toast({ title: "Entrega registrada", description: "La entrega se registró correctamente", duration: 1500 });
    setForm({
      recipient_name: "", recipient_email: "", recipient_dni: "", recipient_address: "",
      recipient_city: "Ciudad Autónoma de Buenos Aires", department: "",
      delivery_date: format(new Date(), "yyyy-MM-dd"),
    });
    setSelectedEquipmentId("");
    setPdfFile(null);
    setFileInputKey((key) => key + 1);
  };

  return (
    <div className="p-6 md:p-8 max-w-3xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Nueva Entrega</h1>
        <p className="text-sm text-muted-foreground mt-1">Registrá la entrega de una laptop a un usuario</p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Laptop a entregar</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Select value={selectedEquipmentId} onValueChange={setSelectedEquipmentId}>
              <SelectTrigger><SelectValue placeholder="Seleccionar notebook disponible..." /></SelectTrigger>
              <SelectContent>
                {filteredEquipment.map((eq) => (
                  <SelectItem key={eq.id} value={eq.id}>
                    {eq.asset_number} — {eq.brand} {eq.model} ({eq.serial_number})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectedEquipment && (
              <div className="mt-3 p-3 bg-muted rounded-lg text-sm space-y-1">
                <p><span className="font-medium">Tipo:</span> {selectedEquipment.type}</p>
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
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Nombre completo *</Label>
                <Input value={form.recipient_name} onChange={(e) => setForm({ ...form, recipient_name: e.target.value })} required />
              </div>
              <div className="space-y-2">
                <Label>Email *</Label>
                <Input type="email" value={form.recipient_email} onChange={(e) => setForm({ ...form, recipient_email: e.target.value })} required />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>DNI</Label>
                <Input value={form.recipient_dni} onChange={(e) => setForm({ ...form, recipient_dni: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label>Gerencia / Sector</Label>
                <Input value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} />
              </div>
            </div>
            <div className="space-y-2">
              <Label>Domicilio</Label>
              <Input value={form.recipient_address} onChange={(e) => setForm({ ...form, recipient_address: e.target.value })} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Ciudad</Label>
                <Select value={form.recipient_city} onValueChange={(val) => setForm({ ...form, recipient_city: val })}>
                  <SelectTrigger><SelectValue placeholder="Seleccionar ciudad..." /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Ciudad Autónoma de Buenos Aires">Ciudad Autónoma de Buenos Aires</SelectItem>
                    <SelectItem value="La Plata">La Plata</SelectItem>
                    <SelectItem value="Mar del Plata">Mar del Plata</SelectItem>
                    <SelectItem value="Quilmes">Quilmes</SelectItem>
                    <SelectItem value="Lanús">Lanús</SelectItem>
                    <SelectItem value="Lomas de Zamora">Lomas de Zamora</SelectItem>
                    <SelectItem value="Almirante Brown">Almirante Brown</SelectItem>
                    <SelectItem value="Morón">Morón</SelectItem>
                    <SelectItem value="Tigre">Tigre</SelectItem>
                    <SelectItem value="San Isidro">San Isidro</SelectItem>
                    <SelectItem value="Vicente López">Vicente López</SelectItem>
                    <SelectItem value="General San Martín">General San Martín</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Fecha de entrega *</Label>
                <Input type="date" value={form.delivery_date} onChange={(e) => setForm({ ...form, delivery_date: e.target.value })} required />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Documento de la entrega (opcional)</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <Input
              key={fileInputKey}
              type="file"
              accept="application/pdf,.pdf"
              onChange={(e) => choosePdf(e.target.files?.[0] || null)}
              aria-label="Adjuntar PDF de la entrega"
            />
            {pdfFile ? (
              <div className="flex items-center justify-between gap-2 rounded-lg bg-muted px-3 py-2 text-sm">
                <span className="flex min-w-0 items-center gap-2">
                  <FileText className="h-4 w-4 shrink-0 text-red-600" />
                  <span className="truncate">{pdfFile.name}</span>
                </span>
                <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={() => { setPdfFile(null); setFileInputKey((key) => key + 1); }}>
                  <X className="h-4 w-4" /><span className="sr-only">Quitar PDF</span>
                </Button>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">PDF de hasta 20 MB. Se podrá ver desde Contratos; también se puede adjuntar más tarde.</p>
            )}
          </CardContent>
        </Card>

        <Button type="submit" className="w-full gap-2" size="lg" disabled={submitting}>
          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Registrar Entrega de Equipo
        </Button>
      </form>
    </div>
  );
}
