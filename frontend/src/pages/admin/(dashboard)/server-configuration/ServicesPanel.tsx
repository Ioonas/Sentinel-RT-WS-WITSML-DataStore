import { useCallback, useEffect, useState } from "react";
import { Alert, Button, EmptyState, Spinner, StatusBadge } from "@/components/ui";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  ApiError,
  api,
  type DatabaseResourcesView,
  type HostResourcesView,
  type ServerResourcesView,
  type ServiceStatusView,
} from "@/lib/api";
import { formatBytes, formatDateTime, formatElapsed, formatPercent } from "@/lib/format";
import { ResourceTrace } from "./ResourceTrace";
import styles from "./services.module.css";

type ServiceName = "witsml" | "admin" | "mail-worker";
type ServiceTarget = ServiceName | "all";
type Feedback = { tone: "ok" | "error"; text: string } | null;

const SERVICE_LABELS: Record<string, string> = {
  witsml: "API WITSML",
  admin: "API administrativa",
  "mail-worker": "Worker de correo",
};
const SERVICE_PURPOSE: Record<string, string> = {
  witsml: "Atiende a los clientes WITSML (SOAP).",
  admin: "Atiende este panel.",
  "mail-worker": "Envía invitaciones y avisos por correo.",
};
const SERVICE_SENTENCE: Record<string, string> = {
  witsml: "la API WITSML",
  admin: "la API administrativa",
  "mail-worker": "el worker de correo",
};
const SERVICE_ORDER = ["witsml", "admin", "mail-worker"];
const TRANSITIONAL_STATES = new Set(["draining", "restarting"]);

// Los procesos se miden cada 10 s; leer más seguido no daría datos nuevos.
const REFRESH_MS = 10_000;
const REFRESH_TRANSITION_MS = 4_000;
const HIGH_USAGE = 0.85;

function serviceBadge(service: ServiceStatusView): { status: "ok" | "warn" | "danger" | "neutral"; label: string } {
  if (service.stale) return { status: "danger", label: "Sin respuesta" };
  switch (service.state) {
    case "running":
      return { status: "ok", label: "En ejecución" };
    case "draining":
      return { status: "warn", label: "Terminando operaciones" };
    case "restarting":
      return { status: "warn", label: "Reiniciando" };
    default:
      return { status: "neutral", label: "Detenido" };
  }
}

/**
 * Lee el estado y el consumo cada 10 s, solo mientras la pestaña del navegador está
 * visible. Un fallo puntual conserva los últimos datos.
 */
function useResources(fast: boolean) {
  const [data, setData] = useState<ServerResourcesView | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api<ServerResourcesView>("/server-config/resources");
      setData(result);
      setError(null);
      setLoadedAt(Date.now());
    } catch (caught) {
      setError(caught instanceof ApiError ? caught : new ApiError("Error inesperado", 0));
    }
  }, []);

  useEffect(() => {
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== "visible") return;
      timer = window.setTimeout(async () => {
        await load();
        schedule();
      }, fast ? REFRESH_TRANSITION_MS : REFRESH_MS);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        load();
        schedule();
      } else {
        window.clearTimeout(timer);
      }
    };
    load();
    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [fast, load]);

  return { data, error, loadedAt, reload: load };
}

