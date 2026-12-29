import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Loader2, ShieldCheck } from "lucide-react";

import { withAppBasePath } from "@/lib/app-path";

// Lo que ve cualquiera que escanea el QR del equipo: número e IP bien grandes, sin login.
export default function QrPublic() {
  const { token } = useParams();
  const [state, setState] = useState({ loading: true });

  useEffect(() => {
    let cancelled = false;
    fetch(withAppBasePath(`/api/public/qr/${encodeURIComponent(token)}`), { credentials: "same-origin" })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!cancelled) setState(response.ok ? { item: data } : { error: data.message || "Equipo no encontrado" });
      })
      .catch(() => !cancelled && setState({ error: "No se pudo consultar el equipo" }));
    return () => { cancelled = true; };
  }, [token]);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-6 py-10 text-center">
      <p className="mb-8 text-sm font-semibold tracking-wide text-orange-600">ITAC · Equipo de IT</p>
      {state.loading && <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />}
      {state.error && <p className="text-lg text-muted-foreground">{state.error}</p>}
      {state.item && (
        <div className="w-full max-w-md space-y-8">
          <div>
            <p className="text-sm uppercase tracking-wide text-muted-foreground">Número de equipo</p>
            <p className="mt-1 break-all font-mono text-5xl font-bold text-slate-900">{state.item.asset_number}</p>
          </div>
          <div>
            <p className="text-sm uppercase tracking-wide text-muted-foreground">Dirección IP</p>
            <p className="mt-1 font-mono text-4xl font-semibold text-slate-900">{state.item.ip_address || "Sin dato"}</p>
          </div>
          {(state.item.brand || state.item.model) && (
            <p className="text-base text-muted-foreground">{[state.item.brand, state.item.model].filter(Boolean).join(" ")}</p>
          )}
          <p className="text-xs text-muted-foreground">
            Ante un problema con este equipo, comunicate con Mesa de Ayuda indicando el número de equipo.
          </p>
          <Link
            to={`/qr/${token}/gestion`}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-100"
          >
            <ShieldCheck className="h-4 w-4" /> Sistemas: cambiar estado
          </Link>
        </div>
      )}
    </div>
  );
}
