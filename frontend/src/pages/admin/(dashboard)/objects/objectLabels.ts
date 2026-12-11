import type { ObjectView } from "@/lib/api";

export const OBJECT_TYPES = ["well", "wellbore", "log", "mudLog", "trajectory"] as const;
export type ObjectType = (typeof OBJECT_TYPES)[number];

/** Nombres en español para los tipos WITSML; el valor técnico sigue siendo el de la API. */
export const TYPE_LABELS: Record<string, { one: string; many: string }> = {
  well: { one: "Pozo", many: "Pozos" },
  wellbore: { one: "Pozo lateral", many: "Pozos laterales" },
  log: { one: "Registro", many: "Registros" },
  mudLog: { one: "Registro de lodo", many: "Registros de lodo" },
  trajectory: { one: "Trayectoria", many: "Trayectorias" },
};

export function typeLabel(type: string, plural = false): string {
  const label = TYPE_LABELS[type];
  if (!label) return type;
  return plural ? label.many : label.one;
}

/** Etiquetas de los datos que devuelve el resumen de un objeto, en orden de lectura. */
export const FACT_LABELS: Record<string, string> = {
  field: "Campo",
  country: "País",
  state: "Estado o provincia",
  timeZone: "Zona horaria",
  operator: "Operadora",
  operatorDiv: "División operadora",
  statusWell: "Estado del pozo",
  purposeWell: "Propósito",
  numGovt: "Número gubernamental",
  numAPI: "Número API",
  dTimSpud: "Inicio de perforación",
  number: "Número del operador",
  statusWellbore: "Estado del pozo lateral",
  purposeWellbore: "Propósito",
  typeWellbore: "Tipo",
  shape: "Forma",
  isActive: "Activo",
  dTimKickoff: "Inicio de desviación",
  nameWell: "Nombre del pozo",
  nameWellbore: "Nombre del pozo lateral",
  indexType: "Tipo de índice",
  indexCurve: "Curva índice",
  direction: "Dirección",
  startIndex: "Índice inicial",
  endIndex: "Índice final",
  curveCount: "Curvas",
  mdMin: "MD mínima",
  mdMax: "MD máxima",
};

export function factLabel(key: string): string {
  return FACT_LABELS[key] ?? key;
}

/** Orden de los datos: los conocidos primero, en el orden de FACT_LABELS; luego el resto. */
export function sortFacts(facts: Record<string, string>): [string, string][] {
  const order = Object.keys(FACT_LABELS);
  return Object.entries(facts).sort(([a], [b]) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib) || a.localeCompare(b);
  });
}

export type Choice = { value: string; label: string };

/** Valores admitidos por el XSD 1.4.1.1. La etiqueta se traduce; el valor viaja tal cual. */
export const WELL_STATUS: Choice[] = [
  { value: "proposed", label: "Propuesto" },
  { value: "permitted", label: "Con permiso" },
  { value: "drilling", label: "En perforación" },
  { value: "completed", label: "Terminado" },
  { value: "active", label: "Activo" },
  { value: "active -- producing", label: "Activo, en producción" },
  { value: "active -- injecting", label: "Activo, inyector" },
  { value: "testing", label: "En pruebas" },
  { value: "working over", label: "En reparación" },
  { value: "suspended", label: "Suspendido" },
  { value: "temporarily abandoned", label: "Abandonado temporalmente" },
  { value: "partially plugged", label: "Parcialmente taponado" },
  { value: "plugged and abandoned", label: "Taponado y abandonado" },
  { value: "abandoned", label: "Abandonado" },
  { value: "sold", label: "Vendido" },
  { value: "tight", label: "Confidencial (tight)" },
  { value: "unknown", label: "Desconocido" },
];

export const WELL_PURPOSE: Choice[] = [
  { value: "exploration", label: "Exploración" },
  { value: "appraisal", label: "Delimitación" },
  { value: "development", label: "Desarrollo" },
  { value: "development -- producer", label: "Desarrollo, productor" },
  { value: "development -- injector", label: "Desarrollo, inyector" },
  { value: "development -- infill development", label: "Desarrollo de relleno" },
  { value: "fluid storage", label: "Almacenamiento de fluidos" },
  { value: "general srvc", label: "Servicio general" },
  { value: "general srvc -- observation", label: "Servicio, observación" },
  { value: "general srvc -- relief", label: "Servicio, alivio" },
  { value: "general srvc -- waste disposal", label: "Servicio, disposición de residuos" },
  { value: "mineral", label: "Mineral" },
  { value: "unknown", label: "Desconocido" },
];

export const WELLBORE_TYPE: Choice[] = [
  { value: "initial", label: "Inicial" },
  { value: "sidetrack", label: "Desviación (sidetrack)" },
  { value: "redrill", label: "Reperforación" },
  { value: "reentry", label: "Reentrada" },
  { value: "respud", label: "Reinicio de perforación" },
  { value: "bypass", label: "Bypass" },
  { value: "unknown", label: "Desconocido" },
];

