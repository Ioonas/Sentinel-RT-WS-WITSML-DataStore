/**
 * Máscaras de entrada para fechas y horas en formato mexicano (dd/mm/aaaa hh:mm).
 *
 * El valor que recibe y entrega el componente es el de un datetime-local
 * ("aaaa-mm-ddThh:mm"), para que el resto de la app no cambie. La máscara solo
 * cambia cómo se escribe y se muestra.
 */

export type MaskKind = "date" | "datetime";

const PATTERNS: Record<MaskKind, { template: string; slots: number }> = {
  date: { template: "dd/mm/aaaa", slots: 8 },
  datetime: { template: "dd/mm/aaaa hh:mm", slots: 12 },
};

export function maskPlaceholder(kind: MaskKind): string {
  return PATTERNS[kind].template;
}

/** Deja solo dígitos, hasta el máximo de la máscara, y los separa en su forma visible. */
export function formatMasked(kind: MaskKind, raw: string): string {
  const digits = raw.replace(/\D/g, "").slice(0, PATTERNS[kind].slots);
  const d = digits;
  if (kind === "date") {
    if (d.length <= 2) return d;
    if (d.length <= 4) return `${d.slice(0, 2)}/${d.slice(2)}`;
    return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
  }
  // datetime
  const date = formatMasked("date", d.slice(0, 8));
  if (d.length <= 8) return date;
  const time = d.slice(8);
  return time.length <= 2 ? `${date} ${time}` : `${date} ${time.slice(0, 2)}:${time.slice(2)}`;
}

export type ParsedMask =
  | { status: "empty" }
  | { status: "partial" }
  | { status: "invalid"; reason: string }
  | { status: "ok"; value: string };

/** Valida el texto visible y lo convierte a datetime-local ("aaaa-mm-ddThh:mm"). */
export function parseMasked(kind: MaskKind, display: string): ParsedMask {
  const digits = display.replace(/\D/g, "");
  if (digits.length === 0) return { status: "empty" };
  const required = PATTERNS[kind].slots;
  if (digits.length < required) return { status: "partial" };

  const day = Number(digits.slice(0, 2));
  const month = Number(digits.slice(2, 4));
  const year = Number(digits.slice(4, 8));
  const hour = kind === "datetime" ? Number(digits.slice(8, 10)) : 0;
  const minute = kind === "datetime" ? Number(digits.slice(10, 12)) : 0;

  if (year < 2000) return { status: "invalid", reason: "El año debe ser 2000 o posterior." };
  if (month < 1 || month > 12) return { status: "invalid", reason: "El mes va de 01 a 12." };
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > lastDay) return { status: "invalid", reason: `Ese mes tiene hasta ${lastDay} días.` };
  if (hour > 23) return { status: "invalid", reason: "La hora va de 00 a 23." };
  if (minute > 59) return { status: "invalid", reason: "Los minutos van de 00 a 59." };

  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${year}-${pad(month)}-${pad(day)}`;
  return { status: "ok", value: kind === "datetime" ? `${date}T${pad(hour)}:${pad(minute)}` : date };
}

/** datetime-local ("aaaa-mm-ddThh:mm") -> texto visible con la máscara. */
export function fromIsoLocal(kind: MaskKind, value: string): string {
  if (!value) return "";
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
  if (!match) return "";
  const [, y, mo, d, h, mi] = match;
  const date = `${d}${mo}${y}`;
  return kind === "datetime" && h ? formatMasked("datetime", `${date}${h}${mi}`) : formatMasked("date", date);
}

/**
 * Teléfono: el servidor acepta dígitos, "+", paréntesis, puntos, guiones y espacios
 * (de 6 a 32 caracteres). Esta máscara solo deja pasar esos caracteres, sin forzar un
 * formato, para no rechazar números de otros países.
 */
export function sanitizePhone(raw: string): string {
  return raw.replace(/[^+()0-9.\-\s]/g, "").slice(0, 32);
}