/** Fuerza un render cada segundo para que "hace N s" avance sin pedir datos. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

function Meter({ label, used, total, detail }: { label: string; used: number; total: number; detail: string }) {
  const ratio = total > 0 ? Math.min(1, used / total) : 0;
  const high = ratio >= HIGH_USAGE;
  return (
    <div className={styles.meter}>
      <dt>{label}</dt>
      <dd>
        <span className={styles.meterValue}>{detail}</span>
        <span
          className={styles.meterBar}
          role="meter"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(ratio * 100)}
          data-high={high || undefined}
        >
          <span style={{ width: `${ratio * 100}%` }} />
        </span>
        {high ? <span className={styles.meterNote}>Uso alto</span> : null}
      </dd>
    </div>
  );
}

function HostSummary({ host, database }: { host: HostResourcesView; database: DatabaseResourcesView | null }) {
  const services = host.services.map((name) => SERVICE_LABELS[name] ?? name).join(", ");
  return (
    <section className={styles.host} aria-labelledby={`host-${host.hostname}`}>
      <header className={styles.hostHeader}>
        <h3 id={`host-${host.hostname}`}>Equipo {host.hostname}</h3>
        <p>
          {host.cpu_count} {host.cpu_count === 1 ? "núcleo" : "núcleos"}. Aquí corren: {services}.
        </p>
      </header>
      <dl className={styles.meters}>
        <Meter label="Procesador" used={host.cpu_percent} total={100} detail={formatPercent(host.cpu_percent)} />
        <Meter
          label="Memoria"
          used={host.memory_used}
          total={host.memory_total}
          detail={`${formatBytes(host.memory_used)} de ${formatBytes(host.memory_total)}`}
        />
        <Meter
          label={`Disco ${host.disk_path}`}
          used={host.disk_used}
          total={host.disk_total}
          detail={`${formatBytes(host.disk_total - host.disk_used)} libres de ${formatBytes(host.disk_total)}`}
        />
        {database ? (
          <Meter
            label="Conexiones a PostgreSQL"
            used={database.connections}
            total={database.max_connections}
            detail={`${database.connections} de ${database.max_connections}`}
          />
        ) : null}
      </dl>
      {database ? (
        <p className={styles.hostFoot}>
          Base de datos: {formatBytes(database.size_bytes)}. El tamaño se recalcula una vez por minuto.
        </p>
      ) : null}
    </section>
  );
}

function ServiceTrack({
  service,
  now,
  canEdit,
  busy,
  onRestart,
}: {
  service: ServiceStatusView;
  now: number;
  canEdit: boolean;
  busy: boolean;
  onRestart: (name: ServiceName) => void;
}) {
  const badge = serviceBadge(service);
  const pending = !service.stale && TRANSITIONAL_STATES.has(service.state);
  const resources = service.resources ?? null;
  const measured = Boolean(resources?.available);
  const unsupervised = resources !== null && !resources.supervised;
  const history = resources?.history ?? [];
  const cpuPoints = history.map((point) => [point[0], point[1]] as [number, number]);
  const ramPoints = history.map((point) => [point[0], point[2] / 2 ** 20] as [number, number]);
  const restartBlocked = busy || service.stale || pending || unsupervised;

  return (
    <li className={styles.track} data-stale={service.stale || undefined}>
      <div className={styles.trackIdentity}>
        <h3>{SERVICE_LABELS[service.name] ?? service.name}</h3>
        <StatusBadge status={badge.status} label={badge.label} />
        <p className={styles.trackPurpose}>{SERVICE_PURPOSE[service.name]}</p>
        <p className={styles.trackMeta}>
          {service.pid ? <>PID {service.pid}</> : "Sin proceso"}
          {service.started_at && !service.stale ? <>, activo hace {formatElapsed(service.started_at, now)}</> : null}
        </p>
      </div>

      {measured && !service.stale ? (
        <>
          <div className={styles.trackMetric}>
            <span className={styles.metricLabel}>Procesador</span>
            <span className={styles.metricValue}>{formatPercent(resources?.cpu_percent)}</span>
            <ResourceTrace label="Procesador" points={cpuPoints} format={formatPercent} floor={5} />
          </div>
          <div className={styles.trackMetric}>
            <span className={styles.metricLabel}>Memoria</span>
            <span className={styles.metricValue}>{formatBytes(resources?.rss_bytes)}</span>
            <ResourceTrace
              label="Memoria"
              points={ramPoints}
              format={(value) => formatBytes(value * 2 ** 20)}
              floor={64}
            />
          </div>
          <dl className={styles.trackCounts}>
            <div>
              <dt>Operaciones en curso</dt>
              <dd>{service.in_flight}</dd>
            </div>
            <div>
              <dt>Hilos</dt>
              <dd>{resources?.threads ?? "—"}</dd>
            </div>
            {resources?.handles !== null && resources?.handles !== undefined ? (
              <div>
                <dt>Archivos y conexiones abiertos</dt>
                <dd>{resources.handles.toLocaleString("es")}</dd>
              </div>
            ) : null}
          </dl>
        </>
      ) : (
        <p className={styles.trackMissing}>
          {service.stale
            ? service.heartbeat_at
              ? `Sin latido desde ${formatDateTime(service.heartbeat_at)}. Revise que el proceso esté en ejecución.`
              : "Sin latido registrado. Revise que el proceso esté en ejecución y conectado a la base de datos."
            : resources === null
              ? "Este proceso aún no reporta su consumo. Reinícielo con la versión actual para verlo."
              : "El proceso no pudo medir su consumo. Instale psutil en el entorno del servidor."}
        </p>
      )}

      <div className={styles.trackActions}>
        {canEdit ? (
          <Button
            variant="danger"
            size="sm"
            disabled={restartBlocked}
            onClick={() => onRestart(service.name as ServiceName)}
          >
            {busy ? "Solicitando…" : "Reiniciar"}
          </Button>
        ) : null}
        {pending ? <p>Espera a que terminen sus operaciones en curso.</p> : null}
        {canEdit && unsupervised && !service.stale ? (
          <p>Se inició sin supervisor: un reinicio lo detendría sin volver a levantarlo. Reinícielo en el servidor.</p>
        ) : null}
        {service.last_error ? <p className={styles.trackError}>{service.last_error}</p> : null}
        {service.requested_at ? (
          <p>
            Último reinicio pedido el {formatDateTime(service.requested_at)}
            {service.requested_by ? ` por ${service.requested_by}` : ""}.
          </p>
        ) : null}
      </div>
    </li>
  );
}

export function ServicesPanel({ canEdit }: { canEdit: boolean }) {
  const [restartBusy, setRestartBusy] = useState<ServiceTarget | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [pendingRestart, setPendingRestart] = useState<ServiceTarget | null>(null);
  const [fast, setFast] = useState(false);
  const { data, error, loadedAt, reload } = useResources(fast || restartBusy !== null);
  const now = useNow();

  const services = [...(data?.services ?? [])].sort(
    (a, b) => SERVICE_ORDER.indexOf(a.name) - SERVICE_ORDER.indexOf(b.name),
  );
  const transitional = services.some((service) => !service.stale && TRANSITIONAL_STATES.has(service.state));
  useEffect(() => setFast(transitional), [transitional]);

  const allStale = services.length > 0 && services.every((service) => service.stale);
  const anySupervised = services.some((service) => !service.stale && service.resources?.supervised !== false);

  async function requestRestart(target: ServiceTarget) {
    setRestartBusy(target);
    setFeedback(null);
    const label = target === "all" ? "todos los servicios" : (SERVICE_SENTENCE[target] ?? target);
    try {
      await api<ServiceStatusView[]>("/server-config/restart", {
        method: "POST",
        body: JSON.stringify({ service: target }),
      });
      setFeedback({ tone: "ok", text: `Reinicio solicitado para ${label}. Esperando a que terminen sus operaciones en curso.` });
      await reload();
    } catch (caught) {
      setFeedback({ tone: "error", text: caught instanceof ApiError ? caught.message : "No se pudo solicitar el reinicio." });
    } finally {
      setRestartBusy(null);
    }
  }

  const restartLabel =
    pendingRestart === null ? "" : pendingRestart === "all" ? "todos los servicios" : (SERVICE_SENTENCE[pendingRestart] ?? pendingRestart);
  const age = loadedAt === null ? null : Math.max(0, Math.round((now - loadedAt) / 1000));

  return (
    <div className={styles.panel}>
      <div className={styles.panelHead}>
        <p>
          Cada servicio mide su propio consumo cada 10 segundos y lo guarda junto a su estado, así que consultarlo aquí no
          agrega carga al servidor. Esta vista se actualiza sola mientras la tiene abierta.
        </p>
        <span className={styles.freshness} aria-live="polite">
          {age === null ? "Cargando…" : error ? "Sin conexión; mostrando los últimos datos" : `Actualizado hace ${age} s`}
        </span>
      </div>

      {feedback ? feedback.tone === "ok" ? <Alert tone="ok">{feedback.text}</Alert> : <Alert>{feedback.text}</Alert> : null}
      {error && !data ? (
        <Alert>
          No se pudo cargar el estado de los servicios: {error.message}{" "}
          <Button variant="ghost" size="sm" onClick={reload}>
            Reintentar
          </Button>
        </Alert>
      ) : null}
      {!data && !error ? <Spinner /> : null}

      {allStale ? (
        <Alert tone="warn">
          Ningún servicio está reportando su estado. Revise en el servidor que estén en ejecución y conectados a la base de
          datos.
        </Alert>
      ) : null}

      {data?.hosts.map((host) => <HostSummary key={host.hostname} host={host} database={data.database} />)}

      {data && data.services.length === 0 ? (
        <EmptyState>No hay servicios registrados. Aplique las migraciones pendientes.</EmptyState>
      ) : null}

      {services.length > 0 ? (
        <ul className={styles.tracks} aria-label="Servicios">
          {services.map((service) => (
            <ServiceTrack
              key={service.name}
              service={service}
              now={now}
              canEdit={canEdit}
              busy={restartBusy === service.name || restartBusy === "all"}
              onRestart={(name) => setPendingRestart(name)}
            />
          ))}
        </ul>
      ) : null}

      {canEdit && services.length > 0 ? (
        <div className={styles.restartAll}>
          <Button variant="danger" disabled={restartBusy !== null || allStale || !anySupervised} onClick={() => setPendingRestart("all")}>
            {restartBusy === "all" ? "Solicitando…" : "Reiniciar todos los servicios"}
          </Button>
          <p>
            Para fallas críticas. Cada proceso termina lo que tiene en curso antes de salir; si no termina en 5 minutos, el
            reinicio se cancela. Mientras tanto, las escrituras y WITSML responden 503. Pide confirmar su identidad y queda
            en auditoría.
          </p>
        </div>
      ) : null}

      {pendingRestart !== null ? (
        <ConfirmDialog
          title={pendingRestart === "all" ? "Reiniciar todos los servicios" : `Reiniciar ${SERVICE_LABELS[pendingRestart] ?? ""}`}
          description={
            `Se reiniciará ${restartLabel}. Cada proceso termina sus operaciones en curso antes de salir ` +
            "(hasta 5 minutos). Mientras tanto, la API rechaza solicitudes nuevas de escritura y WMLS con 503." +
            (pendingRestart === "all" ? " Los procesos iniciados sin supervisor no se reinician." : "")
          }
          confirmLabel="Reiniciar"
          tone="danger"
          busy={restartBusy !== null}
          onConfirm={() => {
            const target = pendingRestart;
            setPendingRestart(null);
            requestRestart(target);
          }}
          onCancel={() => setPendingRestart(null)}
        />
      ) : null}
    </div>
  );
}
