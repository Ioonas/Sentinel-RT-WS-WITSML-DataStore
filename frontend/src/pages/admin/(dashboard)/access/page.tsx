import { useMemo, useState } from "react";
import { Alert, Button, Card, Input, PageHeader } from "@/components/ui";
import { Skeleton } from "@/components/Progress";
import { QueryEmptyRow, Section } from "@/components/dashboard";
import { type AccessView, type PermissionView, type RoleView } from "@/lib/api";
import { useApiQuery } from "@/lib/hooks";
import { grantSummary, identityKindLabel, roleDescription, roleLabel } from "@/lib/labels";
import { permissionInfo, permissionLabel } from "@/lib/permissions";
import styles from "../dashboard.module.css";
import views from "../views.module.css";

type KindFilter = "all" | "human" | "service";

const KIND_FILTERS: { value: KindFilter; label: string }[] = [
  { value: "all", label: "Todas" },
  { value: "human", label: "Personas" },
  { value: "service", label: "Cuentas de servicio" },
];

export default function AccessPage() {
  const roles = useApiQuery<RoleView[]>("/roles");
  const permissions = useApiQuery<PermissionView[]>("/permissions");
  const access = useApiQuery<AccessView[]>("/access");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<KindFilter>("all");

  const error = roles.error ?? permissions.error ?? access.error;
  const allPermissions = (permissions.data ?? []).length;
  const summary = (access.data ?? []).some((entry) => entry.summary);
  const searchLabel = summary ? "Buscar por nombre o rol" : "Buscar por nombre, correo o rol";

  function retry() {
    for (const request of [roles, permissions, access]) {
      if (request.error) request.reload();
    }
  }

  const identities = useMemo(() => {
    const text = query.trim().toLowerCase();
    return (access.data ?? []).filter(
      (entry) =>
        (kind === "all" || entry.kind === kind) &&
        (!text || entry.identity.toLowerCase().includes(text) || roleLabel(entry.role).toLowerCase().includes(text)),
    );
  }, [access.data, query, kind]);

  return (
    <div className={styles.stack}>
      <PageHeader
        title="Roles y acceso"
        description="Qué permite cada rol y qué puede hacer hoy cada persona y cada cuenta de servicio. Todo lo que no se concede, se niega."
      />

      {error ? (
        <Alert>
          {error.message}{" "}
          <Button variant="ghost" size="sm" onClick={retry}>
            Reintentar
          </Button>
        </Alert>
      ) : null}

      <section aria-labelledby="roles-title">
        <h2 id="roles-title" className={views.blockTitle}>
          Roles de personas
        </h2>
        {roles.loading && !roles.data ? (
          <Skeleton rows={2} label="Cargando roles" />
        ) : (
          <ul className={views.roleList}>
            {(roles.data ?? []).map((role) => {
              const everything = allPermissions > 0 && role.permissions.length >= allPermissions;
              return (
                <li key={role.name}>
                  <h3>{roleLabel(role.name)}</h3>
                  {roleDescription(role.name) ? <p>{roleDescription(role.name)}</p> : null}
                  {role.name === "administrador" ? (
                    <span className={views.permNone}>Los permisos se eligen persona por persona.</span>
                  ) : everything ? (
                    <span className={views.permNone}>Todos los permisos.</span>
                  ) : role.permissions.length === 0 ? (
                    <span className={views.permNone}>Ningún permiso propio.</span>
                  ) : (
                    <ul className={views.permList}>
                      {role.permissions.map((name) => (
                        <li key={name}>{permissionLabel(name)}</li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <Card>
        <div className={styles.stack}>
          <div className={views.toolbar}>
            <div>
              <h2>Acceso de cada identidad</h2>
              {summary ? <p className={views.permNone}>Vista resumida: los correos no se muestran con su rol.</p> : null}
            </div>
            <div className={views.toolbarActions}>
              <Input
                type="search"
                aria-label={searchLabel}
                placeholder={`${searchLabel}…`}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <div className={views.segmented} role="radiogroup" aria-label="Tipo de identidad">
                {KIND_FILTERS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    role="radio"
                    aria-checked={kind === item.value}
                    onClick={() => setKind(item.value)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {access.loading && !access.data ? (
            <Skeleton rows={3} label="Cargando accesos" />
          ) : (
            <div className={styles.tableWrap}>
              <table className={[styles.table, views.fixedTable, views.wrapText].join(" ")}>
                <colgroup>
                  <col style={{ width: "32%" }} />
                  <col style={{ width: "22%" }} />
                  <col style={{ width: "46%" }} />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">Identidad</th>
                    <th scope="col">Rol</th>
                    <th scope="col">Puede</th>
                  </tr>
                </thead>
                <tbody>
                  {identities.length > 0 ? (
                    identities.map((entry, index) => {
                      const lines =
                        entry.kind === "service"
                          ? grantSummary(entry.grants)
                          : allPermissions > 0 && entry.permissions.length >= allPermissions
                            ? ["Todo"]
                            : entry.permissions.map(permissionLabel);
                      return (
                        // En la vista resumida dos personas pueden compartir nombre.
                        <tr key={`${entry.kind}:${entry.identity}:${index}`}>
                          <td>
                            <span className={views.cellTitle} title={entry.identity}>
                              {entry.identity}
                            </span>
                            <span className={views.cellSub}>{identityKindLabel(entry.kind)}</span>
                          </td>
                          <td data-label="Rol">
                            <span className={views.cellText}>{roleLabel(entry.role)}</span>
                          </td>
                          <td data-label="Puede">
                            {lines.length > 0 ? (
                              <ul className={views.lines}>
                                {lines.map((line) => (
                                  <li key={line}>{line}</li>
                                ))}
                              </ul>
                            ) : (
                              <span className={styles.faint}>Nada todavía</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <QueryEmptyRow
                      colSpan={3}
                      query={access}
                      empty={access.data?.length ? "Ninguna identidad coincide." : "Sin identidades registradas."}
                    />
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>

      <Card>
        <Section
          title="Permisos del panel"
          description="Lo que significa cada permiso que se puede conceder a una persona."
        >
          {permissions.loading && !permissions.data ? (
            <Skeleton rows={2} label="Cargando permisos" />
          ) : (
            <dl className={views.catalog}>
              {(permissions.data ?? []).map((item) => {
                const info = permissionInfo(item.name);
                return (
                  <div key={item.name}>
                    <dt>{info.label}</dt>
                    <dd>{info.description}</dd>
                  </div>
                );
              })}
            </dl>
          )}
        </Section>
      </Card>
    </div>
  );
}
