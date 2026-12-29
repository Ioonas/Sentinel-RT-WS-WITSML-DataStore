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

/** Tipos de objeto propios del panel; los de WITSML se muestran con su nombre técnico. */
export const AUDIT_OBJECT_LABELS: Record<string, string> = {
  service_account: "cuenta de servicio",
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

/* ---------- Filtro por operación ---------- */

const WMLS_FILTER_LABELS: Record<string, string> = {
  GetFromStore: "Consultas",
  AddToStore: "Altas",
  UpdateInStore: "Actualizaciones",
  DeleteFromStore: "Borrados",
  GetCap: "Capacidades (GetCap)",
  GetVersion: "Versión (GetVersion)",
  GetBaseMsg: "Mensajes (GetBaseMsg)",
};

const ADMIN_FILTER_LABELS: Record<string, string> = {
  "auth.login": "Inicio de sesión",
  "auth.logout": "Cierre de sesión",
  "auth.reauthentication": "Confirmación de contraseña",
  "auth.reauthentication.failed": "Confirmación de contraseña fallida",
  "auth.recovery.requested": "Recuperación de contraseña solicitada",
  "auth.password.reset": "Contraseña restablecida",
  "profile.password.changed": "Cambio de contraseña",
  "profile.session.revoked": "Sesión cerrada desde Mi cuenta",
  "profile.sessions.revoked_others": "Otras sesiones cerradas",
  "setup.session": "Configuración inicial: sesión",
  "setup.completed": "Configuración inicial completada",
  "invitation.created": "Invitación enviada",
  "invitation.resent": "Invitación reenviada",
  "invitation.revoked": "Invitación anulada",
  "invitation.accepted": "Invitación aceptada",
  "object.created": "Objeto creado desde el panel",
  "object.deleted": "Objeto borrado desde el panel",
  "object.owner_changed": "Cambio de cuenta dueña",
  "service-account.created": "Cuenta de servicio creada",
  "service-account.updated": "Cuenta de servicio actualizada",
  "audit.exported": "Auditoría exportada",
  "mail.retried": "Correo reintentado",
  "mail.delivery.failed": "Correo no entregado",
};

export type ActionOption = { value: string; label: string; events: number };

/**
 * Opciones del filtro "Operación" a partir de las acciones registradas.
 *
 * Las acciones WITSML se agrupan por operación ("wmls.GetFromStore" abarca todos
 * los tipos de objeto; el servidor filtra por prefijo). Las del panel se listan
 * una por una, con su nombre legible si se conoce.
 */
export function actionOptions(actions: { action: string; events: number }[]): {
  wmls: ActionOption[];
  admin: ActionOption[];
  objectTypes: string[];
} {
  const wmls = new Map<string, number>();
  const types = new Set<string>();
  const admin: ActionOption[] = [];
  for (const { action, events } of actions) {
    const parts = action.split(".");
    if (parts[0] === "wmls" && parts.length >= 2) {
      const key = `wmls.${parts[1]}`;
      wmls.set(key, (wmls.get(key) ?? 0) + events);
      if (parts[2]) types.add(parts[2]);
    } else {
      admin.push({ value: action, label: ADMIN_FILTER_LABELS[action] ?? action, events });
    }
  }
  const order = Object.keys(WMLS_FILTER_LABELS);
  return {
    wmls: [...wmls.entries()]
      .map(([value, events]) => {
        const operation = value.slice("wmls.".length);
        return { value, label: WMLS_FILTER_LABELS[operation] ?? operation, events };
      })
      .sort((a, b) => {
        const ia = order.indexOf(a.value.slice(5));
        const ib = order.indexOf(b.value.slice(5));
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      }),
    admin: admin.sort((a, b) => a.label.localeCompare(b.label, "es")),
    objectTypes: [...types].sort(),
  };
}

/** Nombre legible de la acción de un evento para la tabla; el nombre técnico va debajo. */
export function actionDisplay(action: string): string {
  const parts = action.split(".");
  if (parts[0] === "wmls" && parts.length >= 2) {
    return OPERATION_LABELS[parts[1]] ?? WMLS_FILTER_LABELS[parts[1]] ?? parts[1];
  }
  return ADMIN_FILTER_LABELS[action] ?? action;
}

/* ---------- Tipo de identidad ---------- */

export const IDENTITY_KINDS = [
  { value: "human", label: "Personas", text: "Quienes usan el panel." },
  { value: "service", label: "Cuentas de servicio", text: "Programas que usan la API WITSML." },
  { value: "system", label: "Sistema", text: "Procesos internos, como la retención o el correo." },
] as const;

/** Canales en los que actúa cada tipo de identidad; el servidor usa la misma regla. */
const KIND_CHANNELS: Record<string, string[]> = {
  human: ["admin"],
  service: ["wmls"],
  system: ["system", "mail"],
};

/** ¿El actor aparece en algún canal de ese tipo de identidad? Sin tipo, siempre. */
export function actorMatchesKind(channels: string[], kind: string): boolean {
  if (!kind) return true;
  const wanted = KIND_CHANNELS[kind] ?? [];
  return channels.some((channel) => wanted.includes(channel));
}
