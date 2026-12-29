import { useSearchParams } from "react-router";
import { Link } from "@/components/navigation";
import { Alert, Button, Card, PageHeader, StatusBadge } from "@/components/ui";
import { Section } from "@/components/dashboard";
import { type AuditPage, type DependencyHealth, type ServerConfigView, type SessionView } from "@/lib/api";
import { formatDateTime, relativeTime } from "@/lib/format";
import { useApiQuery } from "@/lib/hooks";
import { healthLabel } from "@/lib/labels";
import { can } from "@/lib/permissions";
import styles from "../dashboard.module.css";
import views from "../views.module.css";
import { describeEvent } from "../audit/auditLabels";

/** Nombre y propósito de cada dependencia que reporta /health/dependencies. */
const DEPENDENCIES: Record<string, { label: string; text: string }> = {
  wmls: { label: "API WITSML", text: "Atiende a las cuentas de servicio por SOAP." },
  admin_api: { label: "API administrativa", text: "Atiende a este panel." },
  postgresql: { label: "Base de datos", text: "Guarda objetos, cuentas y auditoría." },
  mail: { label: "Correo", text: "Envía invitaciones y recuperación de contraseña." },
};

function dependencyDetail(name: string, detail: Record<string, unknown>): string | null {
  if (name === "mail" && typeof detail.pending === "number") {
    if (detail.pending === 0) return "Sin correos en cola.";
    return detail.status === "degraded"
      ? `${detail.pending} en cola desde hace más de 10 minutos.`
      : `${detail.pending} ${detail.pending === 1 ? "correo" : "correos"} en cola.`;
  }
  if (typeof detail.error === "string") return `Falla: ${detail.error}.`;
  return null;
}

function overallText(status: string | undefined): string {
  if (status === "available") return "Todo funciona";
  if (status === "degraded") return "Hay fallas en algunos servicios";
  if (status === "unavailable") return "Hay servicios sin respuesta";
  return "Consultando…";
}

