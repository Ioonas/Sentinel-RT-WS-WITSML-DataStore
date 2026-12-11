import { Fragment, useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router";
import {
  Alert,
  Button,
  Card,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
  StatusBadge,
} from "@/components/ui";
import { QueryEmptyRow, Section } from "@/components/dashboard";
import { type AuditPage } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useApiQuery } from "@/lib/hooks";
import styles from "../dashboard.module.css";
import { AuditEventDetail } from "./AuditEventDetail";
import { AuditExportDialog, localInputToIso } from "./AuditExportDialog";
import audit from "./audit.module.css";
import { RESULT_LABELS, detailList, detailString, resultTone } from "./auditLabels";
import { useAuditLiveUpdates } from "./useAuditLiveUpdates";

const AUTO_REFRESH_KEY = "sentinel.audit.autoRefresh";

function readAutoRefresh(): boolean {
  try {
    return window.localStorage.getItem(AUTO_REFRESH_KEY) !== "off";
  } catch {
    return true;
  }
}

type Filters = {
  actor: string;
  action: string;
  object_type: string;
  object_uid: string;
  result: string;
  correlation_id: string;
  start: string;
  end: string;
};

const EMPTY_FILTERS: Filters = {
  actor: "",
  action: "",
  object_type: "",
  object_uid: "",
  result: "",
  correlation_id: "",
  start: "",
  end: "",
};

/** Filtros que llegan en la URL, por ejemplo desde "Ver en auditoría" de un objeto. */
function filtersFromUrl(params: URLSearchParams): Filters | null {
  const found = { ...EMPTY_FILTERS };
  let any = false;
  for (const key of Object.keys(EMPTY_FILTERS) as (keyof Filters)[]) {
    const value = params.get(key);
    if (value && key !== "start" && key !== "end") {
      found[key] = value;
      any = true;
    }
  }
  return any ? found : null;
}

