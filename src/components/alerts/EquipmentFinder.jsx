import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Download, RotateCcw } from "lucide-react";
import writeXlsxFile from "write-excel-file/browser";

import { api } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const ANY = "all";
const DEFAULT_FILTERS = { ram: ANY, year: ANY, disk: ANY, storageType: ANY, type: ANY, status: "active" };

const numberIn = (value) => {
  const match = String(value ?? "").replace(",", ".").match(/\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
};
const ramGb = (item) => numberIn(item.ram_amount);
const diskUsed = (item) => (item.storage_used_percent === null || item.storage_used_percent === undefined ? null : Number(item.storage_used_percent));

function FilterSelect({ label, value, onChange, options }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
        <SelectContent>
          {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

// Búsqueda de equipos por hardware con umbrales a elección (RAM, año aproximado, disco ocupado).
export default function EquipmentFinder() {
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const set = (key) => (value) => setFilters((current) => ({ ...current, [key]: value }));

  const { data: equipment = [], isLoading } = useQuery({
    queryKey: ["equipment", "finder"],
    queryFn: () => api.entities.Equipment.list("asset_number", 5000),
  });

  const years = useMemo(() => [...new Set(equipment.map((item) => item.year_estimate).filter(Boolean))].sort((a, b) => b - a), [equipment]);

  const results = useMemo(() => equipment.filter((item) => {
    const status = String(item.status || "").toLowerCase();
    if (filters.status === "active" && status === "baja") return false;
    if (![ANY, "active"].includes(filters.status) && status !== filters.status) return false;
    if (filters.type !== ANY && item.type !== filters.type) return false;
    if (filters.ram !== ANY) {
      const gb = ramGb(item);
      if (gb === null || gb > Number(filters.ram)) return false;
    }
    if (filters.year !== ANY) {
      if (!item.year_estimate || item.year_estimate > Number(filters.year)) return false;
    }
    if (filters.disk !== ANY) {
      const used = diskUsed(item);
      if (used === null || used < Number(filters.disk)) return false;
    }
    if (filters.storageType !== ANY) {
      const kind = item.storage_type || "none";
      if (kind !== filters.storageType) return false;
    }
    return true;
  }), [equipment, filters]);

  const exportResults = async () => {
    const column = (header, value, width) => ({
      header: { value: header, fontWeight: "bold" },
      cell: (row) => ({ value: String(value(row) ?? ""), type: String }),
      width,
    });
    await writeXlsxFile(results, {
      columns: [
        column("Activo", (row) => row.asset_number, 16),
        column("Tipo", (row) => row.type, 10),
        column("Estado", (row) => row.status, 12),
        column("Asignado a", (row) => row.assigned_to, 24),
        column("Marca / Modelo", (row) => [row.brand, row.model].filter(Boolean).join(" "), 28),
        column("RAM", (row) => row.ram_amount, 8),
        column("Disco", (row) => [row.storage_capacity, row.storage_type].filter(Boolean).join(" "), 16),
        column("Disco ocupado %", (row) => diskUsed(row) ?? "", 14),
        column("Año aprox.", (row) => row.year_estimate, 10),
        column("Procesador", (row) => row.processor_model, 40),
        column("Sistema operativo", (row) => row.operating_system, 28),
        column("Último reporte OCS", (row) => row.ocs_lastdate, 20),
      ],
    }).toFile(`equipos_filtrados_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-3 p-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <FilterSelect label="RAM" value={filters.ram} onChange={set("ram")} options={[
              { value: ANY, label: "Cualquiera" },
              ...[4, 8, 12, 16, 32].map((gb) => ({ value: String(gb), label: `${gb} GB o menos` })),
            ]} />
            <FilterSelect label="Año aprox. del equipo" value={filters.year} onChange={set("year")} options={[
              { value: ANY, label: "Cualquiera" },
              ...years.map((year) => ({ value: String(year), label: `${year} o anterior` })),
            ]} />
            <FilterSelect label="Disco del sistema ocupado" value={filters.disk} onChange={set("disk")} options={[
              { value: ANY, label: "Cualquiera" },
              ...[70, 80, 90, 95].map((percent) => ({ value: String(percent), label: `${percent} % o más` })),
            ]} />
            <FilterSelect label="Tipo de disco" value={filters.storageType} onChange={set("storageType")} options={[
              { value: ANY, label: "Cualquiera" }, { value: "HDD", label: "HDD" }, { value: "SSD", label: "SSD" },
              { value: "NVMe", label: "NVMe" }, { value: "none", label: "Sin dato" },
            ]} />
            <FilterSelect label="Tipo de equipo" value={filters.type} onChange={set("type")} options={[
              { value: ANY, label: "Todos" }, { value: "notebook", label: "Notebooks" }, { value: "cpu", label: "PC de escritorio" },
            ]} />
            <FilterSelect label="Estado" value={filters.status} onChange={set("status")} options={[
              { value: "active", label: "Activos (sin bajas)" }, { value: ANY, label: "Todos" },
              { value: "disponible", label: "Disponibles" }, { value: "asignado", label: "Asignados" }, { value: "baja", label: "Bajas" },
            ]} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              {isLoading ? "Cargando equipos..." : `${results.length} equipo${results.length === 1 ? "" : "s"} con estos filtros.`}
              <span className="ml-1 text-xs">El año es aproximado (BIOS o alta en OCS).</span>
            </p>
            <div className="flex gap-2">
              <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => setFilters(DEFAULT_FILTERS)}>
                <RotateCcw className="h-3.5 w-3.5" /> Limpiar
              </Button>
              <Button variant="outline" size="sm" className="gap-1.5" onClick={exportResults} disabled={results.length === 0}>
                <Download className="h-3.5 w-3.5" /> Exportar
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50">
              <TableHead>Activo</TableHead>
              <TableHead className="hidden md:table-cell">Estado</TableHead>
              <TableHead className="hidden lg:table-cell">Asignado a</TableHead>
              <TableHead>RAM</TableHead>
              <TableHead>Disco</TableHead>
              <TableHead className="text-right">Ocupado</TableHead>
              <TableHead className="text-right">Año aprox.</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {results.slice(0, 500).map((item) => {
              const used = diskUsed(item);
              return (
                <TableRow key={item.id}>
                  <TableCell>
                    <Link to={`/equipo/${encodeURIComponent(item.id)}`} className="font-mono text-xs font-medium text-primary hover:underline">{item.asset_number}</Link>
                    <p className="text-xs text-muted-foreground">{[item.brand, item.model].filter(Boolean).join(" ")}</p>
                  </TableCell>
                  <TableCell className="hidden text-sm md:table-cell">{item.status}</TableCell>
                  <TableCell className="hidden text-sm lg:table-cell">{item.assigned_to || "—"}</TableCell>
                  <TableCell className="text-sm">{item.ram_amount || "—"}</TableCell>
                  <TableCell className="text-sm">{[item.storage_capacity, item.storage_type].filter(Boolean).join(" ") || "—"}</TableCell>
                  <TableCell className={`text-right text-sm tabular-nums ${used !== null && used >= 90 ? "font-semibold text-red-600" : ""}`}>
                    {used === null ? "—" : `${Math.round(used)} %`}
                  </TableCell>
                  <TableCell className="text-right text-sm tabular-nums">{item.year_estimate || "—"}</TableCell>
                </TableRow>
              );
            })}
            {!isLoading && results.length === 0 && (
              <TableRow><TableCell colSpan={7} className="py-10 text-center text-muted-foreground">Ningún equipo cumple estos filtros.</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
        {results.length > 500 && <p className="border-t px-4 py-2 text-xs text-muted-foreground">Se muestran los primeros 500; exportá para ver todos.</p>}
      </div>
    </div>
  );
}
