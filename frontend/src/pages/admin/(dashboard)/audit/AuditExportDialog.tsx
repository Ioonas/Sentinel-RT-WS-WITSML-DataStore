import { useState, type FormEvent } from "react";
import { ModalDialog } from "@/components/Dialog";
import dialogStyles from "@/components/Dialog.module.css";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import type { AuditActorView } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useApiQuery } from "@/lib/hooks";
import { objectTypeLabel } from "@/lib/labels";
import { CHANNEL_LABELS, IDENTITY_KINDS, actionDisplay, actorMatchesKind } from "./auditLabels";
import styles from "./audit.module.css";

type ExportFormat = "csv" | "json";

export type ExportDefaults = {
  identity_kind: string;
  actor: string;
  start: string;
  end: string;
  result: string;
  /** Filtros de la vista que este diálogo no edita, pero que la exportación respeta. */
  action: string;
  object_type: string;
  object_uid: string;
  correlation_id: string;
};

/** Texto de los filtros de la vista que también se aplican a la exportación. */
function viewFilterText(defaults: ExportDefaults): string[] {
  const parts: string[] = [];
  if (defaults.action.trim()) parts.push(`operación ${actionDisplay(defaults.action.trim())}`);
  if (defaults.object_type.trim()) parts.push(`tipo de objeto ${objectTypeLabel(defaults.object_type.trim())}`);
  if (defaults.object_uid.trim()) parts.push(`uid ${defaults.object_uid.trim()}`);
  if (defaults.correlation_id.trim()) parts.push(`correlación ${defaults.correlation_id.trim()}`);
  return parts;
}

const FORMATS: { value: ExportFormat; title: string; text: string }[] = [
  {
    value: "csv",
    title: "Para un administrador",
    text: "Tabla en español que se abre en Excel: fecha en tu hora local, cuenta, operación, objeto, resultado y el motivo de cada rechazo.",
  },
  {
    value: "json",
    title: "Para análisis técnico",
    text: "Archivo JSON con un resumen (conteos por acción y resultado, motivos de rechazo agrupados) y todos los detalles de cada evento. Útil para soporte o herramientas de análisis.",
  },
];