export const WELLBORE_SHAPE: Choice[] = [
  { value: "vertical", label: "Vertical" },
  { value: "deviated", label: "Desviado" },
  { value: "horizontal", label: "Horizontal" },
  { value: "build and hold", label: "Construir y mantener" },
  { value: "S-shaped", label: "En S" },
  { value: "double kickoff", label: "Doble desviación" },
  { value: "unknown", label: "Desconocido" },
];

const CHOICES_BY_FACT: Record<string, Choice[]> = {
  statusWell: WELL_STATUS,
  statusWellbore: WELL_STATUS,
  purposeWell: WELL_PURPOSE,
  purposeWellbore: WELL_PURPOSE,
  typeWellbore: WELLBORE_TYPE,
  shape: WELLBORE_SHAPE,
};

/** Muestra un valor de catálogo en español, conservando el original si no está en la lista. */
export function factValue(key: string, value: string): string {
  const found = CHOICES_BY_FACT[key]?.find((choice) => choice.value === value);
  if (found) return found.label;
  if (key === "isActive") return value === "true" ? "Sí" : value === "false" ? "No" : value;
  if (key === "indexType") return value === "time" ? "Tiempo" : value === "measured depth" ? "Profundidad medida" : value;
  if (key === "direction") return value === "increasing" ? "Creciente" : value === "decreasing" ? "Decreciente" : value;
  return value;
}

/** Clave estable de un objeto: el uid solo es único dentro de su pozo y pozo lateral. */
/**
 * Objeto concreto del inventario. Cada cuenta de servicio tiene su propio espacio de uids,
 * así que el mismo uid puede existir en varias cuentas: `owner_id` dice cuál es
 * (`null` = sin asignar, `undefined` = desconocido, p. ej. un enlace antiguo).
 */
export type ObjectTarget = Pick<ObjectView, "object_type" | "uid" | "uid_well" | "uid_wellbore"> & {
  owner_id?: string | null;
};

/** Valor que la API usa para "sin cuenta dueña". */
const UNASSIGNED = "none";

function ownerToken(owner: string | null | undefined): string {
  if (owner === undefined) return "";
  return owner ?? UNASSIGNED;
}

export function objectKey(item: ObjectTarget): string {
  return [item.object_type, item.uid, item.uid_well ?? "", item.uid_wellbore ?? "", ownerToken(item.owner_id)].join("|");
}

export function parseObjectKey(key: string | null): ObjectTarget | null {
  if (!key) return null;
  const [object_type, uid, uid_well, uid_wellbore, owner] = key.split("|");
  if (!object_type || !uid) return null;
  return {
    object_type,
    uid,
    uid_well: uid_well || null,
    uid_wellbore: uid_wellbore || null,
    owner_id: !owner ? undefined : owner === UNASSIGNED ? null : owner,
  };
}

function sameUid(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
}

/**
 * ¿`item` es el objeto que indica `target`? Los uid se comparan sin distinguir
 * mayúsculas, como en el servidor. Si `target` no dice la cuenta dueña, no se compara.
 */
export function sameObject(item: ObjectTarget, target: ObjectTarget): boolean {
  return (
    item.object_type === target.object_type &&
    sameUid(item.uid, target.uid) &&
    sameUid(item.uid_well, target.uid_well) &&
    sameUid(item.uid_wellbore, target.uid_wellbore) &&
    (target.owner_id === undefined || (item.owner_id ?? null) === target.owner_id)
  );
}

export function objectApiPath(item: ObjectTarget, suffix = ""): string {
  const params = new URLSearchParams();
  if (item.uid_well) params.set("uid_well", item.uid_well);
  if (item.uid_wellbore) params.set("uid_wellbore", item.uid_wellbore);
  const owner = ownerToken(item.owner_id);
  if (owner) params.set("owner", owner);
  const query = params.toString();
  return `/objects/${encodeURIComponent(item.object_type)}/${encodeURIComponent(item.uid)}${suffix}${query ? `?${query}` : ""}`;
}

const relative = new Intl.RelativeTimeFormat("es", { numeric: "auto" });

/** "hace 5 min", "ayer"… para leer de un vistazo; la fecha exacta va en el title. */
export function relativeTime(value: string): string {
  const date = new Date(value);
  const seconds = Math.round((date.getTime() - Date.now()) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 45) return "hace un momento";
  if (abs < 3600) return relative.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return relative.format(Math.round(seconds / 3600), "hour");
  if (abs < 86400 * 30) return relative.format(Math.round(seconds / 86400), "day");
  if (abs < 86400 * 365) return relative.format(Math.round(seconds / (86400 * 30)), "month");
  return relative.format(Math.round(seconds / (86400 * 365)), "year");
}

/** Zona horaria del navegador en el formato que exige WITSML (Z o ±hh:mm). */
export function browserTimeZone(): string {
  const minutes = -new Date().getTimezoneOffset();
  if (minutes === 0) return "Z";
  const sign = minutes > 0 ? "+" : "-";
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}
