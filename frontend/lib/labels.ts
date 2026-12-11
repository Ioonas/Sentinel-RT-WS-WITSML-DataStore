import type { Grant } from "./api";

/** Roles de personas. El valor técnico viaja a la API; la etiqueta es lo que se muestra. */
export const HUMAN_ROLES = [
  {
    value: "superadministrador",
    label: "Superadministrador",
    description: "Todo, incluidos reinicios, identidad del servicio y usuarios.",
  },
  {
    value: "administrador",
    label: "Administrador",
    description: "Solo los permisos que se le deleguen uno por uno.",
  },
  {
    value: "auditor",
    label: "Auditor",
    description: "Consulta la auditoría, el inventario y los roles. No cambia nada.",
  },
  {
    value: "operador",
    label: "Operador",
    description: "Vigila el estado del servicio y consulta el inventario.",
  },
  {
    value: "administrador_seguridad",
    label: "Administrador de seguridad",
    description: "Gestiona usuarios y cuentas de servicio y revisa la auditoría.",
  },
] as const;

/** Rol que solo se asigna al dar acceso web vinculado a una cuenta de servicio. */
export const LINKED_ROLE = {
  value: "lector_vinculado",
  label: "Lector vinculado",
  description: "Ve en el panel los objetos de una sola cuenta de servicio, sin cambiar nada.",
} as const;

export const SERVICE_ROLES = [
  { value: "reader", label: "Solo lectura", description: "Consulta el Store." },
  { value: "writer", label: "Lectura y escritura", description: "Consulta y también agrega, cambia o borra." },
] as const;

const ALL_ROLES: { value: string; label: string; description: string }[] = [
  ...HUMAN_ROLES,
  LINKED_ROLE,
  ...SERVICE_ROLES,
];

export function roleLabel(value: string): string {
  return ALL_ROLES.find((item) => item.value === value)?.label ?? value;
}

export function roleDescription(value: string): string | null {
  return ALL_ROLES.find((item) => item.value === value)?.description ?? null;
}

export function identityKindLabel(kind: string): string {
  if (kind === "human") return "Persona";
  if (kind === "service") return "Cuenta de servicio";
  if (kind === "system") return "Sistema";
  return kind;
}

const ACTION_LABELS: Record<string, string> = { read: "leer", write: "escribir", delete: "borrar" };
const ACTION_ORDER = ["read", "write", "delete"];

const OBJECT_LABELS: Record<string, string> = {
  "*": "todos los objetos",
  well: "pozos",
  wellbore: "pozos laterales",
  log: "registros",
  mudLog: "registros de lodo",
  trajectory: "trayectorias",
};

export function objectTypeLabel(type: string): string {
  return OBJECT_LABELS[type] ?? type;
}

export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

function joinSpanish(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} y ${items[items.length - 1]}`;
}

/**
 * Permisos WITSML agrupados en frases: "Leer, escribir y borrar todos los objetos".
 * Junta las acciones que comparten tipo de objeto y pozo.
 */
export function grantSummary(grants: Grant[]): string[] {
  const groups = new Map<string, { type: string; well: string | null; actions: Set<string> }>();
  for (const grant of grants) {
    const key = `${grant.object_type}|${grant.uid_well ?? ""}`;
    const group = groups.get(key) ?? { type: grant.object_type, well: grant.uid_well ?? null, actions: new Set() };
    group.actions.add(grant.action);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => {
    const actions = ACTION_ORDER.filter((action) => group.actions.has(action)).map(actionLabel);
    const text = `${joinSpanish(actions)} ${objectTypeLabel(group.type)}`;
    const sentence = text.charAt(0).toUpperCase() + text.slice(1);
    return group.well ? `${sentence} del pozo ${group.well}` : sentence;
  });
}

/** Estado de una dependencia en /health. */
export function healthLabel(status: string): { label: string; tone: "ok" | "warn" | "danger" | "neutral" } {
  switch (status) {
    case "ok":
    case "available":
      return { label: "Funciona", tone: "ok" };
    case "degraded":
      return { label: "Con fallas", tone: "warn" };
    case "unavailable":
    case "error":
    case "down":
      return { label: "Sin servicio", tone: "danger" };
    case "disabled":
      return { label: "Desactivado", tone: "neutral" };
    default:
      return { label: status, tone: "neutral" };
  }
}
