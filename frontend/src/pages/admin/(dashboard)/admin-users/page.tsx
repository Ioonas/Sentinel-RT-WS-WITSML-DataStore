import { can, canAssignRole, permissionLabel } from "@/lib/permissions";
import { useSession } from "@/components/SessionGate";
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "@/components/navigation";
import { Alert, Button, Field, Input, PageHeader, Select, Spinner, StatusBadge } from "@/components/ui";
import { PermissionChecks, QueryEmptyRow } from "@/components/dashboard";
import { ActionMenu } from "@/components/ActionMenu";
import { ModalDialog } from "@/components/Dialog";
import { Skeleton } from "@/components/Progress";
import { StageFlow } from "@/components/StageFlow";
import dialogStyles from "@/components/Dialog.module.css";
import { HUMAN_ROLES as ROLE_CATALOG, roleDescription } from "@/lib/labels";
import {
  ApiError,
  api,
  type InvitationSummaryView,
  type InvitationView,
  type MessageView,
  type PermissionView,
  type RoleView,
  type ProfileSessionView,
  type UserView,
} from "@/lib/api";
import { formatDateTime, relativeTime } from "@/lib/format";
import { useApiQuery } from "@/lib/hooks";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useReauth } from "@/components/Reauth";
import styles from "../dashboard.module.css";
import views from "../views.module.css";

const HUMAN_ROLES = [
  { value: "superadministrador", label: "Superadministrador" },
  { value: "administrador", label: "Administrador (permisos delegados)" },
  { value: "auditor", label: "Auditor" },
  { value: "operador", label: "Operador" },
  { value: "administrador_seguridad", label: "Administrador de seguridad" },
];

/** Rol que solo se asigna al dar acceso web vinculado (no se elige en invitaciones). */
const LINKED_ROLE = { value: "lector_vinculado", label: "Lector vinculado (cuenta de servicio)" };

/** Nombre visible de un rol; si el valor no está en el catálogo se muestra tal cual. */
function roleLabel(value: string) {
  return [...HUMAN_ROLES, LINKED_ROLE].find((item) => item.value === value)?.label ?? value;
}

type ConfirmRequest = {
  title: string;
  description: string;
  confirmLabel: string;
  run: () => Promise<void>;
};

const INVITATION_EXPIRED = (expiresAt: string) => new Date(expiresAt).getTime() <= Date.now();

