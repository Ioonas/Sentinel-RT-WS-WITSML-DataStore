import { Fragment, useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router";
import {
  Alert,
  Button,
  Field,
  Input,
  PageHeader,
  Select,
  StatusBadge,
} from "@/components/ui";
import { Skeleton } from "@/components/Progress";
import { QueryEmptyRow } from "@/components/dashboard";
import { type AuditActionView, type AuditActorView, type AuditPage } from "@/lib/api";
import { objectTypeLabel } from "@/lib/labels";
import { formatDateTime } from "@/lib/format";
import { useApiQuery } from "@/lib/hooks";
import styles from "../dashboard.module.css";
import { AuditEventDetail } from "./AuditEventDetail";
import { AuditExportDialog, localInputToIso } from "./AuditExportDialog";
import { AuditDateRange, rangeProblem } from "./AuditDateRange";
import audit from "./audit.module.css";
import views from "../views.module.css";
import {
  AUDIT_OBJECT_LABELS,
  IDENTITY_KINDS,
  RESULT_LABELS,
  actionDisplay,
  actorMatchesKind,
  actionOptions,
  detailList,
  detailString,
  resultTone,
} from "./auditLabels";
import { useAuditLiveUpdates } from "./useAuditLiveUpdates";

const AUTO_REFRESH_KEY = "sentinel.audit.autoRefresh";
const PAGE_SIZES = [25, 50, 100, 200] as const;
const DEFAULT_PAGE_SIZE = 50;

function readAutoRefresh(): boolean {
  try {
    return window.localStorage.getItem(AUTO_REFRESH_KEY) !== "off";
  } catch {
    return true;
  }
}

type Filters = {
  identity_kind: string;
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
  identity_kind: "",
  actor: "",
  action: "",
  object_type: "",
  object_uid: "",
  result: "",
  correlation_id: "",
  start: "",
  end: "",
};

/** Filtros que se pliegan tras "Más filtros": se usan con menos frecuencia. */
const ADVANCED: (keyof Filters)[] = ["object_type", "object_uid", "correlation_id", "start", "end"];

function hasAdvanced(filters: Filters): boolean {
  return ADVANCED.some((key) => filters[key].trim() !== "");
}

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
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);

  const events = useApiQuery<AuditPage>(path);
  const actors = useApiQuery<AuditActorView[]>("/audit-events/actors");
  const actions = useApiQuery<AuditActionView[]>("/audit-events/actions");
  const options = actionOptions(actions.data ?? []);
  const [showMore, setShowMore] = useState(() => (initialFilters ? hasAdvanced(initialFilters) : false));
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

  function buildPath(nextCursor: number | null, current: Filters = filters, size: number = pageSize): string {
    const params = new URLSearchParams({ limit: String(size) });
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

  function runSearch(current: Filters, size: number = pageSize) {
    setCursor(null);
    setHistory([]);
    setExpandedId(null);
    setPath(buildPath(null, current, size));
    // Con los mismos filtros la ruta no cambia y el hook no volvería a consultar.
    events.reload();
  }

  function changePageSize(size: number) {
    setPageSize(size);
    // Cambiar el tamaño reinicia en la primera página: el cursor anterior ya no aplica.
    runSearch(filters, size);
  }

  function firstPage() {
    setHistory([]);
    setCursor(null);
    setPath(buildPath(null));
  }

  useEffect(() => {
    // Al abrir, los eventos más recientes (o los de los filtros que llegan en la URL).
    runSearch(initialFilters ?? EMPTY_FILTERS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Repite la consulta fallida y las listas de los filtros que tampoco llegaron. */
  function retry() {
    events.reload();
    if (actors.error) actors.reload();
    if (actions.error) actions.reload();
  }

  function search(event: FormEvent) {
    event.preventDefault();
    // Un rango invertido no devuelve nada útil: el aviso del selector indica qué corregir.
    if (rangeProblem({ start: filters.start, end: filters.end })) return;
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

  /** Las listas filtran al elegir; los campos de texto esperan a "Buscar". */
  function choose(key: keyof Filters, value: string) {
    const next = { ...filters, [key]: value };
    setFilters(next);
    runSearch(next);
  }

  const activeCount = (Object.keys(filters) as (keyof Filters)[]).filter((key) => filters[key].trim()).length;
  // Con un tipo de identidad elegido, la lista de cuentas solo ofrece las de ese tipo.
  const actorNames = (actors.data ?? [])
    .filter((item) => actorMatchesKind(item.channels, filters.identity_kind))
    .map((item) => item.actor_name);
  const knownAction =
    !filters.action ||
    options.wmls.some((item) => item.value === filters.action) ||
    options.admin.some((item) => item.value === filters.action);
  const knownType = !filters.object_type || options.objectTypes.includes(filters.object_type);

  return (
    <div className={styles.stack}>
      <PageHeader
        title="Auditoría"
        description="Registro inmutable de operaciones WMLS y administrativas. Nunca incluye contraseñas ni secretos."
        actions={
          <Button onClick={() => setExporting(true)}>Exportar auditoría</Button>
        }
      />

      {events.error ? (
        <Alert>
          {events.error.message}{" "}
          <Button variant="ghost" size="sm" onClick={retry}>
            Reintentar
          </Button>
        </Alert>
      ) : null}

      <form className={audit.filters} onSubmit={search} aria-label="Filtros de auditoría">
        <div className={audit.filterRow}>
          <Field label="Tipo de identidad" htmlFor="audit-identity">
            <Select
              id="audit-identity"
              value={filters.identity_kind}
              onChange={(event) => {
                const kind = event.target.value;
                const actor = (actors.data ?? []).find((item) => item.actor_name === filters.actor);
                // Si la cuenta elegida no es de ese tipo, se suelta para no dejar una búsqueda vacía.
                const keepActor = !actor || actorMatchesKind(actor.channels, kind);
                const next = { ...filters, identity_kind: kind, actor: keepActor ? filters.actor : "" };
                setFilters(next);
                runSearch(next);
              }}
            >
              <option value="">Todas</option>
              {IDENTITY_KINDS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Cuenta o persona" htmlFor="audit-actor">
            <Select id="audit-actor" value={filters.actor} onChange={(event) => choose("actor", event.target.value)}>
              <option value="">Todas</option>
              {actorNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
              {filters.actor && !actorNames.includes(filters.actor) ? (
                <option value={filters.actor}>{filters.actor}</option>
              ) : null}
            </Select>
          </Field>
          <Field label="Operación" htmlFor="audit-action">
            <Select id="audit-action" value={filters.action} onChange={(event) => choose("action", event.target.value)}>
              <option value="">Todas</option>
              {options.wmls.length > 0 ? (
                <optgroup label="API WITSML">
                  {options.wmls.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </optgroup>
              ) : null}
              {options.admin.length > 0 ? (
                <optgroup label="Panel">
                  {options.admin.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </optgroup>
              ) : null}
              {!knownAction ? <option value={filters.action}>{filters.action}</option> : null}
            </Select>
          </Field>
          <Field label="Resultado" htmlFor="audit-result">
            <Select id="audit-result" value={filters.result} onChange={(event) => choose("result", event.target.value)}>
              <option value="">Todos</option>
              <option value="success">Éxito</option>
              <option value="denied">Denegado</option>
              <option value="error">Error</option>
            </Select>
          </Field>
          <div className={audit.filterButtons}>
            <Button
              type="button"
              variant="ghost"
              aria-expanded={showMore}
              aria-controls="audit-more-filters"
              onClick={() => setShowMore((value) => !value)}
            >
              {showMore ? "Menos filtros" : "Más filtros"}
            </Button>
            {activeCount > 0 ? (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setFilters(EMPTY_FILTERS);
                  runSearch(EMPTY_FILTERS);
                }}
              >
                Limpiar
              </Button>
            ) : null}
          </div>
        </div>

        {showMore ? (
          <div id="audit-more-filters" className={audit.moreFilters}>
            <div className={audit.filterRow}>
              <Field label="Tipo de objeto" htmlFor="audit-object-type">
                <Select
                  id="audit-object-type"
                  value={filters.object_type}
                  onChange={(event) => choose("object_type", event.target.value)}
                >
                  <option value="">Todos</option>
                  {options.objectTypes.map((type) => (
                    <option key={type} value={type}>
                      {objectTypeLabel(type)}
                    </option>
                  ))}
                  {!knownType ? <option value={filters.object_type}>{filters.object_type}</option> : null}
                </Select>
              </Field>
              <Field label="uid del objeto" htmlFor="audit-object-uid">
                <Input
                  id="audit-object-uid"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  inputMode="text"
                  value={filters.object_uid}
                  placeholder="Exacto, por ejemplo log-0001"
                  onChange={(event) => update("object_uid", event.target.value)}
                />
              </Field>
              <Field label="ID de correlación" htmlFor="audit-correlation">
                <Input
                  id="audit-correlation"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  value={filters.correlation_id}
                  onChange={(event) => update("correlation_id", event.target.value)}
                />
              </Field>
            </div>
            <div className={audit.filterRow}>
              <div className={audit.periodBlock}>
                <span className={audit.periodTitle}>Periodo</span>
                <AuditDateRange
                  idPrefix="audit"
                  value={{ start: filters.start, end: filters.end }}
                  onChange={(range) => setFilters((current) => ({ ...current, ...range }))}
                  onPreset={(range) => {
                    // Un atajo de periodo busca de inmediato, como las listas.
                    const next = { ...filters, ...range };
                    setFilters(next);
                    runSearch(next);
                  }}
                />
              </div>
              <div className={audit.filterButtons}>
                <Button type="submit" variant="primary" disabled={events.loading || Boolean(rangeProblem({ start: filters.start, end: filters.end }))}>
                  {events.loading ? "Buscando…" : "Buscar"}
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </form>

      <section className={audit.results} aria-labelledby="audit-results-title">
        <div className={audit.resultsHead}>
          <h2 id="audit-results-title">
            {events.loading && !events.data
              ? "Buscando…"
              : events.data
                ? `${rows.length} ${rows.length === 1 ? "evento" : "eventos"}${events.data.next_cursor ? " más recientes" : ""}`
                : "Eventos"}
          </h2>
          <div className={audit.resultsTools}>
            <span className={styles.faint} aria-live="polite">
              {liveStatus()}
            </span>
            <label className={audit.autoRefresh}>
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(event) => setAutoRefresh(event.target.checked)}
              />
              Actualizar automáticamente
            </label>
          </div>
        </div>
          {events.loading && !events.data ? (
            <div className={styles.tableWrap}>
              <Skeleton rows={4} label="Cargando eventos" />
            </div>
          ) : (
            <div className={styles.tableWrap}>
              <table className={[styles.table, views.fixedTable, audit.auditTable].join(" ")}>
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Cuenta</th>
                    <th className={audit.optional}>Canal</th>
                    <th>Acción</th>
                    <th className={audit.optional}>Objeto</th>
                    <th>Resultado</th>
                    <th className={audit.optional}>Código</th>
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
                            <td className={[styles.numeric, audit.dateCell].join(" ")} data-label="Fecha">{formatDateTime(event.occurred_at)}</td>
                            <td className={styles.wrap} data-label="Cuenta">
                              {/* Un correo se corta antes de la arroba y no a mitad del dominio. */}
                              <span className={audit.actorName} title={event.actor_name}>
                                {event.actor_name.replace("@", "\u200b@")}
                              </span>
                            </td>
                            <td className={audit.optional} data-label="Canal">{event.channel === "wmls" ? "WITSML" : event.channel === "admin" ? "Panel" : event.channel}</td>
                            <td className={audit.actionCell} data-label="Acción">
                              <span className={audit.actionName}>{actionDisplay(event.action)}</span>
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
                            <td className={audit.optional} data-label="Objeto">
                              {event.object_type ? (
                                <span className={audit.objectCell}>
                                  {uid ? (
                                    <code className={audit.uid} title={uid}>
                                      {uid}
                                    </code>
                                  ) : (
                                    <span className={styles.faint}>sin uid</span>
                                  )}
                                  <span className={audit.objectType}>
                                    {AUDIT_OBJECT_LABELS[event.object_type] ?? event.object_type}
                                    {uids.length > 1 ? ` · +${uids.length - 1} más` : ""}
                                  </span>
                                </span>
                              ) : (
                                <span className={styles.faint}>—</span>
                              )}
                            </td>
                            <td data-label="Resultado">
                              <StatusBadge
                                status={resultTone(event.result)}
                                label={RESULT_LABELS[event.result] ?? event.result}
                              />
                            </td>
                            <td className={[styles.numeric, audit.optional].join(" ")} data-label="Código">
                              {code ?? <span className={styles.faint}>—</span>}
                            </td>
                            <td className={views.actionsCell} data-label="Detalle">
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
                      empty={
                        activeCount > 0
                          ? "Ningún evento coincide con estos filtros. Pruebe con menos filtros o un periodo más amplio."
                          : "Todavía no hay eventos registrados."
                      }
                    />
                  )}
                </tbody>
              </table>
            </div>
          )}

          {events.data ? (
            <nav className={audit.pager} aria-label="Paginación de eventos">
              <div className={audit.pagerNav}>
                <Button size="sm" onClick={firstPage} disabled={history.length === 0 || events.loading}>
                  Primera página
                </Button>
                <Button size="sm" onClick={previousPage} disabled={history.length === 0 || events.loading}>
                  ← Más recientes
                </Button>
                <Button size="sm" onClick={nextPage} disabled={!events.data?.next_cursor || events.loading}>
                  Más antiguos →
                </Button>
              </div>
              <div className={audit.pagerInfo}>
                <label className={audit.pageSize}>
                  Por página
                  <Select
                    aria-label="Eventos por página"
                    value={pageSize}
                    disabled={events.loading}
                    onChange={(event) => changePageSize(Number(event.target.value))}
                  >
                    {PAGE_SIZES.map((size) => (
                      <option key={size} value={size}>
                        {size}
                      </option>
                    ))}
                  </Select>
                </label>
                <span className={audit.pageStatus} aria-live="polite">
                  Página {history.length + 1}
                  {events.data?.next_cursor ? "" : " · última"}
                </span>
              </div>
            </nav>
          ) : null}
      </section>

      {exporting ? (
        <AuditExportDialog
          defaults={{
            identity_kind: filters.identity_kind,
            actor: filters.actor,
            start: filters.start,
            end: filters.end,
            result: filters.result,
            action: filters.action,
            object_type: filters.object_type,
            object_uid: filters.object_uid,
            correlation_id: filters.correlation_id,
          }}
          onClose={() => setExporting(false)}
        />
      ) : null}
    </div>
  );
}
