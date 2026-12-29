import { withAppBasePath } from "@/lib/app-path";

// Dirección que va en el QR pegado en el equipo (página pública con número e IP).
export function qrUrl(token) {
  return token ? `${window.location.origin}${withAppBasePath(`/qr/${token}`)}` : "";
}

// Página pública del QR: /qr/<código de 32 caracteres>, sin /gestion.
export function isPublicQrPath(path) {
  return /^\/qr\/[a-f0-9]{32}\/?$/.test(path);
}