export default function AdminUsersPage() {
  const { runWithReauth } = useReauth();
  const session = useSession();
  const canResend = can(session, "admin.invitations.resend");
  const users = useApiQuery<UserView[]>("/admin-users");
  const permissions = useApiQuery<PermissionView[]>("/permissions");
  // Para explicar qué puede hacer cada rol al invitar; si no se puede leer, basta la descripción.
  const roles = useApiQuery<RoleView[]>("/roles");
  const pendingInvitations = useApiQuery<InvitationSummaryView[]>("/invitations");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("auditor");
  const [invitePermissions, setInvitePermissions] = useState<string[]>([]);
  const [inviteStage, setInviteStage] = useState(0);
  // Auditor viene preseleccionado; el resumen lo marca como predeterminado hasta que se elija otro.
  const [inviteRoleTouched, setInviteRoleTouched] = useState(false);
  const [invitation, setInvitation] = useState<InvitationView | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [actingInvitationId, setActingInvitationId] = useState<string | null>(null);
  const [invitationActionError, setInvitationActionError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<ConfirmRequest | null>(null);
  const [userSessionBusy, setUserSessionBusy] = useState(false);
  const [userSessionError, setUserSessionError] = useState<string | null>(null);
  const [userSessionMessage, setUserSessionMessage] = useState<string | null>(null);
  const [confirmingUserSession, setConfirmingUserSession] = useState<ConfirmRequest | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editRole, setEditRole] = useState("auditor");
  const [editName, setEditName] = useState("");
  const [editEnabled, setEditEnabled] = useState(true);
  const [editPermissions, setEditPermissions] = useState<string[]>([]);
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);

  const selected = users.data?.find((user) => user.id === selectedId) ?? null;
  const [inviting, setInviting] = useState(false);
  const [showAllUserSessions, setShowAllUserSessions] = useState(false);
  const permissionNames = (permissions.data ?? []).map((item) => item.name);
  const userSessions = useApiQuery<ProfileSessionView[]>(selected ? `/admin-users/${selected.id}/sessions` : null);

  useEffect(() => {
    if (!selected) return;
    setEditRole(selected.role);
    setEditName(selected.display_name);
    setEditEnabled(selected.enabled);
    setEditPermissions(selected.permissions);
    setEditError(null);
  }, [selected]);

  const normalizedEmail = inviteEmail.trim().toLowerCase();
  const existingUser = normalizedEmail
    ? (users.data ?? []).find((user) => user.email.toLowerCase() === normalizedEmail)
    : undefined;
  const pendingForEmail = normalizedEmail
    ? (pendingInvitations.data ?? []).find(
        (item) => item.email.toLowerCase() === normalizedEmail && !INVITATION_EXPIRED(item.expires_at),
      )
    : undefined;
  const missingDelegation = inviteRole === "administrador" && invitePermissions.length === 0;
  const inviteLastStage = inviteRole === "administrador" ? 2 : 1;
  const inviteStageIndex = Math.min(inviteStage, inviteLastStage);
  const inviteEmailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteEmail.trim()) && !existingUser;
  // Enviar exige una elección real: el rol predeterminado no basta si la etapa Rol es la última.
  const inviteRoleAllowed = canAssignRole(session, roles.data, inviteRole);
  // Sustituir una invitación (también vencida) exige el permiso de reenvío; sin él no se envía,
  // para no anular la pendiente y que el servidor rechace la nueva.
  const replacementBlocked =
    !canResend &&
    (pendingInvitations.data ?? []).some((item) => item.email.toLowerCase() === normalizedEmail);
  const inviteReadyToSend =
    inviteRoleAllowed &&
    !replacementBlocked &&
    (inviteRole === "administrador" ? !missingDelegation : inviteRoleTouched);
  // Con una invitación pendiente al mismo correo y rol se reenvía, si se tiene ese permiso.
  const willResend =
    canResend && pendingForEmail?.role === inviteRole && inviteRole !== "administrador";

  function rolePermissions(role: string): string[] {
    return roles.data?.find((item) => item.name === role)?.permissions ?? [];
  }

  async function invite(event: FormEvent) {
    event.preventDefault();
    // Enter en una etapa intermedia avanza a la siguiente; solo la última envía.
    if (inviteStageIndex < inviteLastStage) {
      // Cada etapa avanza solo cuando el usuario la completó; el rol preseleccionado no cuenta.
      if (inviteStageIndex === 0 && !inviteEmailOk) return;
      if (inviteStageIndex === 1 && (!inviteRoleTouched || !inviteRoleAllowed)) return;
      setInviteStage(inviteStageIndex + 1);
      return;
    }
    if (existingUser) {
      setInviteError("Esa persona ya tiene cuenta. Para cambiar su rol, edítela en la lista de usuarios.");
      return;
    }
    if (!inviteReadyToSend) return;
    if (missingDelegation) {
      setInviteError("Elija al menos un permiso para delegar.");
      return;
    }
    setInviteBusy(true);
    setInviteError(null);
    setInvitation(null);
    try {
      // Reenviar crea un enlace nuevo y anula el anterior; en otro caso se anula la pendiente y
      // se envía una nueva.
      const result = await runWithReauth(async () => {
        if (pendingForEmail && willResend) {
          return api<InvitationView>(`/invitations/${pendingForEmail.id}/resend`, { method: "POST" });
        }
        if (pendingForEmail) {
          try {
            await api(`/invitations/${pendingForEmail.id}/revoke`, { method: "POST" });
          } catch (caught) {
            // Al reintentar tras confirmar la contraseña ya puede estar anulada; solo importa la reautenticación.
            if (caught instanceof ApiError && caught.code === "reauth_required") throw caught;
          }
        }
        return api<InvitationView>("/invitations", {
          method: "POST",
          body: JSON.stringify({
            email: inviteEmail.trim(),
            role: inviteRole,
            permissions: inviteRole === "administrador" ? invitePermissions : null,
          }),
        });
      });
      setInvitation(result);
      setInviting(false);
      setInviteEmail("");
      setInvitePermissions([]);
      users.reload();
      pendingInvitations.reload();
    } catch (caught) {
      setInviteError(caught instanceof ApiError ? caught.message : "No se pudo crear la invitación.");
    } finally {
      setInviteBusy(false);
    }
  }

  function describeActionError(caught: unknown, fallback: string, reauthMessage: string): string {
    if (caught instanceof ApiError) {
      return caught.code === "reauth_required" ? reauthMessage : caught.message;
    }
    return fallback;
  }

  async function resendInvitation(item: InvitationSummaryView) {
    setActingInvitationId(item.id);
    setInvitationActionError(null);
    try {
      const result = await runWithReauth(() =>
        api<InvitationView>(`/invitations/${item.id}/resend`, { method: "POST" }),
      );
      setInvitation(result);
      pendingInvitations.reload();
    } catch (caught) {
      setInvitationActionError(
        describeActionError(
          caught,
          "No se pudo reenviar la invitación.",
          "La invitación no se reenvió. Confirme su contraseña para continuar.",
        ),
      );
    } finally {
      setActingInvitationId(null);
    }
  }

  async function revokeInvitation(item: InvitationSummaryView) {
    setActingInvitationId(item.id);
    setInvitationActionError(null);
    try {
      await runWithReauth(() => api(`/invitations/${item.id}/revoke`, { method: "POST" }));
      pendingInvitations.reload();
    } catch (caught) {
      setInvitationActionError(
        describeActionError(
          caught,
          "No se pudo cancelar la invitación.",
          "La invitación no se canceló. Confirme su contraseña para continuar.",
        ),
      );
    } finally {
      setActingInvitationId(null);
    }
  }

  function askCancelInvitation(item: InvitationSummaryView) {
    setConfirming({
      title: "Cancelar invitación",
      description: `El enlace enviado a ${item.email} dejará de aceptarse. ${
        canResend
          ? "Si necesita invitarlo de nuevo, cree una invitación nueva."
          : "Sin el permiso para reenviar invitaciones, no podrá volver a invitarlo hasta que venza el plazo de esta."
      }`,
      confirmLabel: "Cancelar invitación",
      run: () => revokeInvitation(item),
    });
  }

  function runConfirmed() {
    const request = confirming;
    // Se cierra primero para que la reautenticación no quede apilada sobre la confirmación.
    setConfirming(null);
    void request?.run();
  }

  async function closeUserSession(reference: string) {
    if (!selected) return;
    setUserSessionBusy(true);
    setUserSessionError(null);
    setUserSessionMessage(null);
    try {
      await runWithReauth(() => api(`/admin-users/${selected.id}/sessions/${reference}`, { method: "DELETE" }));
      setUserSessionMessage("Sesión cerrada. Se avisó al usuario por correo.");
      userSessions.reload();
    } catch (caught) {
      setUserSessionError(
        describeActionError(
          caught,
          "No se pudo cerrar la sesión.",
          "La sesión no se cerró. Confirme su contraseña para continuar.",
        ),
      );
    } finally {
      setUserSessionBusy(false);
    }
  }

  async function closeAllUserSessions() {
    if (!selected) return;
    setUserSessionBusy(true);
    setUserSessionError(null);
    setUserSessionMessage(null);
    try {
      const result = await runWithReauth(() =>
        api<MessageView>(`/admin-users/${selected.id}/sessions/revoke-all`, { method: "POST" }),
      );
      setUserSessionMessage(result.message);
      userSessions.reload();
    } catch (caught) {
      setUserSessionError(
        describeActionError(
          caught,
          "No se pudieron cerrar las sesiones.",
          "Las sesiones no se cerraron. Confirme su contraseña para continuar.",
        ),
      );
    } finally {
      setUserSessionBusy(false);
    }
  }

  function askCloseUserSession(reference: string) {
    setConfirmingUserSession({
      title: "Cerrar sesión del usuario",
      description: `La sesión de ${selected?.email ?? "este usuario"} dejará de funcionar de inmediato. Se le avisará por correo.`,
      confirmLabel: "Cerrar sesión",
      run: () => closeUserSession(reference),
    });
  }

  function askDeleteUser() {
    if (!selected) return;
    setConfirmingUserSession({
      title: "Eliminar cuenta",
      description: `Se eliminará ${selected.email} y sus sesiones. Esta acción no se puede deshacer. Las invitaciones y el historial de auditoría se conservan.`,
      confirmLabel: "Eliminar cuenta",
      run: deleteSelectedUser,
    });
  }

  async function deleteSelectedUser() {
    if (!selected) return;
    setEditBusy(true);
    setEditError(null);
    try {
      await runWithReauth(() => api(`/admin-users/${selected.id}`, { method: "DELETE" }));
      setSelectedId(null);
      users.reload();
    } catch (caught) {
      setEditError(caught instanceof ApiError ? caught.message : "No se pudo eliminar la cuenta.");
    } finally {
      setEditBusy(false);
    }
  }

  function askCloseAllUserSessions() {
    const count = (userSessions.data ?? []).filter((item) => !item.current).length;
    setConfirmingUserSession({
      title: "Cerrar todas las sesiones",
      description: `Se cerrarán ${count} sesión(es) de ${selected?.email ?? "este usuario"}. Se le avisará por correo.`,
      confirmLabel: "Cerrar todas",
      run: closeAllUserSessions,
    });
  }

  function runConfirmedUserSession() {
    const request = confirmingUserSession;
    // Se cierra primero para no apilar la confirmación con la reautenticación.
    setConfirmingUserSession(null);
    void request?.run();
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!selected) return;
    setEditBusy(true);
    setEditError(null);
    try {
      await runWithReauth(() =>
        api<UserView>(`/admin-users/${selected.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            enabled: editEnabled,
            role: editRole,
            display_name: editName,
            permissions: editRole === "administrador" ? editPermissions : null,
          }),
        }),
      );
      users.reload();
      setSelectedId(null);
    } catch (caught) {
      setEditError(caught instanceof ApiError ? caught.message : "No se pudo actualizar el usuario.");
    } finally {
      setEditBusy(false);
    }
  }

  // Con la API caída las dos listas fallan con el mismo mensaje: basta la alerta de arriba.
  // La tabla de invitaciones sigue diciendo que no se pudo cargar.
  const invitationsError =
    pendingInvitations.error && pendingInvitations.error.message !== users.error?.message
      ? pendingInvitations.error
      : null;

  const otherSessions = (userSessions.data ?? []).filter((item) => !item.current);

  return (
    <div className={styles.stack}>
      <PageHeader
        title="Usuarios"
        description="Personas que entran a este panel. Se invitan por correo y cada una tiene un rol."
        actions={
          <Button
            variant="primary"
            onClick={() => {
              setInviteError(null);
              setInviteStage(0);
              setInviteRoleTouched(false);
              setInviting(true);
            }}
          >
            Invitar persona
          </Button>
        }
      />

      {users.error ? <Alert>{users.error.message}</Alert> : null}

      {invitation ? (
        <Alert tone="ok">
          Invitación para <strong>{invitation.email}</strong>, vence {formatDateTime(invitation.expires_at)}.
          {invitation.token ? (
            <>
              {" "}
              Entorno de desarrollo:{" "}
              <a href={`/admin/accept-invitation?token=${encodeURIComponent(invitation.token)}`}>abrir el enlace</a>.
            </>
          ) : (
            " Se envió por correo."
          )}
        </Alert>
      ) : null}

      <section className={views.listBlock}>
        <div className={styles.stack}>
          <div className={views.toolbar}>
            <h2>
              {users.loading && !users.data
                ? "Cargando…"
                : users.error
                  ? "Personas"
                  : `${users.data?.length ?? 0} ${users.data?.length === 1 ? "persona" : "personas"}`}
            </h2>
            <Button size="sm" variant="ghost" onClick={users.reload} disabled={users.loading}>
              Actualizar
            </Button>
          </div>
          {users.loading && !users.data ? (
            <Skeleton rows={3} label="Cargando personas" />
          ) : (
            <div className={styles.tableWrap}>
              <table className={[styles.table, views.fixedTable, views.wrapText].join(" ")}>
                <colgroup>
                  <col style={{ width: "38%" }} />
                  <col style={{ width: "24%" }} />
                  <col style={{ width: "16%" }} />
                  <col style={{ width: "22%" }} />
                  <col style={{ width: "96px" }} />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">Persona</th>
                    <th scope="col">Rol</th>
                    <th scope="col">Estado</th>
                    <th scope="col">Último acceso</th>
                    <th scope="col">
                      <span className={styles.faint}>Acciones</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {users.data && users.data.length > 0 ? (
                    users.data.map((user) => (
                      <tr key={user.id}>
                        <td>
                          <span className={views.cellTitle} title={user.display_name}>
                            {user.display_name}
                          </span>
                          <span className={views.cellSub} title={user.email}>
                            {user.email}
                          </span>
                        </td>
                        <td data-label="Rol">
                          <span className={views.cellText}>{roleLabel(user.role)}</span>
                          {user.must_change_password ? (
                            <span className={views.cellSub}>Debe cambiar su contraseña</span>
                          ) : null}
                        </td>
                        <td data-label="Estado">
                          <StatusBadge
                            status={user.enabled ? "ok" : "danger"}
                            label={user.enabled ? "Activo" : "Deshabilitado"}
                          />
                        </td>
                        <td data-label="Último acceso">
                          <span className={views.cellText}>
                            {user.last_login_at ? (
                              <time dateTime={user.last_login_at} title={formatDateTime(user.last_login_at)}>
                                {relativeTime(user.last_login_at)}
                              </time>
                            ) : (
                              "Nunca"
                            )}
                          </span>
                        </td>
                        <td className={views.actionsCell}>
                          <Button size="sm" onClick={() => setSelectedId(user.id)}>
                            Editar
                          </Button>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <QueryEmptyRow colSpan={5} query={users} empty="No hay usuarios." />
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <section className={views.listBlock}>
        <div className={styles.stack}>
          <div className={views.toolbar}>
            <div>
              <h2>Invitaciones pendientes</h2>
              <p className={views.faint}>Reenviar crea un enlace nuevo y anula el anterior.</p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => pendingInvitations.reload()}>
              Actualizar
            </Button>
          </div>
          {invitationActionError ? <Alert>{invitationActionError}</Alert> : null}
          {invitationsError ? (
            <Alert>{invitationsError.message}</Alert>
          ) : (
            <div className={styles.tableWrap}>
              <table className={[styles.table, views.fixedTable, views.pairedCards, views.wrapText].join(" ")}>
                <colgroup>
                  <col style={{ width: "46%" }} />
                  <col style={{ width: "18%" }} />
                  <col style={{ width: "36%" }} />
                  <col style={{ width: "120px" }} />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">Invitado</th>
                    <th scope="col">Estado</th>
                    <th scope="col">Vence</th>
                    <th scope="col">
                      <span className={styles.faint}>Acciones</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pendingInvitations.data && pendingInvitations.data.length > 0 ? (
                    pendingInvitations.data.map((item) => {
                      const expired = INVITATION_EXPIRED(item.expires_at);
                      return (
                        <tr key={item.id}>
                          <td>
                            <span className={views.cellTitle} title={item.email}>
                              {item.email}
                            </span>
                            <span className={views.cellSub}>{roleLabel(item.role)}</span>
                          </td>
                          <td data-label="Estado">
                            <StatusBadge
                              status={expired ? "danger" : "neutral"}
                              label={expired ? "Vencida" : "Pendiente"}
                            />
                          </td>
                          <td data-label="Vence">
                            <span className={views.cellText}>{formatDateTime(item.expires_at)}</span>
                            <span className={views.cellSub}>Enviada {formatDateTime(item.created_at)}</span>
                          </td>
                          <td className={views.actionsCell}>
                            {actingInvitationId === item.id ? (
                              <span className={styles.faint}>Procesando…</span>
                            ) : (
                              <ActionMenu
                                subject={item.email}
                                items={[
                                  ...(canResend && canAssignRole(session, roles.data, item.role)
                                    ? [
                                        {
                                          label: "Reenviar",
                                          disabled: actingInvitationId !== null,
                                          onSelect: () => void resendInvitation(item),
                                        },
                                      ]
                                    : []),
                                  {
                                    label: "Cancelar invitación",
                                    danger: true,
                                    disabled: actingInvitationId !== null,
                                    onSelect: () => askCancelInvitation(item),
                                  },
                                ]}
                              />
                            )}
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <QueryEmptyRow colSpan={4} query={pendingInvitations} empty="No hay invitaciones pendientes." />
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {inviting ? (
        <ModalDialog titleId="invite-title" wide busy={inviteBusy} onClose={() => setInviting(false)}>
          <h2 id="invite-title" className={dialogStyles.title}>
            Invitar persona
          </h2>
          <p className={dialogStyles.text}>
            Le llegará un correo con un enlace para elegir su nombre y su contraseña. El enlace vence solo y sirve una
            vez. ¿Es un programa y no una persona? Créelo en <Link href="/admin/service-accounts">Cuentas de servicio</Link>.
          </p>
          {inviteError ? <Alert>{inviteError}</Alert> : null}
          <form className={dialogStyles.form} onSubmit={invite}>
            <StageFlow
              title="Antes de enviar la invitación"
              current={inviteStageIndex}
              onGo={setInviteStage}
              stages={[
                {
                  id: "email",
                  label: "Correo",
                  done: inviteEmailOk,
                  summary: inviteEmail.trim(),
                  hint: "Ahí le llegará el enlace para elegir su contraseña.",
                  body: (
                    <>
            <Field
              label="Correo"
              htmlFor="invite-email"
              valid={/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteEmail.trim()) && !existingUser}
            >
              <Input
                id="invite-email"
                type="email"
                required
                data-initial-focus
                autoComplete="email"
                placeholder="nombre@empresa.com"
                aria-invalid={Boolean(existingUser) || undefined}
                aria-describedby={
                  existingUser || replacementBlocked || pendingForEmail ? "invite-email-note" : undefined
                }
                value={inviteEmail}
                onChange={(event) => {
                  setInviteEmail(event.target.value);
                  setInviteError(null);
                }}
              />
            </Field>
            {existingUser ? (
              <span id="invite-email-note" className={views.fieldError}>
                {existingUser.display_name} ya tiene cuenta con este correo.
              </span>
            ) : replacementBlocked ? (
              <span id="invite-email-note" className={views.fieldError}>
                Ya tiene una invitación pendiente. Sustituirla requiere el permiso para reenviar invitaciones.
              </span>
            ) : pendingForEmail ? (
              <span id="invite-email-note" className={views.fieldNote}>
                Ya tiene una invitación pendiente como {roleLabel(pendingForEmail.role)}, vence{" "}
                {formatDateTime(pendingForEmail.expires_at)}.{" "}
                {willResend
                  ? "Se le reenviará con un enlace nuevo."
                  : "Se anulará y se enviará una nueva con el rol elegido."}
              </span>
            ) : null}
                    </>
                  ),
                },
                {
                  id: "role",
                  label: "Rol",
                  done: inviteRoleTouched,
                  summary: `${roleLabel(inviteRole)}${inviteRoleTouched ? "" : " (predeterminado)"}`,
                  hint: "Qué puede hacer la persona al entrar.",
                  body: (
                    <>
            <fieldset className={views.choiceList} onClickCapture={() => setInviteRoleTouched(true)}>
              <legend>Rol</legend>
              {ROLE_CATALOG.map((item) => {
                const can = rolePermissions(item.value);
                return (
                  <label key={item.value} className={views.choice}>
                    <input
                      type="radio"
                      name="invite-role"
                      value={item.value}
                      checked={inviteRole === item.value}
                      disabled={!canAssignRole(session, roles.data, item.value)}
                      onChange={() => {
                        setInviteRole(item.value);
                        setInviteRoleTouched(true);
                      }}
                    />
                    <span>
                      <strong>{item.label}</strong>
                      <span>{item.description}</span>
                      {inviteRole === item.value && item.value !== "superadministrador" && can.length > 0 ? (
                        <ul className={views.roleCan}>
                          {can.map((name) => (
                            <li key={name}>{permissionLabel(name)}</li>
                          ))}
                        </ul>
                      ) : null}
                    </span>
                  </label>
                );
              })}
            </fieldset>
                    </>
                  ),
                },
                ...(inviteRole === "administrador"
                  ? [
                      {
                        id: "delegation",
                        label: "Permisos",
                        done: !missingDelegation,
                        summary: `${invitePermissions.length} permiso(s) delegado(s)`,
                        hint: "Un administrador necesita al menos uno.",
                        body: (
                          <>
            {inviteRole === "administrador" ? (
              <div>
                <span className={styles.groupLabel}>Permisos que se le delegan</span>
                <PermissionChecks
                  options={permissionNames.filter((name) => can(session, name))}
                  selected={invitePermissions}
                  onChange={setInvitePermissions}
                />
                {missingDelegation ? <p className={styles.faint}>Elija al menos uno.</p> : null}
              </div>
            ) : null}
                          </>
                        ),
                      },
                    ]
                  : []),
              ]}
              actions={
            <div className={dialogStyles.actions}>
              <Button type="button" variant="ghost" onClick={() => setInviting(false)} disabled={inviteBusy}>
                Cancelar
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={inviteBusy || Boolean(existingUser) || !inviteReadyToSend}
              >
                {inviteBusy
                  ? "Enviando…"
                  : willResend
                    ? "Reenviar invitación"
                    : "Enviar invitación"}
              </Button>
            </div>
              }
            />
          </form>
        </ModalDialog>
      ) : null}

      {selected && !confirmingUserSession ? (
        <ModalDialog
          titleId="edit-user-title"
          wide
          busy={editBusy || userSessionBusy}
          onClose={() => setSelectedId(null)}
        >
          <h2 id="edit-user-title" className={dialogStyles.title}>
            {selected.display_name}
          </h2>
          <p className={dialogStyles.text}>
            {selected.email}. Cambiar el rol o los permisos pide confirmar su identidad; todo cambio queda en auditoría.
          </p>
          {editError ? <Alert>{editError}</Alert> : null}
          <form className={dialogStyles.form} onSubmit={save}>
            <div className={views.formGrid}>
              <Field label="Nombre visible" htmlFor="edit-name">
                <Input
                  id="edit-name"
                  data-initial-focus
                  maxLength={255}
                  value={editName}
                  onChange={(event) => setEditName(event.target.value)}
                />
              </Field>
              <Field label="Estado" htmlFor="edit-enabled">
                <Select
                  id="edit-enabled"
                  value={editEnabled ? "enabled" : "disabled"}
                  onChange={(event) => setEditEnabled(event.target.value === "enabled")}
                >
                  <option value="enabled">Activo</option>
                  <option value="disabled">Deshabilitado</option>
                </Select>
              </Field>
            </div>
            <Field label="Rol" htmlFor="edit-role" hint={roleDescription(editRole) ?? undefined}>
              <Select
                id="edit-role"
                value={editRole}
                disabled={editRole === LINKED_ROLE.value}
                onChange={(event) => setEditRole(event.target.value)}
              >
                {editRole === LINKED_ROLE.value ? <option value={LINKED_ROLE.value}>{LINKED_ROLE.label}</option> : null}
                {HUMAN_ROLES.map((item) => (
                  <option
                    key={item.value}
                    value={item.value}
                    disabled={item.value !== selected.role && !canAssignRole(session, roles.data, item.value)}
                  >
                    {item.label}
                  </option>
                ))}
              </Select>
            </Field>
            {editRole === "administrador" ? (
              <div>
                <span className={styles.groupLabel}>Permisos que se le delegan</span>
                <PermissionChecks options={permissionNames} selected={editPermissions} onChange={setEditPermissions} />
              </div>
            ) : (
              <div>
                <span className={styles.groupLabel}>Lo que puede hacer hoy</span>
                <ul className={[views.permList, views.permColumns].join(" ")}>
                  {selected.permissions.map((name) => (
                    <li key={name}>{permissionLabel(name)}</li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <span className={styles.groupLabel}>
                Sesiones abiertas{userSessions.data ? ` (${userSessions.data.length})` : ""}
              </span>
              {userSessionError ? <Alert>{userSessionError}</Alert> : null}
              {userSessionMessage ? <Alert tone="ok">{userSessionMessage}</Alert> : null}
              {userSessions.loading && !userSessions.data ? (
                <p className={views.faint}>Cargando…</p>
              ) : userSessions.error ? (
                <Alert>{userSessions.error.message}</Alert>
              ) : (userSessions.data ?? []).length === 0 ? (
                <p className={views.faint}>No tiene sesiones abiertas.</p>
              ) : (
                <ul className={views.sessionList}>
                  {(showAllUserSessions ? (userSessions.data ?? []) : (userSessions.data ?? []).slice(0, 4)).map(
                    (item) => (
                      <li key={item.reference}>
                        <span>
                          Desde {formatDateTime(item.created_at)}
                          <span className={views.cellSub}>Vence {formatDateTime(item.expires_at)}</span>
                        </span>
                        {item.current ? (
                          <StatusBadge status="ok" label="Su sesión actual" />
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            className={views.dangerText}
                            disabled={userSessionBusy}
                            onClick={() => askCloseUserSession(item.reference)}
                          >
                            Cerrar
                          </Button>
                        )}
                      </li>
                    ),
                  )}
                </ul>
              )}
              {(userSessions.data ?? []).length > 4 ? (
                <Button size="sm" variant="ghost" onClick={() => setShowAllUserSessions((value) => !value)}>
                  {showAllUserSessions ? "Mostrar menos" : `Mostrar las ${(userSessions.data ?? []).length}`}
                </Button>
              ) : null}
              {otherSessions.length > 1 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className={views.dangerText}
                  disabled={userSessionBusy}
                  onClick={askCloseAllUserSessions}
                >
                  Cerrar las {otherSessions.length} sesiones
                </Button>
              ) : null}
            </div>

            <div className={[dialogStyles.actions, views.splitActions].join(" ")}>
              <Button
                type="button"
                variant="ghost"
                className={views.dangerText}
                disabled={editBusy}
                onClick={askDeleteUser}
              >
                Eliminar cuenta
              </Button>
              <span>
                <Button type="button" variant="ghost" onClick={() => setSelectedId(null)} disabled={editBusy}>
                  Cancelar
                </Button>
                <Button type="submit" variant="primary" disabled={editBusy}>
                  {editBusy ? "Guardando…" : "Guardar cambios"}
                </Button>
              </span>
            </div>
          </form>
        </ModalDialog>
      ) : null}

      {confirmingUserSession ? (
        <ConfirmDialog
          title={confirmingUserSession.title}
          description={confirmingUserSession.description}
          confirmLabel={confirmingUserSession.confirmLabel}
          tone="danger"
          busy={userSessionBusy}
          onConfirm={runConfirmedUserSession}
          onCancel={() => setConfirmingUserSession(null)}
        />
      ) : null}

      {confirming ? (
        <ConfirmDialog
          title={confirming.title}
          description={confirming.description}
          confirmLabel={confirming.confirmLabel}
          tone="danger"
          busy={actingInvitationId !== null}
          onConfirm={runConfirmed}
          onCancel={() => setConfirming(null)}
        />
      ) : null}
    </div>
  );
}
