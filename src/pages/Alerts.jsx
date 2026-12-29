import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  BellRing,
  CheckCircle2,
  ChevronRight,
  Download,
  Info,
  Search,
  ShieldAlert,
} from "lucide-react";
import writeXlsxFile from "write-excel-file/browser";

import { api } from "@/api/client";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import EquipmentFinder from "@/components/alerts/EquipmentFinder";
import Reports from "@/pages/Reports";

const categoryLabels = {
  ocs: "OCS",
  hardware: "Hardware",
  data: "Calidad de datos",
  delivery: "Contratos",
};

const severityMeta = {
  critical: {
    label: "Críticas",
    helper: "Requieren atención prioritaria",
    icon: ShieldAlert,
    section: "border-red-200 bg-red-50/60",
    iconClass: "text-red-600",
    countClass: "bg-red-100 text-red-700",
    rowAccent: "border-l-red-500",
  },
  warning: {
    label: "A revisar",
    helper: "Conviene resolverlas próximamente",
    icon: AlertTriangle,
    section: "border-amber-200 bg-amber-50/50",
    iconClass: "text-amber-600",
    countClass: "bg-amber-100 text-amber-700",
    rowAccent: "border-l-amber-500",
  },
  info: {
    label: "Informativas",
    helper: "Datos para completar o controlar",
    icon: Info,
    section: "border-blue-200 bg-blue-50/40",
    iconClass: "text-blue-600",
    countClass: "bg-blue-100 text-blue-700",
    rowAccent: "border-l-blue-500",
  },
};

const severityOrder = ["critical", "warning", "info"];
// Orden de lectura dentro de cada prioridad: primero lo que afecta a personas y contratos.
const categoryOrder = ["delivery", "ocs", "hardware", "stock", "data"];
const GROUP_OPEN_LIMIT = 5;

function groupAlerts(items) {
  const groups = new Map();
  for (const alert of items) {
    const key = alert.group || alert.category;
    if (!groups.has(key)) {
      groups.set(key, { key, label: alert.groupLabel || alert.title, category: alert.category, items: [] });
    }
    groups.get(key).items.push(alert);
  }
  const rank = (category) => {
    const index = categoryOrder.indexOf(category);
    return index === -1 ? categoryOrder.length : index;
  };
  return [...groups.values()].sort((left, right) => rank(left.category) - rank(right.category)
    || right.items.length - left.items.length
    || left.label.localeCompare(right.label));
}

// Barra horizontal fina hecha de segmentos, con 2px de separación entre ellos.
function SegmentBar({ segments, total, label }) {
  const visible = segments.filter((segment) => segment.value > 0);
  return (
    <div className="flex h-2.5 w-full gap-[2px] overflow-hidden rounded-[4px] bg-muted" role="img" aria-label={label}>
      {visible.map((segment) => (
        <div
          key={segment.key}
          className={`h-full first:rounded-l-[4px] last:rounded-r-[4px] ${segment.className}`}
          style={{ width: `${(segment.value / Math.max(total, 1)) * 100}%` }}
          title={`${segment.label}: ${segment.value}`}
        />
      ))}
    </div>
  );
}

function Legend({ items }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((item) => (
        <span key={item.key} className="flex items-center gap-1.5">
          <span className={`h-2.5 w-2.5 rounded-sm ${item.className}`} aria-hidden="true" />
          {item.label}{item.value !== undefined && <span className="font-semibold text-foreground">{item.value}</span>}
        </span>
      ))}
    </div>
  );
}

const severityFill = { critical: "bg-red-500", warning: "bg-amber-500", info: "bg-blue-500" };

