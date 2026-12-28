import { Field } from "@/components/ui";
import { MaskedInput } from "@/components/MaskedInput";
import styles from "./audit.module.css";

/** Valores en formato datetime-local ("aaaa-mm-ddThh:mm") en la hora del navegador. */
export type DateRangeValue = { start: string; end: string };

export type PresetKey = "hour" | "today" | "day" | "week" | "month" | "all";

const PRESETS: { key: PresetKey; label: string }[] = [
  { key: "hour", label: "Última hora" },
  { key: "today", label: "Hoy" },
  { key: "day", label: "Últimas 24 h" },
  { key: "week", label: "7 días" },
  { key: "month", label: "30 días" },
  { key: "all", label: "Todo" },
];

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** Fecha local a datetime-local ("aaaa-mm-ddThh:mm"). */
export function toLocalInput(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Calcula el rango de un atajo a partir de "ahora". */
export function presetRange(key: PresetKey, now: Date = new Date()): DateRangeValue {
  const end = toLocalInput(now);
  const back = (ms: number) => toLocalInput(new Date(now.getTime() - ms));
  const HOUR = 60 * 60 * 1000;
  switch (key) {
    case "hour":
      return { start: back(HOUR), end };
    case "today": {
      const midnight = new Date(now);
      midnight.setHours(0, 0, 0, 0);
      return { start: toLocalInput(midnight), end };
    }
    case "day":
      return { start: back(24 * HOUR), end };
    case "week":
      return { start: back(7 * 24 * HOUR), end };
    case "month":
      return { start: back(30 * 24 * HOUR), end };
    case "all":
      return { start: "", end: "" };
  }
}

/** Mensaje si el rango no tiene sentido; vacío si está bien o incompleto. */
export function rangeProblem(range: DateRangeValue): string | null {
  // Ambos valores van en el mismo formato, así que la comparación de texto es cronológica.
  if (range.start && range.end && range.start > range.end) {
    return "La fecha inicial es posterior a la final. Cámbielas para ver resultados.";
  }
  return null;
}

export function AuditDateRange({
  value,
  onChange,
  idPrefix,
  onPreset,
}: {
  value: DateRangeValue;
  onChange: (next: DateRangeValue) => void;
  idPrefix: string;
  /** Si se indica, el atajo se aplica y además se busca (en la vista de auditoría). */
  onPreset?: (next: DateRangeValue) => void;
}) {
  const problem = rangeProblem(value);

  return (
    <div className={styles.dateRange}>
      <div className={styles.presets} role="group" aria-label="Atajos de periodo">
        {PRESETS.map((preset) => (
          <button
            key={preset.key}
            type="button"
            className={styles.preset}
            onClick={() => {
              const next = presetRange(preset.key);
              if (onPreset) onPreset(next);
              else onChange(next);
            }}
          >
            {preset.label}
          </button>
        ))}
      </div>
      <div className={styles.rangeFields}>
        <Field label="Desde (dd/mm/aaaa hh:mm)" htmlFor={`${idPrefix}-start`}>
          <MaskedInput
            id={`${idPrefix}-start`}
            mask="datetime"
            value={value.start}
            onValueChange={(start) => onChange({ ...value, start })}
            aria-invalid={problem ? true : undefined}
          />
        </Field>
        <Field label="Hasta (dd/mm/aaaa hh:mm)" htmlFor={`${idPrefix}-end`}>
          <MaskedInput
            id={`${idPrefix}-end`}
            mask="datetime"
            value={value.end}
            onValueChange={(end) => onChange({ ...value, end })}
            aria-invalid={problem ? true : undefined}
          />
        </Field>
      </div>
      {problem ? <p className={styles.rangeProblem} role="alert">{problem}</p> : null}
    </div>
  );
}