export default function AuditPage() {
  const [searchParams] = useSearchParams();
  const [initialFilters] = useState(() => filtersFromUrl(searchParams));
  const [filters, setFilters] = useState<Filters>(initialFilters ?? EMPTY_FILTERS);
  const [cursor, setCursor] = useState<number | null>(null);
  const [history, setHistory] = useState<(number | null)[]>([]);
  const [path, setPath] = useState<string | null>(null);

  const events = useApiQuery<AuditPage>(path);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(readAutoRefresh);

  useEffect(() => {
    try {
      window.localStorage.setItem(AUTO_REFRESH_KEY, autoRefresh ? "on" : "off");
    } catch {
      // Sin almacenamiento local la preferencia dura solo mientras la página esté abierta.
    }
  }, [autoRefresh]);

  const live = useAuditLiveUpdates({
    path,
    page: events.data,
    onFirstPage: cursor === null,
    enabled: autoRefresh,
    onGap: events.reload,
  });
  const freshIds = new Set(live.fresh.map((event) => event.id));
  const rows = events.data ? [...live.fresh, ...events.data.items] : [];

  function buildPath(nextCursor: number | null, current: Filters = filters): string {
    const params = new URLSearchParams({ limit: "50" });
    if (nextCursor) params.set("cursor", String(nextCursor));
    for (const [key, value] of Object.entries(current)) {
      if (!value.trim()) continue;
      if (key === "start" || key === "end") {
        // datetime-local está en la hora del navegador; el servidor espera ISO con zona.
        const iso = localInputToIso(value);
        if (iso) params.set(key, iso);
      } else {
        params.set(key, value.trim());
      }
    }
    return `/audit-events?${params.toString()}`;
  }

  function runSearch(current: Filters) {
    setCursor(null);
    setHistory([]);
    setExpandedId(null);
    setPath(buildPath(null, current));
    // Con los mismos filtros la ruta no cambia y el hook no volvería a consultar.
    events.reload();
  }

  useEffect(() => {
    if (initialFilters) runSearch(initialFilters);
    // Solo al abrir la página con filtros en la URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function search(event: FormEvent) {
    event.preventDefault();
    runSearch(filters);
  }

  function searchOnly(key: keyof Filters, value: string) {
    // Atajo desde el detalle: reemplaza los filtros por uno solo y busca.
    const next = { ...EMPTY_FILTERS, [key]: value };
    setFilters(next);
    runSearch(next);
  }

  function nextPage() {
    if (!events.data?.next_cursor) return;
    setHistory((items) => [...items, cursor]);
    setCursor(events.data.next_cursor);
    setPath(buildPath(events.data.next_cursor));
  }

  function previousPage() {
    if (history.length === 0) return;
    const previous = history[history.length - 1];
    setHistory((items) => items.slice(0, -1));
    setCursor(previous);
    setPath(buildPath(previous));
  }

  function liveStatus(): string {
    if (!events.data) return "";
    if (!autoRefresh) return "Actualización automática desactivada.";
    if (cursor !== null) return "La actualización automática solo corre en la primera página.";
    if (live.failing) return "No se pudo consultar; se reintentará en un minuto.";
    const nuevos = live.fresh.length > 0 ? ` · ${live.fresh.length} nuevos` : "";
    return live.lastCheck
      ? `Revisado a las ${live.lastCheck.toLocaleTimeString("es-MX")}${nuevos}`
      : "";
  }

  function update(key: keyof Filters, value: string) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  return (
    <div className={styles.stack}>
      <PageHeader
        title="Auditoría"
        description="Registro inmutable de operaciones WMLS y administrativas. Nunca incluye contraseñas ni secretos."
        actions={
          <>
            <StatusBadge
              status="neutral"
              label={events.data ? `${rows.length} eventos` : "sin consulta"}
            />
            <Button onClick={() => setExporting(true)}>Exportar auditoría</Button>
          </>
        }
      />

      {events.error ? <Alert>{events.error.message}</Alert> : null}

      <Card>
        <form className={styles.form} onSubmit={search}>
          <div className={styles.formRow}>
            <Field label="Cuenta" htmlFor="audit-actor">
              <Input id="audit-actor" value={filters.actor} onChange={(event) => update("actor", event.target.value)} />
            </Field>
            <Field label="Acción" htmlFor="audit-action">
              <Input id="audit-action" value={filters.action} onChange={(event) => update("action", event.target.value)} />
            </Field>
            <Field label="Tipo de objeto" htmlFor="audit-object-type">
              <Input
                id="audit-object-type"
                value={filters.object_type}
                onChange={(event) => update("object_type", event.target.value)}
              />
            </Field>
            <Field label="uid del objeto" htmlFor="audit-object-uid">
              <Input
                id="audit-object-uid"
                value={filters.object_uid}
                onChange={(event) => update("object_uid", event.target.value)}
              />
            </Field>
          </div>
          <div className={styles.formRow}>
            <Field label="Resultado" htmlFor="audit-result">
              <Select id="audit-result" value={filters.result} onChange={(event) => update("result", event.target.value)}>
                <option value="">Todos</option>
                <option value="success">Éxito</option>
                <option value="denied">Denegado</option>
                <option value="error">Error</option>
              </Select>
            </Field>
            <Field label="ID de correlación" htmlFor="audit-correlation">
              <Input
                id="audit-correlation"
                value={filters.correlation_id}
                onChange={(event) => update("correlation_id", event.target.value)}
              />
            </Field>
            <Field label="Desde" htmlFor="audit-start">
              <Input
                id="audit-start"
                type="datetime-local"
                value={filters.start}
                onChange={(event) => update("start", event.target.value)}
              />
            </Field>
            <Field label="Hasta" htmlFor="audit-end">
              <Input
                id="audit-end"
                type="datetime-local"
                value={filters.end}
                onChange={(event) => update("end", event.target.value)}
              />
            </Field>
          </div>
          <div className={styles.actions}>
            <Button type="submit" variant="primary" disabled={events.loading}>
              {events.loading ? "Consultando…" : "Buscar eventos"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setFilters(EMPTY_FILTERS);
                setCursor(null);
                setHistory([]);
                setPath(null);
              }}
            >
              Limpiar
            </Button>
            <label className={audit.autoRefresh}>
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(event) => setAutoRefresh(event.target.checked)}
              />
              Actualizar automáticamente
            </label>
            <span className={styles.faint} aria-live="polite">
              {liveStatus()}
            </span>
          </div>
        </form>
      </Card>

      <Card>
        <Section title="Eventos">
          {events.loading ? (
            <Spinner />
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Cuenta</th>
                    <th>Canal</th>
                    <th>Acción</th>
                    <th>Objeto</th>
                    <th>Resultado</th>
                    <th>Código</th>
                    <th>
                      <span className={styles.faint}>Detalle</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length > 0 ? (
                    rows.map((event) => {
                      const expanded = expandedId === event.id;
                      const uids = detailList(event, "uids");
                      const uid = uids[0] ?? event.object_uid;
                      const code = detailString(event, "wmls_code");
                      const rowClass =
                        [
                          event.result === "denied"
                            ? audit.rowProblem
                            : event.result === "error"
                              ? audit.rowError
                              : undefined,
                          freshIds.has(event.id) ? audit.rowFresh : undefined,
                        ]
                          .filter(Boolean)
                          .join(" ") || undefined;
                      return (
                        <Fragment key={event.id}>
                          <tr className={rowClass}>
                            <td className={styles.numeric}>{formatDateTime(event.occurred_at)}</td>
                            <td className={styles.wrap}>{event.actor_name}</td>
                            <td>{event.channel === "wmls" ? "WITSML" : event.channel === "admin" ? "Panel" : event.channel}</td>
                            <td className={audit.actionCell}>
                              <code>
                                {event.action.split(".").map((part, index) => (
                                  // Permite cortar la acción solo en los puntos.
                                  <Fragment key={index}>
                                    {index > 0 ? (
                                      <>
                                        .<wbr />
                                      </>
                                    ) : null}
                                    {part}
                                  </Fragment>
                                ))}
                              </code>
                            </td>
                            <td>
                              {event.object_type ? (
                                <span className={audit.objectCell}>
                                  {uid ? <code>{uid}</code> : <span className={styles.faint}>sin uid</span>}
                                  <span className={audit.objectType}>
                                    {event.object_type}
                                    {uids.length > 1 ? ` · +${uids.length - 1} más` : ""}
                                  </span>
                                </span>
                              ) : (
                                <span className={styles.faint}>—</span>
                              )}
                            </td>
                            <td>
                              <StatusBadge
                                status={resultTone(event.result)}
                                label={RESULT_LABELS[event.result] ?? event.result}
                              />
                            </td>
                            <td className={styles.numeric}>{code ?? <span className={styles.faint}>—</span>}</td>
                            <td>
                              <Button
                                size="sm"
                                variant="ghost"
                                aria-expanded={expanded}
                                aria-controls={`audit-details-${event.id}`}
                                onClick={() => setExpandedId(expanded ? null : event.id)}
                              >
                                {expanded ? "Ocultar" : "Ver"}
                              </Button>
                            </td>
                          </tr>
                          {expanded ? (
                            <tr id={`audit-details-${event.id}`}>
                              <td colSpan={8}>
                                <AuditEventDetail
                                  event={event}
                                  onFilterActor={(actor) => searchOnly("actor", actor)}
                                  onFilterCorrelation={(correlation) => searchOnly("correlation_id", correlation)}
                                />
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })
                  ) : (
                    <QueryEmptyRow
                      colSpan={8}
                      query={events}
                      empty={path ? "Sin eventos para los filtros indicados." : "Ejecute una búsqueda para consultar la auditoría."}
                    />
                  )}
                </tbody>
              </table>
            </div>
          )}

          <div className={styles.actions} style={{ marginTop: "var(--space-4)" }}>
            <Button size="sm" onClick={previousPage} disabled={history.length === 0 || events.loading}>
              Anterior
            </Button>
            <Button
              size="sm"
              onClick={nextPage}
              disabled={!events.data?.next_cursor || events.loading}
            >
              Siguiente
            </Button>
            <span className={styles.faint}>
              {events.data?.next_cursor ? "Hay más resultados." : "Fin de los resultados."}
            </span>
          </div>
        </Section>
      </Card>

      {exporting ? (
        <AuditExportDialog
          defaults={{
            actor: filters.actor,
            start: filters.start,
            end: filters.end,
            result: filters.result,
          }}
          onClose={() => setExporting(false)}
        />
      ) : null}
    </div>
  );
}
