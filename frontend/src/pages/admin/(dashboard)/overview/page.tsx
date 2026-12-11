import { Link } from "@/components/navigation";
import { Alert, Button, Card, PageHeader, StatusBadge } from "@/components/ui";
import { Section } from "@/components/dashboard";
import { type DependencyHealth, type ServerConfigView, type SessionView } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useApiQuery } from "@/lib/hooks";
import { healthLabel } from "@/lib/labels";
import { can } from "@/lib/permissions";
import styles from "../dashboard.module.css";
import views from "../views.module.css";

/** Cada acceso solo aparece si la sesión puede abrir esa sección. */
const QUICK_LINKS = [
  {
    href: "/admin/objects",
    label: "Objetos WITSML",
    text: "Buscar pozos, registros y trayectorias, y ver de qué cuenta son.",
    permission: "admin.objects.read",
  },
  {
    href: "/admin/service-accounts",
    label: "Cuentas de servicio",
    text: "Credenciales y permisos de los programas que usan la API WITSML.",
    permission: "admin.identities.write",
  },
  {
    href: "/admin/admin-users",
    label: "Usuarios",
    text: "Invitar personas al panel y asignar su rol.",
    permission: "admin.identities.write",
  },
  {
    href: "/admin/audit",
    label: "Auditoría",
    text: "Qué hizo cada cuenta y cuándo; exportar por cuenta.",
    permission: "admin.audit.read",
  },
  {
    href: "/admin/access",
    label: "Roles y acceso",
    text: "Qué puede hacer cada rol y cada identidad.",
    permission: "admin.roles.read",
  },
  {
    href: "/admin/server-configuration",
    label: "Configuración",
    text: "Contacto público, límites WITSML, correo y reinicio de servicios.",
    permission: null,
  },
] as const;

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
  if (status === "degraded") return "Funciona con fallas";
  if (status === "unavailable") return "Hay servicios sin respuesta";
  return "Consultando…";
}

export default function OverviewPage() {
  const profile = useApiQuery<SessionView>("/profile");
  const config = useApiQuery<ServerConfigView>("/server-config");
  // La salud exige admin.health.read; sin él no se pide ni se muestra.
  const canHealth = can(profile.data, "admin.health.read");
  const canConfig = can(profile.data, "admin.config.write");
  const health = useApiQuery<DependencyHealth>(canHealth ? "/health/dependencies" : null);

  const user = profile.data?.user;
  const links = QUICK_LINKS.filter((item) => item.permission === null || can(profile.data, item.permission));
  const overall = health.data ? healthLabel(health.data.status) : null;

  return (
    <div className={styles.stack}>
      <PageHeader
        title={user ? `Hola, ${user.display_name}` : "Resumen"}
        description="Estado del DataStore y accesos a las tareas habituales."
      />

      {config.error ? <Alert>{config.error.message}</Alert> : null}

      {canHealth ? (
        <Card>
          <Section
            title={overallText(health.data?.status)}
            description={
              health.data ? "Comprobación en vivo de cada parte del servicio." : "Comprobando cada parte del servicio…"
            }
            actions={
              <>
                {overall ? <StatusBadge status={overall.tone} label={overall.label} /> : null}
                <Button size="sm" variant="ghost" onClick={health.reload} disabled={health.loading}>
                  {health.loading ? "Comprobando…" : "Comprobar de nuevo"}
                </Button>
              </>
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

      {links.length > 0 ? (
        <section aria-labelledby="quick-links">
          <h2 id="quick-links" className={views.blockTitle}>
            Ir a
          </h2>
          <div className={views.linkGrid}>
            {links.map((item) => (
              <Link key={item.href} className={views.linkCard} href={item.href}>
                <strong>{item.label}</strong>
                <span>{item.text}</span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