/** Convierte el valor de un datetime-local (hora del navegador) a ISO con zona. */
export function localInputToIso(value: string): string | null {
  if (!value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function filenameFrom(header: string | null, fallback: string): string {
  const match = header?.match(/filename="([^"]+)"/);
  return match ? match[1] : fallback;
}

export function AuditExportDialog({
  defaults,
  onClose,
}: {
  defaults: ExportDefaults;
  onClose: () => void;
}) {
  const actors = useApiQuery<AuditActorView[]>("/audit-events/actors");
  const [kind, setKind] = useState(defaults.identity_kind);
  const [actor, setActor] = useState(defaults.actor);
  const [start, setStart] = useState(defaults.start);
  const [end, setEnd] = useState(defaults.end);
  const [result, setResult] = useState(defaults.result);
  const [format, setFormat] = useState<ExportFormat>("csv");
  const viewFilters = viewFilterText(defaults);
  const [keepViewFilters, setKeepViewFilters] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; truncated: boolean } | null>(null);

  const knownActor = actors.data?.some((item) => item.actor_name === actor) ?? false;
  const actorOptions = (actors.data ?? []).filter((item) => actorMatchesKind(item.channels, kind));

  function changeKind(next: string) {
    setKind(next);
    const current = actors.data?.find((item) => item.actor_name === actor);
    if (current && !actorMatchesKind(current.channels, next)) setActor("");
  }

  async function download(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setDone(null);
    const params = new URLSearchParams({ format });
    if (kind) params.set("identity_kind", kind);
    if (actor.trim()) params.set("actor", actor.trim());
    const startIso = localInputToIso(start);
    const endIso = localInputToIso(end);
    if (startIso) params.set("start", startIso);
    if (endIso) params.set("end", endIso);
    if (result) params.set("result", result);
    if (keepViewFilters) {
      for (const key of ["action", "object_type", "object_uid", "correlation_id"] as const) {
        const value = defaults[key].trim();
        if (value) params.set(key, value);
      }
    }
    params.set("tz", Intl.DateTimeFormat().resolvedOptions().timeZone);
    params.set("utc_offset", String(-new Date().getTimezoneOffset()));
    try {
      const response = await fetch(`/admin-api/v1/audit-events/export?${params.toString()}`, {
        credentials: "include",
        cache: "no-store",
      });
      if (response.status === 401) {
        window.location.href = "/admin/session-end";
        return;
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `Error HTTP ${response.status}`);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filenameFrom(
        response.headers.get("content-disposition"),
        `auditoria.${format}`,
      );
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      const count = response.headers.get("x-audit-events") ?? "0";
      const truncated = response.headers.get("x-audit-truncated") === "true";
      setDone({
        truncated,
        text: truncated
          ? `Se descargaron ${count} eventos, el máximo por archivo. Acota las fechas para obtener el resto.`
          : `Se descargaron ${count} eventos.`,
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo exportar la auditoría.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalDialog
      titleId="audit-export-title"
      descriptionId="audit-export-description"
      wide
      busy={busy}
      onClose={onClose}
    >
      <h2 id="audit-export-title" className={dialogStyles.title}>
        Exportar auditoría
      </h2>
      <p id="audit-export-description" className={dialogStyles.text}>
        Descarga los eventos en un archivo. Nunca incluye XML, contraseñas ni secretos.
      </p>
      <form className={dialogStyles.form} onSubmit={download}>
        <div className={styles.dialogRow}>
          <Field label="Tipo de identidad" htmlFor="export-identity">
            <Select
              id="export-identity"
              data-initial-focus
              value={kind}
              onChange={(event) => changeKind(event.target.value)}
            >
              <option value="">Todas</option>
              {IDENTITY_KINDS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Resultado" htmlFor="export-result">
            <Select id="export-result" value={result} onChange={(event) => setResult(event.target.value)}>
              <option value="">Todos</option>
              <option value="success">Solo éxitos</option>
              <option value="denied">Solo denegados</option>
              <option value="error">Solo errores</option>
            </Select>
          </Field>
        </div>
        <Field
          label="Cuenta o persona"
          htmlFor="export-actor"
          hint={kind ? `Solo se listan ${IDENTITY_KINDS.find((item) => item.value === kind)?.label.toLowerCase()}.` : undefined}
        >
          <Select id="export-actor" value={actor} onChange={(event) => setActor(event.target.value)}>
            <option value="">Todas</option>
            {!knownActor && actor ? <option value={actor}>{actor}</option> : null}
            {actorOptions.map((item) => (
              <option key={item.actor_name} value={item.actor_name}>
                {item.actor_name} · {item.channels.map((channel) => CHANNEL_LABELS[channel] ?? channel).join(" y ")} ·{" "}
                {item.events} eventos · último {formatDateTime(item.last_event_at)}
              </option>
            ))}
          </Select>
        </Field>
        {actors.error ? <Alert>{actors.error.message}</Alert> : null}

        <div className={styles.dialogRow}>
          <Field label="Desde" htmlFor="export-start">
            <Input id="export-start" type="datetime-local" value={start} onChange={(event) => setStart(event.target.value)} />
          </Field>
          <Field label="Hasta" htmlFor="export-end">
            <Input id="export-end" type="datetime-local" value={end} onChange={(event) => setEnd(event.target.value)} />
          </Field>
        </div>

        {viewFilters.length > 0 ? (
          <label className={styles.exportScope}>
            <input
              type="checkbox"
              checked={keepViewFilters}
              onChange={(event) => setKeepViewFilters(event.target.checked)}
            />
            Exportar solo lo que coincide con la vista: {viewFilters.join(", ")}
          </label>
        ) : null}

        <fieldset className={styles.formatChoice}>
          <legend>Formato</legend>
          {FORMATS.map((option) => (
            <label key={option.value} className={styles.formatOption} data-selected={format === option.value}>
              <input
                type="radio"
                name="export-format"
                value={option.value}
                checked={format === option.value}
                onChange={() => setFormat(option.value)}
              />
              <span>
                <strong>
                  {option.title} <span className={styles.formatExt}>.{option.value}</span>
                </strong>
                <span className={styles.formatText}>{option.text}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {error ? <Alert>{error}</Alert> : null}
        {done ? <Alert tone={done.truncated ? "warn" : "ok"}>{done.text}</Alert> : null}

        <div className={dialogStyles.actions}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cerrar
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "Preparando archivo…" : "Descargar"}
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}
