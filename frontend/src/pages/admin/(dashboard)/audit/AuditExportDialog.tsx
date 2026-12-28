import { useState, type FormEvent } from "react";
import { ModalDialog } from "@/components/Dialog";
import dialogStyles from "@/components/Dialog.module.css";
import { Alert, Button, Field, Select } from "@/components/ui";
import { ProgressBar } from "@/components/Progress";
import type { AuditActorView } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useApiQuery } from "@/lib/hooks";
import { objectTypeLabel } from "@/lib/labels";
import { CHANNEL_LABELS, IDENTITY_KINDS, actionDisplay, actorMatchesKind } from "./auditLabels";
import { AuditDateRange, rangeProblem } from "./AuditDateRange";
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

/** Avance de la exportación: el servidor la prepara y después se descarga el archivo. */
type Phase =
  | { kind: "idle" }
  | { kind: "preparing" }
  | { kind: "downloading"; loaded: number; total: number | null };

type ExportResponse = { status: number; blob: Blob; headers: Headers };

/**
 * Pide la exportación con XMLHttpRequest para poder leer el avance de la descarga.
 * `fetch` no informa del progreso; XHR sí, cuando el servidor indica el tamaño.
 */
function requestExport(url: string, onPhase: (phase: Phase) => void): Promise<ExportResponse> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", url);
    xhr.responseType = "blob";
    xhr.withCredentials = true;
    let receiving = false;
    xhr.onreadystatechange = () => {
      // HEADERS_RECEIVED: el servidor ya preparó el archivo y empieza a enviarlo.
      if (xhr.readyState >= 2 && !receiving) {
        receiving = true;
        onPhase({ kind: "downloading", loaded: 0, total: null });
      }
    };
    xhr.onprogress = (event) => {
      onPhase({ kind: "downloading", loaded: event.loaded, total: event.lengthComputable ? event.total : null });
    };
    xhr.onload = () => {
      const headers = new Headers();
      const disposition = xhr.getResponseHeader("content-disposition");
      if (disposition) headers.set("content-disposition", disposition);
      for (const name of ["x-audit-events", "x-audit-truncated"]) {
        const value = xhr.getResponseHeader(name);
        if (value) headers.set(name, value);
      }
      resolve({ status: xhr.status, blob: xhr.response as Blob, headers });
    };
    xhr.onerror = () => reject(new Error("Se perdió la conexión durante la exportación. Intente de nuevo."));
    xhr.onabort = () => reject(new Error("La exportación se canceló."));
    onPhase({ kind: "preparing" });
    xhr.send();
  });
}

function formatKb(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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
  const [range, setRange] = useState({ start: defaults.start, end: defaults.end });
  const [result, setResult] = useState(defaults.result);
  const [format, setFormat] = useState<ExportFormat>("csv");
  const viewFilters = viewFilterText(defaults);
  const [keepViewFilters, setKeepViewFilters] = useState(true);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; truncated: boolean } | null>(null);

  const knownActor = actors.data?.some((item) => item.actor_name === actor) ?? false;
  const actorOptions = (actors.data ?? []).filter((item) => actorMatchesKind(item.channels, kind));
  const invalidRange = rangeProblem(range);

  function changeKind(next: string) {
    setKind(next);
    const current = actors.data?.find((item) => item.actor_name === actor);
    if (current && !actorMatchesKind(current.channels, next)) setActor("");
  }

  async function download(event: FormEvent) {
    event.preventDefault();
    if (invalidRange) return;
    setBusy(true);
    setError(null);
    setDone(null);
    setPhase({ kind: "preparing" });
    const params = new URLSearchParams({ format });
    if (kind) params.set("identity_kind", kind);
    if (actor.trim()) params.set("actor", actor.trim());
    const startIso = localInputToIso(range.start);
    const endIso = localInputToIso(range.end);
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
      const response = await requestExport(`/admin-api/v1/audit-events/export?${params.toString()}`, setPhase);
      if (response.status === 401) {
        window.location.href = "/admin/session-end";
        return;
      }
      if (response.status < 200 || response.status >= 300) {
        const body = (await response.blob.text().then((text) => JSON.parse(text) as { message?: string }).catch(() => ({}))) as {
          message?: string;
        };
        throw new Error(body.message ?? `Error HTTP ${response.status}`);
      }
      const url = URL.createObjectURL(response.blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filenameFrom(response.headers.get("content-disposition"), `auditoria.${format}`);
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
      setPhase({ kind: "idle" });
    }
  }

  function progressView() {
    if (phase.kind === "preparing") {
      return (
        <ProgressBar
          label="Preparando el archivo en el servidor"
          detail="Reunimos los eventos que coinciden. Un periodo amplio tarda más."
        />
      );
    }
    if (phase.kind === "downloading") {
      if (phase.total) {
        const percent = (phase.loaded / phase.total) * 100;
        return (
          <ProgressBar
            value={percent}
            label="Descargando el archivo"
            detail={`${formatKb(phase.loaded)} de ${formatKb(phase.total)}`}
          />
        );
      }
      return <ProgressBar label="Descargando el archivo" detail={`${formatKb(phase.loaded)} recibidos`} />;
    }
    return null;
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

        <AuditDateRange idPrefix="export" value={range} onChange={setRange} />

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

        {busy ? <div aria-live="polite">{progressView()}</div> : null}
        {error ? <Alert>{error}</Alert> : null}
        {done ? <Alert tone={done.truncated ? "warn" : "ok"}>{done.text}</Alert> : null}

        <div className={dialogStyles.actions}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cerrar
          </Button>
          <Button type="submit" variant="primary" disabled={busy || Boolean(invalidRange)}>
            {busy ? "Exportando…" : "Descargar"}
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}
