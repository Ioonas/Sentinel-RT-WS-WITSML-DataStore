import { useEffect, useState, type FormEvent, type KeyboardEvent } from "react";
import { useSearchParams } from "react-router";
import { Alert, Button, Card, EmptyState, Field, Input, PageHeader, Spinner, StatusBadge } from "@/components/ui";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { QueryEmptyRow, Section } from "@/components/dashboard";
import {
  ApiError,
  api,
  type MailOutboxPage,
  type MailOutboxView,
  type ServerConfigView,
  type ServiceStatusView,
  type SessionView,
} from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useApiQuery } from "@/lib/hooks";
import styles from "../dashboard.module.css";
import views from "../views.module.css";

// Cada área se muestra en su pestaña; la elegida queda en la URL (?tab=).
const TABS = [
  { id: "general", label: "General" },
  { id: "witsml", label: "API WITSML" },
  { id: "correo", label: "Correo" },
  { id: "servicios", label: "Servicios" },
] as const;
type TabId = (typeof TABS)[number]["id"];

type ServiceName = "witsml" | "admin" | "mail-worker";
type ServiceTarget = ServiceName | "all";
type Feedback = { tone: "ok" | "error"; text: string } | null;

// Nombre de cada servicio en tarjetas y en mensajes, y orden en que se muestran.
const SERVICE_LABELS: Record<string, string> = {
  witsml: "API WITSML",
  admin: "API administrativa",
  "mail-worker": "Worker de correo",
};
const SERVICE_ORDER: string[] = ["witsml", "admin", "mail-worker"];

// Frases para mensajes: "la API WITSML", "el worker de correo".
const SERVICE_SENTENCE: Record<string, string> = {
  witsml: "la API WITSML",
  admin: "la API administrativa",
  "mail-worker": "el worker de correo",
};

const TRANSITIONAL_STATES = new Set(["draining", "restarting"]);

function Notice({ feedback }: { feedback: Feedback }) {
  if (!feedback) return null;
  return feedback.tone === "ok" ? <Alert tone="ok">{feedback.text}</Alert> : <Alert>{feedback.text}</Alert>;
}

function errorText(caught: unknown, fallback: string) {
  return caught instanceof ApiError ? caught.message : fallback;
}

/** Estado visible de un proceso: sin latido se trata como sin respuesta. */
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

function ServiceRow({
  service,
  canEdit,
  busy,
  onRestart,
}: {
  service: ServiceStatusView;
  canEdit: boolean;
  busy: boolean;
  onRestart: (name: ServiceName) => void;
}) {
  const badge = serviceBadge(service);
  const pending = !service.stale && TRANSITIONAL_STATES.has(service.state);
  return (
    <Card>
      <Section title={SERVICE_LABELS[service.name] ?? service.name}>
        <dl className={styles.detailsGrid}>
          <dt>Estado</dt>
          <dd>
            <StatusBadge status={badge.status} label={badge.label} />
          </dd>
          <dt>Operaciones en curso</dt>
          <dd>{service.in_flight}</dd>
          <dt>Proceso (PID)</dt>
          <dd>{service.pid ?? "—"}</dd>
          <dt>Último latido</dt>
          <dd>{formatDateTime(service.heartbeat_at)}</dd>
          <dt>Último reinicio</dt>
          <dd>
            {service.requested_at ? `${formatDateTime(service.requested_at)} por ${service.requested_by ?? "—"}` : "—"}
          </dd>
          {service.last_error ? (
            <>
              <dt>Último aviso</dt>
              <dd>{service.last_error}</dd>
            </>
          ) : null}
        </dl>
        {pending ? (
          <p className={styles.faint}>Espera a que terminen las operaciones en curso. Se actualiza sola.</p>
        ) : null}
        {canEdit ? (
          <div className={styles.actions}>
            <Button
              variant="danger"
              size="sm"
              disabled={busy || service.stale || pending}
              onClick={() => onRestart(service.name as ServiceName)}
            >
              {busy ? "Solicitando…" : "Reiniciar"}
            </Button>
          </div>
        ) : null}
      </Section>
    </Card>
  );
}