// Panel de resumen: alertas por categoría, estado de reporte a OCS y problemas más frecuentes.
function AlertsOverview({ data, onPickCategory, activeCategory }) {
  const items = data?.alerts?.items || [];
  const rows = Object.entries(categoryLabels).map(([key, label]) => {
    const ofCategory = items.filter((alert) => alert.category === key);
    const bySeverity = Object.fromEntries(severityOrder.map((severity) => [severity, ofCategory.filter((alert) => alert.severity === severity).length]));
    return { key, label, total: ofCategory.length, bySeverity };
  }).filter((row) => row.total > 0).sort((a, b) => b.total - a.total);
  const maxRow = Math.max(1, ...rows.map((row) => row.total));

  const ocs = data?.ocs || { current: 0, warning: 0, critical: 0, unlinked: 0 };
  const warningDays = Math.round((data?.thresholds?.warningHours || 24) / 24);
  const criticalDays = Math.round((data?.thresholds?.criticalHours || 168) / 24);
  const ocsSegments = [
    { key: "current", label: "Al día", value: ocs.current, className: "bg-green-600" },
    { key: "warning", label: `${warningDays}–${criticalDays} días`, value: ocs.warning, className: "bg-amber-500" },
    { key: "critical", label: `Más de ${criticalDays} días`, value: ocs.critical, className: "bg-red-500" },
    { key: "unlinked", label: "Sin vincular", value: ocs.unlinked, className: "bg-slate-400" },
  ];
  const ocsTotal = ocsSegments.reduce((sum, segment) => sum + segment.value, 0);

  const groups = new Map();
  for (const alert of items) {
    const key = alert.group || alert.category;
    if (!groups.has(key)) groups.set(key, { key, label: alert.groupLabel || alert.title, severity: alert.severity, count: 0 });
    groups.get(key).count += 1;
  }
  const topGroups = [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 5);
  const lastSync = data?.lastSync;

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold">Alertas por categoría</h2>
            <Legend items={severityOrder.map((severity) => ({ key: severity, label: severityMeta[severity].label, className: severityFill[severity] }))} />
          </div>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">Sin alertas.</p>
          ) : rows.map((row) => (
            <button
              key={row.key}
              type="button"
              onClick={() => onPickCategory(activeCategory === row.key ? "all" : row.key)}
              aria-pressed={activeCategory === row.key}
              className={`grid w-full grid-cols-[7.5rem_1fr_2.5rem] items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm transition hover:bg-muted/50 ${activeCategory === row.key ? "bg-muted" : ""}`}
            >
              <span className="truncate">{row.label}</span>
              <span style={{ width: `${(row.total / maxRow) * 100}%` }} className="min-w-[8px]">
                <SegmentBar
                  total={row.total}
                  label={`${row.label}: ${severityOrder.map((severity) => `${row.bySeverity[severity]} ${severityMeta[severity].label.toLowerCase()}`).join(", ")}`}
                  segments={severityOrder.map((severity) => ({ key: severity, label: severityMeta[severity].label, value: row.bySeverity[severity], className: severityFill[severity] }))}
                />
              </span>
              <span className="text-right font-semibold tabular-nums">{row.total}</span>
            </button>
          ))}
          <p className="text-xs text-muted-foreground">Tocá una categoría para filtrar la lista.</p>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-3 p-4">
          <h2 className="text-sm font-semibold">Reporte a OCS</h2>
          <p className="text-2xl font-bold tabular-nums">
            {ocsTotal > 0 ? Math.round((ocs.current / ocsTotal) * 100) : 0}%
            <span className="ml-1.5 text-xs font-normal text-muted-foreground">de {ocsTotal} equipos activos reportó en el último día</span>
          </p>
          <SegmentBar segments={ocsSegments} total={ocsTotal} label={ocsSegments.map((segment) => `${segment.label}: ${segment.value}`).join(", ")} />
          <Legend items={ocsSegments} />
          {lastSync && (
            <p className="text-xs text-muted-foreground">
              Última sincronización: {new Date(lastSync.created_date).toLocaleString("es-AR")}
              {lastSync.status === "failed" ? " (falló)" : ""}
            </p>
          )}
        </CardContent>
      </Card>

      {topGroups.length > 0 && (
        <Card className="lg:col-span-3">
          <CardContent className="p-4">
            <h2 className="mb-2 text-sm font-semibold">Problemas más frecuentes</h2>
            <ol className="grid gap-x-8 gap-y-1.5 text-sm sm:grid-cols-2">
              {topGroups.map((group) => (
                <li key={group.key} className="flex items-center gap-2">
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-sm ${severityFill[group.severity]}`} aria-hidden="true" />
                  <span className="truncate">{group.label}</span>
                  <span className="ml-auto font-semibold tabular-nums">{group.count}</span>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function AlertRow({ alert }) {
  const content = (
    <div className="group flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-muted/40">
      <span className="w-28 shrink-0 truncate font-mono text-xs font-medium text-foreground sm:w-36">
        {alert.assetNumber || "—"}
      </span>
      <div className="min-w-0 flex-1 text-sm">
        <span className="text-foreground">{alert.title}</span>
        {alert.description && (
          <span className="block truncate text-xs text-muted-foreground sm:ml-2 sm:inline">{alert.description}</span>
        )}
      </div>
      {alert.href && (
        <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-primary">
          <span className="hidden sm:inline">Ver equipo</span>
          <ChevronRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
        </span>
      )}
    </div>
  );

  return alert.href ? (
    <Link to={alert.href} className="block">{content}</Link>
  ) : content;
}

function AlertGroups({ items, rowAccent, expandAll }) {
  const groups = groupAlerts(items);
  const defaultOpen = expandAll
    ? groups.map((group) => group.key)
    : groups.filter((group) => groups.length === 1 || group.items.length <= GROUP_OPEN_LIMIT).map((group) => group.key);

  return (
    <Accordion type="multiple" defaultValue={defaultOpen} className="space-y-2">
      {groups.map((group) => (
        <AccordionItem
          key={group.key}
          value={group.key}
          className={`overflow-hidden rounded-lg border border-border border-l-4 bg-background ${rowAccent}`}
        >
          <AccordionTrigger className="px-4 py-2.5 hover:no-underline">
            <div className="flex min-w-0 flex-1 items-center gap-2 text-left">
              <span className="font-medium text-foreground">{group.label}</span>
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-foreground">{group.items.length}</span>
              <Badge variant="outline" className="hidden h-5 px-1.5 text-[10px] font-normal sm:inline-flex">
                {categoryLabels[group.category] || group.category}
              </Badge>
            </div>
          </AccordionTrigger>
          <AccordionContent className="pb-0">
            <div className="divide-y border-t">
              {group.items.map((alert) => <AlertRow key={alert.id} alert={alert} />)}
            </div>
          </AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  );
}

export default function Alerts() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = ["finder", "reportes"].includes(searchParams.get("tab")) ? searchParams.get("tab") : "alerts";
  const [category, setCategory] = useState("all");
  const [search, setSearch] = useState("");
  const alertsQuery = useQuery({
    queryKey: ["inventory-alerts"],
    queryFn: async () => (await api.functions.invoke("inventoryAlerts")).data,
  });

  const alerts = alertsQuery.data?.alerts?.items || [];
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return alerts.filter((alert) => {
      if (category !== "all" && alert.category !== category) return false;
      if (!term) return true;
      return [alert.title, alert.description, alert.assetNumber]
        .some((value) => String(value || "").toLowerCase().includes(term));
    });
  }, [alerts, category, search]);

  const groupedAlerts = useMemo(() => Object.fromEntries(
    severityOrder.map((severity) => [severity, filtered.filter((alert) => alert.severity === severity)]),
  ), [filtered]);

  const exportAlerts = async () => {
    const textColumn = (header, value, width) => ({
      header: { value: header, fontWeight: "bold" },
      cell: (row) => ({ value: String(value(row) ?? ""), type: String }),
      width,
    });
    const columns = [
      textColumn("Severidad", (row) => severityMeta[row.severity]?.label || row.severity, 14),
      textColumn("Categoría", (row) => categoryLabels[row.category] || row.category, 20),
      textColumn("Grupo", (row) => row.groupLabel, 40),
      textColumn("Alerta", (row) => row.title, 42),
      textColumn("Activo", (row) => row.assetNumber, 18),
      textColumn("Detalle", (row) => row.description, 60),
    ];
    await writeXlsxFile(filtered, { columns })
      .toFile(`alertas_inventario_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  if (alertsQuery.isLoading) {
    return (
      <div className="mx-auto max-w-7xl space-y-5 p-6 md:p-8">
        <Skeleton className="h-16 w-64" />
        <Skeleton className="h-20" />
        <Skeleton className="h-96" />
      </div>
    );
  }

  const counts = alertsQuery.data?.alerts?.counts || { total: 0, critical: 0, warning: 0, info: 0 };
  const filteredCounts = Object.fromEntries(
    severityOrder.map((severity) => [severity, groupedAlerts[severity].length]),
  );

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-5 md:p-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <BellRing className="h-6 w-6 text-amber-500" /> Alertas y reportes
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {filtered.length === counts.total
              ? `${counts.total} observaciones ordenadas por prioridad.`
              : `${filtered.length} de ${counts.total} observaciones coinciden con la vista.`}
          </p>
        </div>
        <Button variant="outline" className="self-start gap-2" onClick={exportAlerts} disabled={filtered.length === 0}>
          <Download className="h-4 w-4" /> Exportar vista
        </Button>
      </div>

      <Tabs value={tab} onValueChange={(value) => setSearchParams(value === "alerts" ? {} : { tab: value }, { replace: true })} className="space-y-5">
        <TabsList>
          <TabsTrigger value="alerts">Alertas</TabsTrigger>
          <TabsTrigger value="finder">Buscar equipos</TabsTrigger>
          <TabsTrigger value="reportes">Reportes</TabsTrigger>
        </TabsList>
        <TabsContent value="alerts" className="space-y-5">
          <Card>
            <CardContent className="p-0">
              <div className="grid grid-cols-3 divide-x">
                {severityOrder.map((severity) => {
                  const meta = severityMeta[severity];
                  const Icon = meta.icon;
                  return (
                    <div key={severity} className="flex items-center gap-2 px-3 py-3 sm:px-5">
                      <Icon className={`hidden h-5 w-5 sm:block ${meta.iconClass}`} />
                      <div>
                        <p className="text-xl font-bold leading-none">{filteredCounts[severity] || 0}</p>
                        <p className="mt-1 text-[11px] text-muted-foreground sm:text-xs">{meta.label}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          <AlertsOverview data={alertsQuery.data} onPickCategory={setCategory} activeCategory={category} />

          <Card>
            <CardContent className="p-4">
              <div className="flex flex-col gap-3 md:flex-row">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    className="pl-9"
                    placeholder="Buscar activo, alerta o detalle..."
                    aria-label="Buscar alertas"
                  />
                </div>
                <Select value={category} onValueChange={setCategory}>
                  <SelectTrigger className="w-full md:w-52" aria-label="Filtrar alertas por categoría">
                    <SelectValue placeholder="Categoría" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todas las categorías</SelectItem>
                    {Object.entries(categoryLabels).map(([value, label]) => (
                      <SelectItem key={value} value={value}>{label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </CardContent>
          </Card>

          {alertsQuery.isError ? (
            <Card className="border-red-200">
              <CardContent className="py-10 text-center text-red-700">
                {alertsQuery.error?.message || "No se pudieron cargar las alertas."}
              </CardContent>
            </Card>
          ) : filtered.length === 0 ? (
            <Card>
              <CardContent className="py-14 text-center text-muted-foreground">
                <CheckCircle2 className="mx-auto mb-3 h-11 w-11 text-green-500" />
                No hay alertas que coincidan con los filtros.
              </CardContent>
            </Card>
          ) : (
            <Accordion type="multiple" defaultValue={["critical", "warning"]} className="space-y-3">
              {severityOrder.map((severity) => {
                const items = groupedAlerts[severity];
                if (items.length === 0) return null;
                const meta = severityMeta[severity];
                const Icon = meta.icon;
                return (
                  <AccordionItem key={severity} value={severity} className={`rounded-xl border px-0 ${meta.section}`}>
                    <AccordionTrigger className="px-4 py-3 hover:no-underline">
                      <div className="flex items-center gap-3 text-left">
                        <Icon className={`h-5 w-5 shrink-0 ${meta.iconClass}`} />
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-foreground">{meta.label}</span>
                            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${meta.countClass}`}>{items.length}</span>
                          </div>
                          <p className="mt-0.5 text-xs font-normal text-muted-foreground">{meta.helper}</p>
                        </div>
                      </div>
                    </AccordionTrigger>
                    <AccordionContent className="px-2 pb-2">
                      <AlertGroups
                        key={search.trim() ? "search" : "browse"}
                        items={items}
                        rowAccent={meta.rowAccent}
                        expandAll={Boolean(search.trim())}
                      />
                    </AccordionContent>
                  </AccordionItem>
                );
              })}
            </Accordion>
          )}
        </TabsContent>
        <TabsContent value="finder">
          <EquipmentFinder />
        </TabsContent>
        <TabsContent value="reportes">
          <Reports embedded />
        </TabsContent>
      </Tabs>
    </div>
  );
}
