import type { AuditEventView } from "@/lib/api";

export const RESULT_LABELS: Record<string, string> = {
  success: "Éxito",
  denied: "Denegado",
  error: "Error",
};

export const CHANNEL_LABELS: Record<string, string> = {
  wmls: "WITSML",
  admin: "Panel",
};

const OPERATION_VERBS: Record<string, string> = {
  GetFromStore: "consultó",
  AddToStore: "dio de alta",
  UpdateInStore: "actualizó",
  DeleteFromStore: "borró",
};

const OPERATION_ATTEMPTS: Record<string, string> = {
  GetFromStore: "consultar",
  AddToStore: "dar de alta",
  UpdateInStore: "actualizar",
  DeleteFromStore: "borrar",
};

export const OPERATION_LABELS: Record<string, string> = {
  GetFromStore: "Consulta",
  AddToStore: "Alta",
  UpdateInStore: "Actualización",
  DeleteFromStore: "Borrado",
};

export function resultTone(result: string): "ok" | "warn" | "danger" | "neutral" {
  if (result === "success") return "ok";
  if (result === "denied") return "warn";
  if (result === "error") return "danger";
  return "neutral";
}

export function detailString(event: AuditEventView, key: string): string | null {
  const value = event.details?.[key];
  if (value === undefined || value === null || value === "") return null;
  return String(value);
}

export function detailList(event: AuditEventView, key: string): string[] {
  const value = event.details?.[key];
  return Array.isArray(value) ? value.map(String) : [];
}

export function operationOf(event: AuditEventView): string | null {
  const fromDetails = detailString(event, "operation");
  if (fromDetails) return fromDetails;
  const parts = event.action.split(".");
  return event.channel === "wmls" && parts.length >= 2 ? parts[1] : null;
}

function objectPhrase(event: AuditEventView): string {
  const uids = detailList(event, "uids");
  const type = event.object_type ?? "objeto";
  if (uids.length > 1) return `${uids.length} objetos ${type} (${uids.slice(0, 3).join(", ")}${uids.length > 3 ? "…" : ""})`;
  const uid = uids[0] ?? event.object_uid;
  if (uid) return `${type} «${uid}»`;
  const well = detailString(event, "uid_well");
  if (well) return `objetos ${type} del pozo «${well}»`;
  return `objetos ${type}`;
}

/** Frase corta en lenguaje llano que resume el evento. */
export function describeEvent(event: AuditEventView): string {
  const operation = operationOf(event);
  if (event.channel !== "wmls" || !operation) {
    const outcome = RESULT_LABELS[event.result]?.toLowerCase() ?? event.result;
    return `${event.actor_name} ejecutó ${event.action} (${outcome}).`;
  }
  const code = detailString(event, "wmls_code");
  const target = objectPhrase(event);
  if (event.result === "success") {
    const returned = detailString(event, "objects_returned");
    const verb = OPERATION_VERBS[operation] ?? operation;
    const suffix = returned !== null ? `; el servidor devolvió ${returned} objeto(s)` : "";
    return `${event.actor_name} ${verb} ${target}${suffix}.`;
  }
  const attempt = OPERATION_ATTEMPTS[operation] ?? operation;
  const outcome = event.result === "denied" ? "el servidor lo denegó" : "el servidor respondió con error";
  return `${event.actor_name} intentó ${attempt} ${target} y ${outcome}${code ? ` (código ${code})` : ""}.`;
}
