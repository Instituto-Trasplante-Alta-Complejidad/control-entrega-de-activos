import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { Printer, QrCode, Search } from "lucide-react";

import { api } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { qrUrl } from "@/lib/qr";

const SIZES = {
  small: { label: "Chica (4 por fila)", columns: 4, qr: 110, text: "text-sm" },
  large: { label: "Grande (3 por fila)", columns: 3, qr: 150, text: "text-lg" },
};

// Impresión de etiquetas QR: se eligen los equipos y se imprime una hoja con QR + número.
export default function QrLabels() {
  const [search, setSearch] = useState("");
  const [type, setType] = useState("all");
  const [status, setStatus] = useState("active");
  const [size, setSize] = useState("small");
  const [selected, setSelected] = useState(() => new Set());

  const { data: equipment = [], isLoading } = useQuery({
    queryKey: ["equipment", "qr-labels"],
    queryFn: () => api.entities.Equipment.list("asset_number", 5000),
  });

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return equipment.filter((item) => {
      if (!item.qr_token) return false;
      if (type !== "all" && item.type !== type) return false;
      if (status === "active" && item.status === "baja") return false;
      if (!["all", "active"].includes(status) && item.status !== status) return false;
      if (!term) return true;
      return [item.asset_number, item.serial_number, item.assigned_to, item.username, item.model]
        .some((value) => String(value || "").toLowerCase().includes(term));
    });
  }, [equipment, search, type, status]);

  const toPrint = equipment.filter((item) => selected.has(item.id) && item.qr_token);
  const allFilteredSelected = filtered.length > 0 && filtered.every((item) => selected.has(item.id));
  const toggle = (id, checked) => setSelected((current) => {
    const next = new Set(current);
    if (checked) next.add(id); else next.delete(id);
    return next;
  });
  const toggleFiltered = (checked) => setSelected((current) => {
    const next = new Set(current);
    filtered.forEach((item) => (checked ? next.add(item.id) : next.delete(item.id)));
    return next;
  });
  const config = SIZES[size];

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-5 md:p-8">
      <style>{`
        @media print {
          @page { size: A4; margin: 10mm; }
          body * { visibility: hidden !important; }
          #qr-print-area, #qr-print-area * { visibility: visible !important; }
          #qr-print-area { position: absolute; left: 0; top: 0; width: 100%; }
          .qr-label { break-inside: avoid; page-break-inside: avoid; }
        }
      `}</style>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between print:hidden">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold"><QrCode className="h-6 w-6" /> Imprimir QR</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Elegí los equipos e imprimí sus etiquetas. Al escanearlas se ve el número de equipo y la IP; Sistemas puede cambiar el estado.
          </p>
        </div>
        <Button className="gap-2 self-start" disabled={toPrint.length === 0} onClick={() => window.print()}>
          <Printer className="h-4 w-4" /> Imprimir {toPrint.length > 0 ? `${toPrint.length} etiqueta${toPrint.length === 1 ? "" : "s"}` : ""}
        </Button>
      </div>

      <Card className="print:hidden">
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-col gap-3 lg:flex-row">
            <div className="relative min-w-[16rem] flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input className="pl-9" placeholder="Buscar por activo, serie, usuario o modelo..." value={search} onChange={(event) => setSearch(event.target.value)} />
            </div>
            <Select value={type} onValueChange={setType}>
              <SelectTrigger className="lg:w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos los tipos</SelectItem>
                <SelectItem value="notebook">Notebooks</SelectItem>
                <SelectItem value="cpu">PC de escritorio</SelectItem>
              </SelectContent>
            </Select>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger className="lg:w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="active">Activos (sin bajas)</SelectItem>
                <SelectItem value="all">Todos</SelectItem>
                <SelectItem value="disponible">Disponibles</SelectItem>
                <SelectItem value="asignado">Asignados</SelectItem>
              </SelectContent>
            </Select>
            <Select value={size} onValueChange={setSize}>
              <SelectTrigger className="lg:w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(SIZES).map(([value, option]) => <SelectItem key={value} value={value}>{option.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <label className="flex items-center gap-2">
              <Checkbox checked={allFilteredSelected} onCheckedChange={(checked) => toggleFiltered(checked === true)} />
              Seleccionar los {filtered.length} equipos visibles
            </label>
            {selected.size > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>Quitar selección ({selected.size})</Button>
            )}
          </div>
          <div className="max-h-72 overflow-y-auto rounded-lg border">
            {isLoading ? (
              <p className="p-4 text-sm text-muted-foreground">Cargando equipos...</p>
            ) : filtered.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">Ningún equipo coincide.</p>
            ) : filtered.map((item) => (
              <label key={item.id} className="flex cursor-pointer items-center gap-3 border-b px-3 py-2 text-sm last:border-b-0 hover:bg-muted/40">
                <Checkbox checked={selected.has(item.id)} onCheckedChange={(checked) => toggle(item.id, checked === true)} />
                <span className="w-28 font-mono font-medium">{item.asset_number}</span>
                <span className="flex-1 truncate text-muted-foreground">
                  {[item.brand, item.model].filter(Boolean).join(" ")}{item.assigned_to ? ` · ${item.assigned_to}` : ""}
                </span>
                <span className="text-xs text-muted-foreground">{item.status}</span>
              </label>
            ))}
          </div>
        </CardContent>
      </Card>

      {toPrint.length > 0 && (
        <div>
          <p className="mb-2 text-sm font-medium print:hidden">Vista previa</p>
          <div
            id="qr-print-area"
            className="grid gap-3 rounded-lg border bg-white p-3 print:gap-2 print:border-0 print:p-0"
            style={{ gridTemplateColumns: `repeat(${config.columns}, minmax(0, 1fr))` }}
          >
            {toPrint.map((item) => (
              <div key={item.id} className="qr-label flex flex-col items-center gap-1 rounded-md border border-dashed border-slate-300 p-3 text-center">
                <QRCodeSVG value={qrUrl(item.qr_token)} size={config.qr} level="M" />
                <p className={`font-mono font-bold ${config.text}`}>{item.asset_number}</p>
                <p className="text-[10px] text-slate-500">ITAC · Escaneá para ver el equipo</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
