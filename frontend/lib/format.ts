const dateTime = new Intl.DateTimeFormat("es", {
  dateStyle: "medium",
  timeStyle: "short",
});

const precise = new Intl.DateTimeFormat("es", {
  dateStyle: "long",
  timeStyle: "medium",
});

const dateOnly = new Intl.DateTimeFormat("es", { dateStyle: "medium" });

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return dateTime.format(date);
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return dateOnly.format(date);
}

export function truncate(value: string, length = 28): string {
  return value.length > length ? `${value.slice(0, length)}…` : value;
}

/** Fecha con segundos y el desfase horario del navegador, para auditoría. */
export function formatDateTimePrecise(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const minutes = -date.getTimezoneOffset();
  const sign = minutes >= 0 ? "+" : "−";
  const abs = Math.abs(minutes);
  const offset = `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
  return `${precise.format(date)} (${offset})`;
}