export default function OverviewPage() {
  const profile = useApiQuery<SessionView>("/profile");
  const [params, setParams] = useSearchParams();
  // Llega desde Shell al redirigir; quien sí tiene el permiso no ve el aviso.
  const deniedUsers =
    params.get("denied") === "admin-users" && profile.data !== null && !can(profile.data, "admin.identities.write");
  const config = useApiQuery<ServerConfigView>("/server-config");
  // La salud exige admin.health.read; sin él no se pide ni se muestra.
  const canHealth = can(profile.data, "admin.health.read");
  const canConfig = can(profile.data, "admin.config.write");
  const health = useApiQuery<DependencyHealth>(canHealth ? "/health/dependencies" : null);

  const canAudit = can(profile.data, "admin.audit.read");
  // Rechazos y errores recientes: dos consultas pequeñas, porque el filtro admite un solo resultado.
  const denied = useApiQuery<AuditPage>(canAudit ? "/audit-events?result=denied&limit=5" : null);
  const failed = useApiQuery<AuditPage>(canAudit ? "/audit-events?result=error&limit=5" : null);
  const problems = [...(denied.data?.items ?? []), ...(failed.data?.items ?? [])]
    .sort((a, b) => b.id - a.id)
    .slice(0, 5);

  const user = profile.data?.user;

  return (
    <div className={styles.stack}>
      <PageHeader
        title={user ? `Hola, ${user.display_name}` : "Resumen"}
        description="Estado del DataStore y lo último que pide atención."
      />

      {deniedUsers ? (
        <Alert tone="warn">
          No tiene permiso para ver Usuarios.{" "}
          <Button variant="ghost" size="sm" onClick={() => setParams({}, { replace: true })}>
            Cerrar aviso
          </Button>
        </Alert>
      ) : null}

      {config.error ? <Alert>{config.error.message}</Alert> : null}

      {canHealth ? (
        <Card>
          <Section
            title={health.error ? "No disponible" : overallText(health.data?.status)}
            description={
              health.error
                ? undefined
                : health.data
                  ? "Comprobación en vivo de cada parte del servicio."
                  : "Comprobando cada parte del servicio…"
            }
            actions={
              <Button size="sm" variant="ghost" onClick={health.reload} disabled={health.loading}>
                {health.loading ? "Comprobando…" : "Comprobar de nuevo"}
              </Button>
            }
          >
            {health.error ? (
              <Alert tone="warn">{health.error.message}</Alert>
            ) : (
              <ul className={views.statusList}>
                {Object.entries(health.data?.dependencies ?? {}).map(([name, detail]) => {
                  const info = DEPENDENCIES[name] ?? { label: name, text: "" };
                  const state = healthLabel(String(detail.status ?? ""));
                  const extra = dependencyDetail(name, detail);
                  return (
                    <li key={name} data-tone={state.tone}>
                      <div>
                        <strong>{info.label}</strong>
                        <span>{extra ?? info.text}</span>
                      </div>
                      <StatusBadge status={state.tone} label={state.label} />
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>
        </Card>
      ) : null}

      <div className={views.twoColumns}>
        <Card>
          <Section title="Este servidor">
            {config.data ? (
              <dl className={styles.detailsGrid}>
                <dt>Servicio</dt>
                <dd>{config.data.product_name}</dd>
                <dt>Versión</dt>
                <dd>
                  {config.data.version} · WITSML {config.data.schema_version}
                </dd>
                <dt>Borrado en cascada</dt>
                <dd>
                  {config.data.cascaded_delete ? "Disponible para las cuentas que tengan el permiso" : "No disponible"}
                </dd>
                <dt>Configuración</dt>
                <dd>
                  {config.data.setup_completed ? "Completa" : "Pendiente"}
                  {config.data.updated_at ? `, último cambio ${formatDateTime(config.data.updated_at)}` : ""}
                </dd>
              </dl>
            ) : (
              <p className={styles.muted}>{config.loading ? "Consultando…" : "No disponible."}</p>
            )}
          </Section>
        </Card>

        <Card>
          <Section
            title="Contacto público"
            description="Lo que ven los clientes WITSML en GetCap."
            actions={
              canConfig ? (
                <Link className={views.textLink} href="/admin/server-configuration">
                  Editar
                </Link>
              ) : null
            }
          >
            {config.data ? (
              <dl className={styles.detailsGrid}>
                <dt>Nombre</dt>
                <dd>{config.data.contact_name || "—"}</dd>
                <dt>Correo</dt>
                <dd>{config.data.contact_email || "—"}</dd>
                <dt>Teléfono</dt>
                <dd>{config.data.contact_phone || "—"}</dd>
              </dl>
            ) : (
              <p className={styles.muted}>{config.loading ? "Consultando…" : "No disponible."}</p>
            )}
          </Section>
        </Card>
      </div>

      {canAudit ? (
        <Card>
          <Section
            title="Rechazos y errores recientes"
            description="Operaciones que el servidor negó o no pudo completar."
            actions={
              <Link className={views.textLink} href="/admin/audit?result=denied">
                Ver en auditoría
              </Link>
            }
          >
            {denied.error || failed.error ? (
              <Alert tone="warn">{(denied.error ?? failed.error)?.message}</Alert>
            ) : !denied.data || !failed.data ? (
              <p className={styles.muted}>Consultando…</p>
            ) : problems.length === 0 ? (
              <p className={styles.muted}>Ninguno. Todas las operaciones registradas se completaron.</p>
            ) : (
              <ul className={views.problemList}>
                {problems.map((event) => (
                  <li key={event.id} data-result={event.result}>
                    <StatusBadge
                      status={event.result === "error" ? "danger" : "warn"}
                      label={event.result === "error" ? "Error" : "Denegado"}
                    />
                    <span className={views.problemText}>{describeEvent(event)}</span>
                    <time
                      className={views.problemTime}
                      dateTime={event.occurred_at}
                      title={formatDateTime(event.occurred_at)}
                    >
                      {relativeTime(event.occurred_at)}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </Card>
      ) : null}
    </div>
  );
}