export default function ServerConfigurationPage() {
  const { data, error, loading, reload } = useApiQuery<ServerConfigView>("/server-config");
  const session = useApiQuery<SessionView>("/profile");
  // Solo el superadministrador cambia la configuración; el resto ve los valores.
  const canEdit = Boolean(session.data?.is_superadmin);

  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  const tab: TabId = TABS.some((item) => item.id === requested) ? (requested as TabId) : "general";

  function selectTab(next: TabId) {
    setParams(
      (current) => {
        const updated = new URLSearchParams(current);
        if (next === "general") updated.delete("tab");
        else updated.set("tab", next);
        return updated;
      },
      { replace: true },
    );
  }

  // Flechas izquierda y derecha recorren las pestañas (patrón ARIA de tabs).
  function onTabKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const index = TABS.findIndex((item) => item.id === tab);
    const next = TABS[(index + (event.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
    selectTab(next.id);
    window.requestAnimationFrame(() => document.getElementById(`tab-${next.id}`)?.focus());
  }

  // General: contacto público.
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [contactBusy, setContactBusy] = useState(false);
  const [contactFeedback, setContactFeedback] = useState<Feedback>(null);

  // WITSML: identidad y límites operativos.
  const [serviceName, setServiceName] = useState("");
  const [serviceDescription, setServiceDescription] = useState("");
  const [serviceBusy, setServiceBusy] = useState(false);
  const [serviceFeedback, setServiceFeedback] = useState<Feedback>(null);
  const [limits, setLimits] = useState({ nodes: "", points: "", growing: "", change: "", latest: "" });
  const [limitsBusy, setLimitsBusy] = useState(false);
  const [limitsFeedback, setLimitsFeedback] = useState<Feedback>(null);

  // Correo: remitente, reintentos y correos fallidos.
  const [mailFrom, setMailFrom] = useState("");
  const [mailAttempts, setMailAttempts] = useState("");
  const [mailBackoff, setMailBackoff] = useState("");
  const [mailBusy, setMailBusy] = useState(false);
  const [mailFeedback, setMailFeedback] = useState<Feedback>(null);
  const failed = useApiQuery<MailOutboxPage>("/mail-outbox?status=failed&limit=50");
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retryFeedback, setRetryFeedback] = useState<Feedback>(null);

  // Servicios: estado de cada proceso y reinicio independiente.
  const services = useApiQuery<ServiceStatusView[]>("/server-config/services");
  const reloadServices = services.reload;
  const [restartBusy, setRestartBusy] = useState<ServiceTarget | null>(null);
  const [restartFeedback, setRestartFeedback] = useState<Feedback>(null);
  const [pendingRestart, setPendingRestart] = useState<ServiceTarget | null>(null);

  const transitional = (services.data ?? []).some(
    (service) => !service.stale && TRANSITIONAL_STATES.has(service.state),
  );

  // Mientras un servicio drena o reinicia, el estado se refresca solo.
  useEffect(() => {
    if (!transitional && restartBusy === null) return;
    const id = window.setInterval(() => reloadServices(), 5000);
    return () => window.clearInterval(id);
  }, [transitional, restartBusy, reloadServices]);

  useEffect(() => {
    if (!data) return;
    setEmail(data.contact_email);
    setPhone(data.contact_phone);
    setServiceName(data.contact_name);
    setServiceDescription(data.description);
    setLimits({
      nodes: String(data.max_data_nodes),
      points: String(data.max_data_points),
      growing: String(data.growing_timeout_seconds),
      change: String(data.change_detection_seconds),
      latest: String(data.max_request_latest_values),
    });
    setMailFrom(data.mail_from);
    setMailAttempts(String(data.mail_max_attempts));
    setMailBackoff(String(data.mail_backoff_base_seconds));
  }, [data]);

  async function submitContact(event: FormEvent) {
    event.preventDefault();
    setContactBusy(true);
    setContactFeedback(null);
    try {
      await api<ServerConfigView>("/server-config/contact", {
        method: "PUT",
        body: JSON.stringify({ contact_email: email, contact_phone: phone }),
      });
      setContactFeedback({ tone: "ok", text: "Contacto público actualizado. GetCap reflejará el cambio." });
      reload();
    } catch (caught) {
      setContactFeedback({ tone: "error", text: errorText(caught, "No se pudo guardar el contacto.") });
    } finally {
      setContactBusy(false);
    }
  }

  async function submitServiceInfo(event: FormEvent) {
    event.preventDefault();
    setServiceBusy(true);
    setServiceFeedback(null);
    try {
      await api<ServerConfigView>("/server-config/service-info", {
        method: "PUT",
        body: JSON.stringify({ name: serviceName, description: serviceDescription }),
      });
      setServiceFeedback({ tone: "ok", text: "Nombre y descripción actualizados. GetCap reflejará el cambio." });
      reload();
    } catch (caught) {
      setServiceFeedback({ tone: "error", text: errorText(caught, "No se pudo guardar la identidad.") });
    } finally {
      setServiceBusy(false);
    }
  }

  async function submitLimits(event: FormEvent) {
    event.preventDefault();
    setLimitsBusy(true);
    setLimitsFeedback(null);
    try {
      await api<ServerConfigView>("/server-config/limits", {
        method: "PUT",
        body: JSON.stringify({
          max_data_nodes: Number(limits.nodes),
          max_data_points: Number(limits.points),
          growing_timeout_seconds: Number(limits.growing),
          change_detection_seconds: Number(limits.change),
          max_request_latest_values: Number(limits.latest),
        }),
      });
      setLimitsFeedback({ tone: "ok", text: "Límites operativos actualizados. Aplican a las siguientes solicitudes." });
      reload();
    } catch (caught) {
      setLimitsFeedback({ tone: "error", text: errorText(caught, "No se pudieron guardar los límites.") });
    } finally {
      setLimitsBusy(false);
    }
  }

  async function submitMail(event: FormEvent) {
    event.preventDefault();
    setMailBusy(true);
    setMailFeedback(null);
    try {
      await api<ServerConfigView>("/server-config/mail", {
        method: "PUT",
        body: JSON.stringify({
          mail_from: mailFrom.trim(),
          mail_max_attempts: Number(mailAttempts),
          mail_backoff_base_seconds: Number(mailBackoff),
        }),
      });
      setMailFeedback({
        tone: "ok",
        text: "Configuración de correo actualizada. El worker la usa desde el siguiente envío.",
      });
      reload();
    } catch (caught) {
      setMailFeedback({ tone: "error", text: errorText(caught, "No se pudo guardar la configuración de correo.") });
    } finally {
      setMailBusy(false);
    }
  }

  async function retryMail(job: MailOutboxView) {
    setRetryingId(job.id);
    setRetryFeedback(null);
    try {
      await api<MailOutboxView>(`/mail-outbox/${job.id}/retry`, { method: "POST" });
      setRetryFeedback({
        tone: "ok",
        text: `Correo a ${job.recipient} vuelto a la cola. Se enviará en el próximo ciclo del worker.`,
      });
      failed.reload();
      reload();
    } catch (caught) {
      setRetryFeedback({ tone: "error", text: errorText(caught, "No se pudo reintentar el correo.") });
    } finally {
      setRetryingId(null);
    }
  }

  async function requestRestart(target: ServiceTarget) {
    setRestartBusy(target);
    setRestartFeedback(null);
    const label = target === "all" ? "todos los servicios" : (SERVICE_SENTENCE[target] ?? target);
    try {
      await api<ServiceStatusView[]>("/server-config/restart", {
        method: "POST",
        body: JSON.stringify({ service: target }),
      });
      setRestartFeedback({
        tone: "ok",
        text: `Reinicio solicitado para ${label}. Esperando a que terminen sus operaciones en curso.`,
      });
      reloadServices();
    } catch (caught) {
      setRestartFeedback({ tone: "error", text: errorText(caught, "No se pudo solicitar el reinicio.") });
    } finally {
      setRestartBusy(null);
    }
  }

  const restartLabel =
    pendingRestart === null
      ? ""
      : pendingRestart === "all"
        ? "todos los servicios"
        : (SERVICE_SENTENCE[pendingRestart] ?? pendingRestart);

  const sortedServices = [...(services.data ?? [])].sort(
    (a, b) => SERVICE_ORDER.indexOf(a.name) - SERVICE_ORDER.indexOf(b.name),
  );
  const noSupervisor = sortedServices.length > 0 && sortedServices.every((service) => service.stale);

  return (
    <div className={styles.stack}>
      <PageHeader
        title="Configuración"
        description="Lo que el servidor publica y cómo se comporta. Cada cambio queda en auditoría."
        actions={
          data && !data.setup_completed ? <StatusBadge status="warn" label="Primer arranque pendiente" /> : undefined
        }
      />

      {error ? <Alert>{error.message}</Alert> : null}
      {loading && !data ? <Spinner /> : null}
      {session.data && !canEdit ? (
        <Alert tone="info">Está viendo los valores en modo lectura: solo un superadministrador puede cambiarlos.</Alert>
      ) : null}

      <div className={views.tabs} role="tablist" aria-label="Áreas de configuración" onKeyDown={onTabKey}>
        {TABS.map((item) => (
          <button
            key={item.id}
            id={`tab-${item.id}`}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            aria-controls={`panel-${item.id}`}
            tabIndex={tab === item.id ? 0 : -1}
            onClick={() => selectTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {data && tab === "general" ? (
        <section id="panel-general" role="tabpanel" aria-labelledby="tab-general" className={views.tabPanel}>
          <div className={views.twoColumns}>
            <Card>
              <Section title="Contacto público" description="Correo y teléfono que los clientes ven en GetCap.">
                <form onSubmit={submitContact}>
                  <fieldset className={styles.plain} disabled={!canEdit || contactBusy}>
                    <div className={views.formBlock}>
                      <Field label="Correo de contacto" htmlFor="contact-email">
                        <Input
                          id="contact-email"
                          type="email"
                          required
                          value={email}
                          onChange={(event) => setEmail(event.target.value)}
                        />
                      </Field>
                      <Field label="Teléfono de contacto" htmlFor="contact-phone">
                        <Input
                          id="contact-phone"
                          required
                          minLength={6}
                          maxLength={32}
                          value={phone}
                          onChange={(event) => setPhone(event.target.value)}
                        />
                      </Field>
                      <Notice feedback={contactFeedback} />
                      {canEdit ? (
                        <div className={views.formFooter}>
                          <Button type="submit" variant="primary" disabled={contactBusy}>
                            {contactBusy ? "Guardando…" : "Guardar contacto"}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  </fieldset>
                </form>
              </Section>
            </Card>

            <Card>
              <Section title="Nombre del servicio" description="Cómo se presenta el servidor en GetCap.">
                <form onSubmit={submitServiceInfo}>
                  <fieldset className={styles.plain} disabled={!canEdit || serviceBusy}>
                    <div className={views.formBlock}>
                      <Field label="Nombre" htmlFor="service-name" hint="Entre 3 y 255 caracteres.">
                        <Input
                          id="service-name"
                          required
                          minLength={3}
                          maxLength={255}
                          value={serviceName}
                          onChange={(event) => setServiceName(event.target.value)}
                        />
                      </Field>
                      <Field label="Descripción" htmlFor="service-description" hint="Hasta 512 caracteres.">
                        <Input
                          id="service-description"
                          required
                          maxLength={512}
                          value={serviceDescription}
                          onChange={(event) => setServiceDescription(event.target.value)}
                        />
                      </Field>
                      <Notice feedback={serviceFeedback} />
                      {canEdit ? (
                        <div className={views.formFooter}>
                          <Button type="submit" variant="primary" disabled={serviceBusy}>
                            {serviceBusy ? "Guardando…" : "Guardar nombre"}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  </fieldset>
                </form>
              </Section>
            </Card>
          </div>

          <Card>
            <Section title="Datos del servidor">
              <dl className={styles.detailsGrid}>
                <dt>Producto</dt>
                <dd>
                  {data.product_name} {data.version}
                </dd>
                <dt>Proveedor</dt>
                <dd>{data.vendor}</dd>
                <dt>Esquema WITSML</dt>
                <dd>{data.schema_version}</dd>
                <dt>API administrativa</dt>
                <dd>
                  Versión {data.api_version}, en <code>/admin-api/v1</code>. Sesión en la cookie{" "}
                  <code>sentinel_session</code>, protegida con token CSRF.
                </dd>
                <dt>Bloqueo de acceso</dt>
                <dd>
                  Tras varios intentos fallidos, la cuenta se bloquea por un tiempo. Se desbloquea desde Usuarios o
                  Cuentas de servicio.
                </dd>
                <dt>Último cambio</dt>
                <dd>
                  {formatDateTime(data.updated_at)}
                  {data.updated_by ? `, por ${data.updated_by}` : ""}
                </dd>
              </dl>
            </Section>
          </Card>
        </section>
      ) : null}

      {data && tab === "witsml" ? (
        <section id="panel-witsml" role="tabpanel" aria-labelledby="tab-witsml" className={views.tabPanel}>
          <Card>
            <Section title="Capacidades publicadas" description="Lo que GetCap anuncia a los clientes WITSML.">
              <dl className={styles.detailsGrid}>
                <dt>Borrado en cascada</dt>
                <dd>
                  {data.cascaded_delete
                    ? "Publicado. Solo lo usan las cuentas de servicio creadas con ese permiso."
                    : "No publicado."}
                </dd>
                <dt>Conversión de unidades</dt>
                <dd>
                  {data.support_uom_conversion
                    ? "Soportada."
                    : "No soportada: los datos se devuelven en su unidad original."}
                </dd>
              </dl>
            </Section>
          </Card>

          <Card>
            <Section
              title="Límites operativos"
              description="Se aplican a las solicitudes siguientes, sin reiniciar. Los dos primeros se publican en GetCap."
            >
              {canEdit ? (
                <form onSubmit={submitLimits}>
                  <fieldset className={styles.plain} disabled={limitsBusy}>
                    <div className={views.formBlock}>
                      <div className={views.formGrid}>
                        <Field
                          label="Máximo de nodos de datos"
                          htmlFor="limit-nodes"
                          hint="maxDataNodes: filas por respuesta."
                        >
                          <Input
                            id="limit-nodes"
                            type="number"
                            min={1}
                            max={2147483647}
                            required
                            value={limits.nodes}
                            onChange={(event) => setLimits({ ...limits, nodes: event.target.value })}
                          />
                        </Field>
                        <Field
                          label="Máximo de puntos de datos"
                          htmlFor="limit-points"
                          hint="maxDataPoints: filas × curvas por respuesta."
                        >
                          <Input
                            id="limit-points"
                            type="number"
                            min={1}
                            max={2147483647}
                            required
                            value={limits.points}
                            onChange={(event) => setLimits({ ...limits, points: event.target.value })}
                          />
                        </Field>
                        <Field
                          label="Cierre de objetos en crecimiento (s)"
                          htmlFor="limit-growing"
                          hint="Sin datos nuevos en este tiempo, el objeto deja de crecer."
                        >
                          <Input
                            id="limit-growing"
                            type="number"
                            min={1}
                            max={2147483647}
                            required
                            value={limits.growing}
                            onChange={(event) => setLimits({ ...limits, growing: event.target.value })}
                          />
                        </Field>
                        <Field
                          label="Detección de cambios (s)"
                          htmlFor="limit-change"
                          hint="Cada cuánto se registran cambios en ChangeLog."
                        >
                          <Input
                            id="limit-change"
                            type="number"
                            min={1}
                            max={2147483647}
                            required
                            value={limits.change}
                            onChange={(event) => setLimits({ ...limits, change: event.target.value })}
                          />
                        </Field>
                        <Field
                          label="Valores recientes por solicitud"
                          htmlFor="limit-latest"
                          hint="Tope de requestLatestValues."
                        >
                          <Input
                            id="limit-latest"
                            type="number"
                            min={1}
                            max={2147483647}
                            required
                            value={limits.latest}
                            onChange={(event) => setLimits({ ...limits, latest: event.target.value })}
                          />
                        </Field>
                      </div>
                      <Notice feedback={limitsFeedback} />
                      <div className={views.formFooter}>
                        <Button type="submit" variant="primary" disabled={limitsBusy}>
                          {limitsBusy ? "Guardando…" : "Guardar límites"}
                        </Button>
                      </div>
                    </div>
                  </fieldset>
                </form>
              ) : (
                <dl className={styles.detailsGrid}>
                  <dt>Máximo de nodos de datos</dt>
                  <dd>{data.max_data_nodes.toLocaleString("es")}</dd>
                  <dt>Máximo de puntos de datos</dt>
                  <dd>{data.max_data_points.toLocaleString("es")}</dd>
                  <dt>Cierre de objetos en crecimiento</dt>
                  <dd>{data.growing_timeout_seconds.toLocaleString("es")} s</dd>
                  <dt>Detección de cambios</dt>
                  <dd>{data.change_detection_seconds.toLocaleString("es")} s</dd>
                  <dt>Valores recientes por solicitud</dt>
                  <dd>{data.max_request_latest_values.toLocaleString("es")}</dd>
                </dl>
              )}
            </Section>
          </Card>
        </section>
      ) : null}

      {data && tab === "correo" ? (
        <section id="panel-correo" role="tabpanel" aria-labelledby="tab-correo" className={views.tabPanel}>
          <Card>
            <Section
              title="Remitente y reintentos"
              description="El servidor, el puerto y las credenciales SMTP vienen del entorno y no se muestran aquí."
            >
              <form onSubmit={submitMail}>
                <fieldset className={styles.plain} disabled={!canEdit || mailBusy}>
                  <div className={views.formBlock}>
                    <div className={views.formGrid}>
                      <Field label="Remitente" htmlFor="mail-from" hint="Vacío: usa SENTINEL_SMTP_FROM del entorno.">
                        <Input
                          id="mail-from"
                          type="email"
                          maxLength={255}
                          value={mailFrom}
                          onChange={(event) => setMailFrom(event.target.value)}
                        />
                      </Field>
                      <Field label="Intentos por correo" htmlFor="mail-attempts" hint="Entre 1 y 50.">
                        <Input
                          id="mail-attempts"
                          type="number"
                          min={1}
                          max={50}
                          required
                          value={mailAttempts}
                          onChange={(event) => setMailAttempts(event.target.value)}
                        />
                      </Field>
                      <Field
                        label="Espera inicial entre intentos (s)"
                        htmlFor="mail-backoff"
                        hint="Se duplica en cada intento, hasta 1 hora."
                      >
                        <Input
                          id="mail-backoff"
                          type="number"
                          min={1}
                          max={3600}
                          required
                          value={mailBackoff}
                          onChange={(event) => setMailBackoff(event.target.value)}
                        />
                      </Field>
                    </div>
                    <Notice feedback={mailFeedback} />
                    {canEdit ? (
                      <div className={views.formFooter}>
                        <Button type="submit" variant="primary" disabled={mailBusy}>
                          {mailBusy ? "Guardando…" : "Guardar correo"}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                </fieldset>
              </form>
            </Section>
          </Card>

          <Card>
            <Section
              title="Correos fallidos"
              description="Agotaron sus intentos. Al reintentar vuelven a la cola."
              actions={
                <Button size="sm" variant="ghost" onClick={failed.reload} disabled={failed.loading}>
                  Actualizar
                </Button>
              }
            >
              <Notice feedback={retryFeedback} />
              <div className={styles.tableWrap}>
                <table className={[styles.table, views.fixedTable].join(" ")}>
                  <colgroup>
                    <col style={{ width: "34%" }} />
                    <col style={{ width: "40%" }} />
                    <col style={{ width: "26%" }} />
                    <col style={{ width: "128px" }} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col">Correo</th>
                      <th scope="col">Último error</th>
                      <th scope="col">Creado</th>
                      <th scope="col">
                        <span className={styles.faint}>Acción</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {failed.data && failed.data.items.length > 0 ? (
                      failed.data.items.map((job) => (
                        <tr key={job.id}>
                          <td>
                            <span className={views.cellTitle} title={job.recipient}>
                              {job.recipient}
                            </span>
                            <span className={views.cellSub} title={job.subject}>
                              {job.subject}
                            </span>
                          </td>
                          <td data-label="Último error">
                            <span className={views.cellText} title={job.last_error ?? undefined}>
                              {job.last_error ?? "—"}
                            </span>
                            <span className={views.cellSub}>
                              {job.attempts} {job.attempts === 1 ? "intento" : "intentos"}
                            </span>
                          </td>
                          <td data-label="Creado" className={views.cellText}>{formatDateTime(job.created_at)}</td>
                          <td className={views.actionsCell}>
                            <Button size="sm" disabled={retryingId !== null || !canEdit} onClick={() => retryMail(job)}>
                              {retryingId === job.id ? "Reintentando…" : "Reintentar"}
                            </Button>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <QueryEmptyRow
                        colSpan={4}
                        query={failed}
                        empty="No hay correos fallidos."
                        onRetry={failed.reload}
                      />
                    )}
                  </tbody>
                </table>
              </div>
            </Section>
          </Card>
        </section>
      ) : null}

      {data && tab === "servicios" ? (
        <section id="panel-servicios" role="tabpanel" aria-labelledby="tab-servicios" className={views.tabPanel}>
          <p className={styles.muted}>
            Para fallas críticas. Cada proceso termina lo que tiene en curso antes de salir; si no termina a tiempo, el
            reinicio se cancela. Durante la espera, las escrituras y WITSML responden 503.
          </p>
          {noSupervisor ? (
            <Alert tone="warn">
              Ningún proceso está reportando su estado. El reinicio desde aquí necesita que los servicios corran bajo el
              supervisor (deploy/supervisor); si los inició a mano, reinícielos de la misma forma.
            </Alert>
          ) : null}
          <Notice feedback={restartFeedback} />

          {services.loading && !services.data ? <Spinner /> : null}
          {services.error && !services.data ? (
            <Alert>
              No se pudo cargar el estado de los servicios.{" "}
              <Button variant="ghost" size="sm" onClick={reloadServices}>
                Reintentar
              </Button>
            </Alert>
          ) : null}
          {services.data && services.data.length === 0 ? (
            <EmptyState>No hay servicios registrados. Aplique las migraciones pendientes.</EmptyState>
          ) : null}

          <div className={styles.grid}>
            {sortedServices.map((service) => (
              <ServiceRow
                key={service.name}
                service={service}
                canEdit={canEdit}
                busy={restartBusy === service.name || restartBusy === "all"}
                onRestart={(name) => setPendingRestart(name)}
              />
            ))}
          </div>

          {canEdit ? (
            <div className={views.formFooter}>
              <Button
                variant="danger"
                disabled={restartBusy !== null || noSupervisor}
                onClick={() => setPendingRestart("all")}
              >
                {restartBusy === "all" ? "Solicitando…" : "Reiniciar todos los servicios"}
              </Button>
              <span className={styles.faint}>Pide confirmar su identidad y queda en auditoría.</span>
            </div>
          ) : null}
        </section>
      ) : null}

      {pendingRestart !== null ? (
        <ConfirmDialog
          title={
            pendingRestart === "all"
              ? "Reiniciar todos los servicios"
              : `Reiniciar ${SERVICE_LABELS[pendingRestart] ?? ""}`
          }
          description={
            `Se reiniciará ${restartLabel}. Cada proceso termina sus operaciones en curso antes de salir ` +
            "(hasta 5 minutos). Mientras tanto, la API rechaza solicitudes nuevas de escritura y WMLS con 503."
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
