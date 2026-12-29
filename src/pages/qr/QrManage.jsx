import { useParams, Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, Loader2 } from "lucide-react";

import { api } from "@/api/client";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/use-toast";
import { useCurrentUser } from "@/hooks/useCurrentUser";

const STATUSES = [
  { value: "disponible", label: "Disponible", className: "border-green-300 bg-green-50 text-green-800" },
  { value: "asignado", label: "Asignado", className: "border-sky-300 bg-sky-50 text-sky-800" },
  { value: "en_reparacion", label: "En reparación", className: "border-yellow-300 bg-yellow-50 text-yellow-800" },
  { value: "baja", label: "Baja", className: "border-red-300 bg-red-50 text-red-800" },
];

// Pantalla de Sistemas al escanear el QR (pide login de AD): cambiar el estado con un toque.
export default function QrManage() {
  const { token } = useParams();
  const queryClient = useQueryClient();
  const { isAdmin } = useCurrentUser();

  const query = useQuery({
    queryKey: ["qr-equipment", token],
    queryFn: async () => (await api.functions.invoke("qrEquipment", { token })).data,
  });
  const item = query.data;

  const mutation = useMutation({
    mutationFn: async (status) => (await api.functions.invoke("qrSetStatus", { token, status })).data,
    onSuccess: (updated) => {
      queryClient.setQueryData(["qr-equipment", token], updated);
      queryClient.invalidateQueries({ queryKey: ["equipment"] });
      toast({ title: "Estado actualizado", description: `${updated.asset_number}: ${STATUSES.find((s) => s.value === updated.status)?.label}` });
    },
    onError: (error) => toast({ title: "No se pudo cambiar el estado", description: error.message, variant: "destructive" }),
  });

  if (query.isLoading) return <div className="flex min-h-screen items-center justify-center"><Loader2 className="h-8 w-8 animate-spin" /></div>;
  if (query.isError || !item) return <div className="flex min-h-screen items-center justify-center p-6 text-muted-foreground">{query.error?.message || "Equipo no encontrado"}</div>;

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-6 py-10">
      <div className="text-center">
        <p className="text-sm uppercase tracking-wide text-muted-foreground">Equipo</p>
        <p className="font-mono text-4xl font-bold">{item.asset_number}</p>
        <p className="mt-1 font-mono text-xl">{item.ip_address || "IP sin dato"}</p>
        <p className="mt-2 text-sm text-muted-foreground">
          {[item.brand, item.model].filter(Boolean).join(" ")}
          {item.assigned_to || item.username ? ` · ${item.assigned_to || item.username}` : ""}
        </p>
      </div>

      {isAdmin ? (
        <div className="space-y-2">
          <p className="text-center text-sm font-medium">Estado del equipo</p>
          <div className="grid grid-cols-2 gap-2">
            {STATUSES.map((status) => {
              const current = item.status === status.value;
              return (
                <button
                  key={status.value}
                  type="button"
                  disabled={mutation.isPending || current}
                  onClick={() => mutation.mutate(status.value)}
                  className={`flex items-center justify-center gap-1.5 rounded-lg border-2 px-3 py-4 text-base font-semibold transition disabled:cursor-default ${current ? `${status.className} ring-2 ring-offset-1 ring-slate-400` : "border-slate-200 bg-white hover:bg-slate-50"}`}
                >
                  {current && <CheckCircle2 className="h-4 w-4" />}
                  {status.label}
                </button>
              );
            })}
          </div>
          {mutation.isPending && <p className="text-center text-xs text-muted-foreground">Guardando...</p>}
        </div>
      ) : (
        <p className="text-center text-sm text-muted-foreground">Tu cuenta no tiene permisos para cambiar el estado.</p>
      )}

      <Button asChild variant="outline" className="gap-2">
        <Link to={`/equipo/${encodeURIComponent(item.id)}`}><ExternalLink className="h-4 w-4" /> Ver ficha completa</Link>
      </Button>
    </div>
  );
}
