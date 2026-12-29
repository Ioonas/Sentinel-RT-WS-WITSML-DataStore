import { permissionLabel } from "@/lib/permissions";
import { useRouter } from "@/components/navigation";
import { useState, type FormEvent } from "react";
import { Alert, Button, Card, Field, PageHeader, Spinner, StatusBadge, PasswordInput } from "@/components/ui";
import { Section, Tags } from "@/components/dashboard";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  ApiError,
  api,
  type LinkedAccountView,
  type MessageView,
  type ProfileSessionView,
  type SessionView,
} from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useApiQuery } from "@/lib/hooks";
import { grantSummary, roleDescription, roleLabel } from "@/lib/labels";
import styles from "../dashboard.module.css";
import views from "../views.module.css";

const SESSIONS_SHOWN = 5;

function linkedStatus(account: LinkedAccountView): { label: string; status: "ok" | "danger" | "neutral" } {
  if (account.archived) return { label: "Archivada", status: "neutral" };
  return account.enabled ? { label: "Activa", status: "ok" } : { label: "Deshabilitada", status: "danger" };
}

function LinkedAccountCard({ account }: { account: LinkedAccountView }) {
  const status = linkedStatus(account);
  return (
    <Card>
      <Section
        title="Cuenta de servicio vinculada"
        description="Esta cuenta define qué objetos puede ver. Solo la administran usuarios con permiso de identidades."
      >
        <dl className={styles.detailsGrid}>
          <dt>Nombre</dt>
          <dd>{account.name}</dd>
          <dt>Rol</dt>
          <dd>{roleLabel(account.role)}</dd>
          <dt>Estado</dt>
          <dd>
            <StatusBadge status={status.status} label={status.label} />
          </dd>
          <dt>Último uso</dt>
          <dd>{formatDateTime(account.last_used_at)}</dd>
          <dt>Permisos</dt>
          <dd>
            <ul className={views.lines}>
              {grantSummary(account.grants).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </dd>
          <dt>Pozos</dt>
          <dd>
            {account.well_scope === null ? (
              "Todos los pozos"
            ) : account.well_scope.length === 0 ? (
              <span className={styles.faint}>Ninguno todavía. La cuenta gana pozos al crearlos.</span>
            ) : (
              <Tags values={account.well_scope} />
            )}
          </dd>
        </dl>
      </Section>
    </Card>
  );
}

export default function ProfilePage() {
  const router = useRouter();
  const { data, error, loading } = useApiQuery<SessionView>("/profile");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const sessions = useApiQuery<ProfileSessionView[]>("/profile/sessions");
  const [sessionBusy, setSessionBusy] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionMessage, setSessionMessage] = useState<string | null>(null);
  const [confirmingSession, setConfirmingSession] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    run: () => Promise<void>;
  } | null>(null);
  const otherSessions = (sessions.data ?? []).filter((item) => !item.current);
  const [showAllSessions, setShowAllSessions] = useState(false);
  // La sesión actual primero; después las demás, de la más reciente a la más antigua.
  const orderedSessions = [...(sessions.data ?? [])].sort(
    (a, b) => Number(b.current) - Number(a.current) || b.created_at.localeCompare(a.created_at),
  );
  const visibleSessions = showAllSessions ? orderedSessions : orderedSessions.slice(0, SESSIONS_SHOWN);

  const user = data?.user;

  async function changePassword(event: FormEvent) {
    event.preventDefault();
    if (newPassword !== confirmPassword) {
      setFormError("La confirmación no coincide con la nueva contraseña.");
      return;
    }
    setBusy(true);
    setFormError(null);
    setMessage(null);
    try {
      const result = await api<MessageView>("/profile/password", {
        method: "POST",
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });
      setMessage(result.message);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      window.setTimeout(() => {
        router.push("/admin/login");
        router.refresh();
      }, 2200);
    } catch (caught) {
      setFormError(caught instanceof ApiError ? caught.message : "No se pudo cambiar la contraseña.");
    } finally {
      setBusy(false);
    }
  }

  async function closeSession(reference: string) {
    setSessionBusy(true);
    setSessionError(null);
    setSessionMessage(null);
    try {
      await api(`/profile/sessions/${reference}`, { method: "DELETE" });
      setSessionMessage("Sesión cerrada. Se envió un aviso a su correo.");
      sessions.reload();
    } catch (caught) {
      setSessionError(caught instanceof ApiError ? caught.message : "No se pudo cerrar la sesión.");
    } finally {
      setSessionBusy(false);
    }
  }

  async function closeOtherSessions() {
    setSessionBusy(true);
    setSessionError(null);
    setSessionMessage(null);
    try {
      const result = await api<MessageView>("/profile/sessions/revoke-others", { method: "POST" });
      setSessionMessage(result.message);
      sessions.reload();
    } catch (caught) {
      setSessionError(caught instanceof ApiError ? caught.message : "No se pudieron cerrar las sesiones.");
    } finally {
      setSessionBusy(false);
    }
  }

  function askCloseSession(reference: string) {
    setConfirmingSession({
      title: "Cerrar sesión",
      description: "Esa sesión dejará de funcionar de inmediato. Se enviará un aviso a su correo.",
      confirmLabel: "Cerrar esa sesión",
      run: () => closeSession(reference),
    });
  }

  function askCloseOtherSessions() {
    setConfirmingSession({
      title: "Cerrar las demás sesiones",
      description: `Se cerrarán ${otherSessions.length} sesión(es) activa(s) excepto esta. Se enviará un aviso a su correo.`,
      confirmLabel: "Cerrar las demás",
      run: closeOtherSessions,
    });
  }

  function runConfirmedSession() {
    const request = confirmingSession;
    // Se cierra primero para no apilar la confirmación con la reautenticación.
    setConfirmingSession(null);
    void request?.run();
  }

  async function logout() {
    try {
      await api("/auth/sessions", { method: "DELETE" });
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught;
    } finally {
      router.push("/admin/login");
      router.refresh();
    }
  }

  return (
    <div className={styles.stack}>
      <PageHeader
        title="Mi cuenta"
        description="Sus datos, su contraseña y los dispositivos donde tiene la sesión abierta."
        actions={
          <Button variant="secondary" onClick={logout}>
            Cerrar sesión
          </Button>
        }
      />

      {error ? <Alert>{error.message}</Alert> : null}
      {loading ? <Spinner /> : null}

      {user ? (
        <div className={views.twoColumns}>
          <Card>
            <Section title="Perfil">
              <dl className={styles.detailsGrid}>
                <dt>Nombre</dt>
                <dd>{user.display_name}</dd>
                <dt>Correo</dt>
                <dd>{user.email}</dd>
                <dt>Rol</dt>
                <dd>
                  {roleLabel(data?.is_linked ? "lector_vinculado" : user.role)}
                  {roleDescription(data?.is_linked ? "lector_vinculado" : user.role) ? (
                    <span className={views.roleNote}>
                      {roleDescription(data?.is_linked ? "lector_vinculado" : user.role)}
                    </span>
                  ) : null}
                </dd>
                <dt>Estado</dt>
                <dd>
                  <StatusBadge
                    status={user.enabled ? "ok" : "danger"}
                    label={user.enabled ? "Activo" : "Deshabilitado"}
                  />
                </dd>
                <dt>Creado</dt>
                <dd>{formatDateTime(user.created_at)}</dd>
                <dt>Último acceso</dt>
                <dd>{formatDateTime(user.last_login_at)}</dd>
                <dt>Sesión vence</dt>
                <dd>{formatDateTime(data?.expires_at)}</dd>
              </dl>
              <div style={{ marginTop: "var(--space-4)" }}>
                <span className={styles.groupLabel}>Lo que puede hacer</span>
                <ul className={[views.permList, views.permColumns].join(" ")}>
                  {user.permissions.map((name) => (
                    <li key={name}>{permissionLabel(name)}</li>
                  ))}
                </ul>
              </div>
            </Section>
          </Card>

          {data?.linked_account ? <LinkedAccountCard account={data.linked_account} /> : null}
          {data?.is_linked && !data.linked_account ? (
            <Card>
              <Alert tone="warn">
                No se encontró la cuenta de servicio vinculada a su acceso. Pida a un administrador revisar el vínculo.
              </Alert>
            </Card>
          ) : null}

          <Card>
            <Section
              title="Cambiar contraseña"
              description="Al cambiarla se cerrarán las sesiones y deberá iniciar sesión de nuevo."
            >
              {message ? <Alert tone="ok">{message}</Alert> : null}
              {formError ? <Alert>{formError}</Alert> : null}
              <form className={views.formBlock} onSubmit={changePassword}>
                <Field label="Contraseña actual" htmlFor="current-password">
                  <PasswordInput
                    id="current-password"
                    autoComplete="current-password"
                    required
                    value={currentPassword}
                    onChange={(event) => setCurrentPassword(event.target.value)}
                  />
                </Field>
                <Field label="Nueva contraseña" htmlFor="new-password">
                  <PasswordInput
                    id="new-password"
                    autoComplete="new-password"
                    minLength={15}
                    required
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                  />
                </Field>
                <Field label="Confirmar nueva contraseña" htmlFor="confirm-password">
                  <PasswordInput
                    id="confirm-password"
                    autoComplete="new-password"
                    minLength={15}
                    required
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                  />
                </Field>
                <div className={views.formFooter}>
                  <Button type="submit" variant="primary" disabled={busy}>
                    {busy ? "Guardando…" : "Cambiar contraseña"}
                  </Button>
                </div>
              </form>
            </Section>
          </Card>
        </div>
      ) : null}

      {/* Aparece junto con el perfil: mostrada antes, los datos la empujarían al llegar. */}
      {loading ? null : (
        <Card>
          <Section
            title={`Sesiones abiertas${sessions.data ? ` (${sessions.data.length})` : ""}`}
            description="Si no reconoce alguna, ciérrela y cambie su contraseña. Se le avisa por correo."
            actions={
              <Button size="sm" variant="ghost" onClick={sessions.reload}>
                Actualizar
              </Button>
            }
          >
            {sessionError ? <Alert>{sessionError}</Alert> : null}
            {sessionMessage ? <Alert tone="ok">{sessionMessage}</Alert> : null}
            {sessions.loading && !sessions.data ? (
              <Spinner />
            ) : sessions.error ? (
              <Alert>{sessions.error.message}</Alert>
            ) : orderedSessions.length === 0 ? (
              <p className={views.faint}>No hay sesiones abiertas.</p>
            ) : (
              <>
                <ul className={views.sessionList}>
                  {visibleSessions.map((item) => (
                    <li key={item.reference}>
                      <span>
                        Abierta {formatDateTime(item.created_at)}
                        <span className={views.roleNote}>
                          Última confirmación {formatDateTime(item.authenticated_at)} · vence{" "}
                          {formatDateTime(item.expires_at)}
                        </span>
                      </span>
                      {item.current ? (
                        <StatusBadge status="ok" label="Esta sesión" />
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          className={views.dangerText}
                          disabled={sessionBusy}
                          onClick={() => askCloseSession(item.reference)}
                        >
                          Cerrar
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
                <div className={views.formFooter}>
                  {orderedSessions.length > SESSIONS_SHOWN ? (
                    <Button size="sm" variant="ghost" onClick={() => setShowAllSessions((value) => !value)}>
                      {showAllSessions ? "Mostrar menos" : `Mostrar las ${orderedSessions.length}`}
                    </Button>
                  ) : null}
                  {otherSessions.length > 0 ? (
                    <Button variant="danger" size="sm" disabled={sessionBusy} onClick={askCloseOtherSessions}>
                      Cerrar {otherSessions.length === 1 ? "la otra sesión" : `las otras ${otherSessions.length}`}
                    </Button>
                  ) : null}
                </div>
              </>
            )}
          </Section>
        </Card>
      )}

      {confirmingSession ? (
        <ConfirmDialog
          title={confirmingSession.title}
          description={confirmingSession.description}
          confirmLabel={confirmingSession.confirmLabel}
          tone="danger"
          busy={sessionBusy}
          onConfirm={runConfirmedSession}
          onCancel={() => setConfirmingSession(null)}
        />
      ) : null}
    </div>
  );
}
