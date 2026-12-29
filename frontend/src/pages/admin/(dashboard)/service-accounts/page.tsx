import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import {
  Alert,
  Button,

  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
  StatusBadge,
  PasswordInput,
} from "@/components/ui";
import { fitGrantsToRole, GrantEditor, QueryEmptyRow } from "@/components/dashboard";
import {
  ServicePermissions,
  canDelete,
  grantsFromMatrix,
  isEmpty,
  matrixFromGrants,
  presetMatrix,
  presetOf,
  roleForMatrix,
  type PermissionMatrix,
  type Preset,
} from "@/components/ServicePermissions";
import { ActionMenu } from "@/components/ActionMenu";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Skeleton } from "@/components/Progress";
import { StageFlow } from "@/components/StageFlow";
import { ModalDialog } from "@/components/Dialog";
import { DeleteServiceAccountDialog } from "./DeleteServiceAccountDialog";
import { useReauth } from "@/components/Reauth";
import { useSession } from "@/components/SessionGate";
import { canAssignRole, can } from "@/lib/permissions";
import dialogStyles from "@/components/Dialog.module.css";
import {
  ApiError,
  api,
  type CredentialView,
  type Grant,
  type InvitationView,
  type MessageView,
  type ServiceAccountDeleted,
  type ServiceAccountView,
  type WebAccessInvitationView,
  type WebAccessListView,
  type WebAccessUserView,
  type RoleView,
} from "@/lib/api";
import { formatDateTime, relativeTime } from "@/lib/format";
import { useApiQuery } from "@/lib/hooks";
import { grantSummary, roleLabel, SERVICE_ROLES } from "@/lib/labels";
import styles from "../dashboard.module.css";
import views from "../views.module.css";

/** Credencial que se muestra una sola vez, con botón para copiarla. */
function SecretBox({ secret }: { secret: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={views.secretBox}>
      <code>{secret}</code>
      <Button
        size="sm"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(secret);
            setCopied(true);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? "Copiada" : "Copiar"}
      </Button>
    </div>
  );
}

type ConfirmRequest = {
  title: string;
  description: string;
  confirmLabel: string;
  tone: "warn" | "danger";
  run: () => Promise<void>;
};

type CreatedAccount = {
  account: ServiceAccountView;
  credential: CredentialView;
};

// Límite de la credencial propia: el par nombre:credencial debe caber en 57 bytes (ver service.py).
function ownCredentialMax(name: string): number {
  return Math.max(0, 56 - name.length);
}

function conversionNotice(changed: number): string | null {
  if (changed === 0) return null;
  return changed === 1
    ? "Se cambió 1 permiso a lectura porque el rol es Solo lectura."
    : `Se cambiaron ${changed} permisos a lectura porque el rol es Solo lectura.`;
}

export default function ServiceAccountsPage() {
  // Incluye las archivadas en versiones anteriores, para poder eliminarlas antes de su purga.
  const { data, error, loading, reload } = useApiQuery<ServiceAccountView[]>("/service-accounts?include_archived=true");
  const [deleting, setDeleting] = useState<ServiceAccountView | null>(null);
  const [deletedNotice, setDeletedNotice] = useState<ServiceAccountDeleted | null>(null);
  const [name, setName] = useState("");
  const [matrix, setMatrix] = useState<PermissionMatrix>(() => presetMatrix("read"));
  const [preset, setPreset] = useState<Preset>("read");
  const [allWells, setAllWells] = useState(false);
  const [cascade, setCascade] = useState(false);
  const [replacesId, setReplacesId] = useState("");
  const [credential, setCredential] = useState("");
  const [credentialConfirm, setCredentialConfirm] = useState("");
  const [graceDays, setGraceDays] = useState("7");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [createStage, setCreateStage] = useState(0);
  // Todos los pozos o solo los que crea: el resumen marca "predeterminado" hasta que se elija.
  const [scopeTouched, setScopeTouched] = useState(false);
  // Los permisos llegan con un preajuste marcado: la etapa solo cuenta como lista cuando el usuario elige.
  const [permissionsTouched, setPermissionsTouched] = useState(false);
  const [created, setCreated] = useState<CreatedAccount | null>(null);
  const [rotated, setRotated] = useState<{ name: string; secret: string | null } | null>(null);
  const [rotating, setRotating] = useState<ServiceAccountView | null>(null);
  const [webAccount, setWebAccount] = useState<ServiceAccountView | null>(null);
  const [webUsers, setWebUsers] = useState<WebAccessUserView[]>([]);
  const [webEmail, setWebEmail] = useState("");
  const [webBusy, setWebBusy] = useState(false);
  const [webError, setWebError] = useState<string | null>(null);
  const [webMessage, setWebMessage] = useState<string | null>(null);
  const [webRemoving, setWebRemoving] = useState<WebAccessUserView | null>(null);
  const [webInvitations, setWebInvitations] = useState<WebAccessInvitationView[]>([]);
  const [webLoading, setWebLoading] = useState(false);
  const [webCancelling, setWebCancelling] = useState<WebAccessInvitationView | null>(null);
  const [rotateCredential, setRotateCredential] = useState("");
  const [rotateConfirm, setRotateConfirm] = useState("");
  const [rotateBusy, setRotateBusy] = useState(false);
  const [rotateError, setRotateError] = useState<string | null>(null);
  const { runWithReauth } = useReauth();
  const session = useSession();
  // Para saber si se puede invitar a un lector vinculado y reenviar su invitación.
  const roles = useApiQuery<RoleView[]>("/roles");
  const canInviteWeb = canAssignRole(session, roles.data, "lector_vinculado");
  const canResendWeb = can(session, "admin.invitations.resend") && canInviteWeb;
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<ConfirmRequest | null>(null);
  const [editing, setEditing] = useState<ServiceAccountView | null>(null);
  const [editRole, setEditRole] = useState("reader");
  const [editGrants, setEditGrants] = useState<Grant[]>([]);
  // null: la cuenta tiene permisos limitados a pozos y se edita con el editor detallado.
  const [editMatrix, setEditMatrix] = useState<PermissionMatrix | null>(null);
  const [editPreset, setEditPreset] = useState<Preset>("custom");
  const [editAllWells, setEditAllWells] = useState(false);
  const [editCascade, setEditCascade] = useState(false);
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editRoleNotice, setEditRoleNotice] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [savedCredential, setSavedCredential] = useState(false);

  const trimmedName = name.trim();
  const nameProblem = accountNameProblem(trimmedName, data ?? []);
  // Etapas del alta: nombre, permisos, pozos y opciones con el envío en la última.
  const createLastStage = 3;
  const createStageIndex = Math.min(createStage, createLastStage);
  const createNameOk = Boolean(trimmedName) && !nameProblem;
  const createPermissionsOk = !isEmpty(matrix);
  const createPermissionsDone = createPermissionsOk && permissionsTouched;
  // Opciones: todas son opcionales, pero lo que se escribe debe cumplir las reglas del servidor.
  const credentialMax = Math.max(0, 56 - name.length);
  const credentialOk =
    !credential ||
    (credential.length >= 15 &&
      credential.length <= credentialMax &&
      /^[A-Za-z0-9._-]*$/.test(credential) &&
      credential === credentialConfirm);
  const graceNumber = Number(graceDays);
  const graceOk = !replacesId || (graceDays.trim() !== "" && Number.isInteger(graceNumber) && graceNumber >= 0 && graceNumber <= 90);
  const createOptionsOk = credentialOk && graceOk;
  const replacedName = (data ?? []).find((account) => account.id === replacesId)?.name ?? "otra cuenta";
  const optionChoices = [
    canDelete(matrix) && cascade ? "Borrado en cascada" : null,
    credential ? "Credencial propia" : null,
    replacesId ? `Reemplaza a ${replacedName}, ${graceDays} días` : null,
  ].filter((item): item is string => Boolean(item));
  const optionsSummary = optionChoices.length ? optionChoices.join(" · ") : "Sin cambios";
  const editCanDelete = editMatrix
    ? canDelete(editMatrix)
    : editRole !== "reader" && editGrants.some((grant) => grant.action === "delete");

  async function create(event: FormEvent) {
    event.preventDefault();
    // Enter en una etapa intermedia avanza a la siguiente; solo la última crea la cuenta.
    if (createStageIndex < createLastStage) {
      // Cada etapa avanza solo cuando el usuario la completó; el preajuste no cuenta como elección.
      const ready =
        createStageIndex === 0 ? createNameOk : createStageIndex === 1 ? createPermissionsDone : scopeTouched;
      if (ready) setCreateStage(createStageIndex + 1);
      return;
    }
    if (!createOptionsOk) {
      setFormError(
        "Revise las opciones: la credencial debe tener de 15 a " +
          credentialMax +
          " caracteres, sin acentos, y coincidir con su repetición; los días de gracia van de 0 a 90.",
      );
      return;
    }
    if (nameProblem) {
      setFormError(nameProblem);
      return;
    }
    if (isEmpty(matrix)) {
      setFormError("Elija al menos un permiso.");
      return;
    }
    if (credential && credential !== credentialConfirm) {
      setFormError("La credencial y su repetición no coinciden.");
      return;
    }
    setBusy(true);
    setFormError(null);
    setCreated(null);
    setRotated(null);
    try {
      const result = await runWithReauth(() =>
        api<CreatedAccount>("/service-accounts", {
          method: "POST",
          body: JSON.stringify({
            name: trimmedName,
            // El rol se deduce de los permisos: el servidor exige "writer" para escribir o borrar.
            role: roleForMatrix(matrix),
            grants: grantsFromMatrix(matrix),
            // null = todos los pozos; lista vacía = solo los pozos que la cuenta cree.
            well_scope: allWells ? null : [],
            can_cascade_delete: canDelete(matrix) ? cascade : false,
            replaces_account_id: replacesId || null,
            replacement_grace_days: replacesId ? Number(graceDays) : undefined,
            credential: credential || undefined,
          }),
        }),
      );
      setCreated(result);
      setSavedCredential(false);
      setCreating(false);
      setName("");
      setAllWells(false);
      setCascade(false);
      setReplacesId("");
      setGraceDays("7");
      setCredential("");
      setCredentialConfirm("");
      setMatrix(presetMatrix("read"));
      setPreset("read");
      reload();
    } catch (caught) {
      setFormError(caught instanceof ApiError ? caught.message : "No se pudo crear la cuenta.");
    } finally {
      setBusy(false);
    }
  }

  async function toggle(account: ServiceAccountView) {
    setActionError(null);
    try {
      await api<ServiceAccountView>(`/service-accounts/${account.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !account.enabled }),
      });
      reload();
    } catch (caught) {
      setActionError(caught instanceof ApiError ? caught.message : "No se pudo actualizar la cuenta.");
    }
  }

  function disable(account: ServiceAccountView) {
    setConfirming({
      title: `Deshabilitar «${account.name}»`,
      description: "La cuenta deja de autenticarse hasta que la habilite de nuevo.",
      confirmLabel: "Deshabilitar cuenta",
      tone: "warn",
      run: () => toggle(account),
    });
  }

  function rotate(account: ServiceAccountView) {
    setRotating(account);
    setRotateCredential("");
    setRotateConfirm("");
    setRotateError(null);
  }

  function closeRotate() {
    if (rotateBusy) return;
    setRotating(null);
  }

  async function submitRotate(event: FormEvent) {
    event.preventDefault();
    if (!rotating) return;
    if (rotateCredential && rotateCredential !== rotateConfirm) {
      setRotateError("La credencial y su repetición no coinciden.");
      return;
    }
    setRotateBusy(true);
    setRotateError(null);
    try {
      const result = await api<CredentialView>(`/service-accounts/${rotating.id}/rotate-credential`, {
        method: "POST",
        body: rotateCredential ? JSON.stringify({ credential: rotateCredential }) : undefined,
      });
      setCreated(null);
      setRotated({ name: rotating.name, secret: result.secret });
      setRotating(null);
      reload();
    } catch (caught) {
      setRotateError(caught instanceof ApiError ? caught.message : "No se pudo rotar la credencial.");
    } finally {
      setRotateBusy(false);
    }
  }

  function onDeleted(result: ServiceAccountDeleted) {
    setDeleting(null);
    setActionError(null);
    setDeletedNotice(result);
    reload();
  }

  function revoke(account: ServiceAccountView) {
    setConfirming({
      title: `Revocar la credencial de «${account.name}»`,
      description:
        "La cuenta deja de autenticarse hasta que se genere una credencial nueva. Esta acción no se puede deshacer.",
      confirmLabel: "Revocar credencial",
      tone: "danger",
      run: () => revokeNow(account),
    });
  }

  async function revokeNow(account: ServiceAccountView) {
    setActionError(null);
    try {
      await api(`/service-accounts/${account.id}/revoke-credential`, { method: "POST" });
      setRotated(null);
      reload();
    } catch (caught) {
      setActionError(caught instanceof ApiError ? caught.message : "No se pudo revocar la credencial.");
    }
  }

  function changeEditRole(next: string) {
    setEditRole(next);
    const fitted = fitGrantsToRole(next, editGrants);
    setEditGrants(fitted.grants);
    setEditRoleNotice(conversionNotice(fitted.changed));
  }

  function openEdit(account: ServiceAccountView) {
    setEditing(account);
    setEditRole(account.role);
    setEditGrants(account.grants);
    const asMatrix = matrixFromGrants(account.grants);
    setEditMatrix(asMatrix);
    setEditPreset(asMatrix ? presetOf(asMatrix) : "custom");
    setEditAllWells(account.well_scope === null);
    setEditCascade(account.can_cascade_delete);
    setEditError(null);
    setEditRoleNotice(null);
  }

  function closeEdit() {
    if (editBusy) return;
    setEditing(null);
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    setEditBusy(true);
    setEditError(null);
    try {
      // El alcance solo se envía si cambió: crece al crear pozos, nunca se asigna a mano.
      // "Todos los pozos" se guarda como null; "ninguno" como lista vacía.
      const scopeChanged = editAllWells !== (editing.well_scope === null);
      if (editMatrix && isEmpty(editMatrix)) {
        setEditError("Elija al menos un permiso.");
        setEditBusy(false);
        return;
      }
      const body: { role: string; grants: Grant[]; well_scope?: null | []; can_cascade_delete?: boolean } = editMatrix
        ? { role: roleForMatrix(editMatrix), grants: grantsFromMatrix(editMatrix) }
        : { role: editRole, grants: editGrants };
      if (scopeChanged) {
        body.well_scope = editAllWells ? null : [];
      }
      const cascadeAllowed = editCanDelete && editCascade;
      if (cascadeAllowed !== editing.can_cascade_delete) {
        body.can_cascade_delete = cascadeAllowed;
      }
      await api<ServiceAccountView>(`/service-accounts/${editing.id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      setEditing(null);
      reload();
    } catch (caught) {
      setEditError(caught instanceof ApiError ? caught.message : "No se pudo guardar la cuenta.");
    } finally {
      setEditBusy(false);
    }
  }

  async function loadWebAccess(account: ServiceAccountView) {
    setWebLoading(true);
    try {
      const result = await api<WebAccessListView>(`/service-accounts/${account.id}/web-access`);
      setWebUsers(result.users);
      setWebInvitations(result.invitations);
    } catch (caught) {
      setWebError(caught instanceof ApiError ? caught.message : "No se pudieron cargar las personas con acceso.");
    } finally {
      setWebLoading(false);
    }
  }

  function openWebAccess(account: ServiceAccountView) {
    setWebAccount(account);
    setWebEmail("");
    setWebError(null);
    setWebMessage(null);
    setWebUsers([]);
    setWebInvitations([]);
    void loadWebAccess(account);
  }

  function closeWebAccess() {
    setWebAccount(null);
    setWebRemoving(null);
  }

  async function inviteWebAccess(event: FormEvent) {
    event.preventDefault();
    if (!webAccount) return;
    setWebBusy(true);
    setWebError(null);
    setWebMessage(null);
    try {
      const invitation = await runWithReauth(() =>
        api<InvitationView>(`/service-accounts/${webAccount.id}/web-access`, {
          method: "POST",
          body: JSON.stringify({ email: webEmail.trim() }),
        }),
      );
      setWebMessage(`Invitación enviada a ${invitation.email}. Vence en 72 horas.`);
      setWebEmail("");
      await loadWebAccess(webAccount);
    } catch (caught) {
      setWebError(caught instanceof ApiError ? caught.message : "No se pudo crear la invitación.");
    } finally {
      setWebBusy(false);
    }
  }

  async function resendWebInvitation(item: WebAccessInvitationView) {
    if (!webAccount) return;
    setWebBusy(true);
    setWebError(null);
    setWebMessage(null);
    try {
      const result = await runWithReauth(() =>
        api<InvitationView>(`/invitations/${item.id}/resend`, { method: "POST" }),
      );
      setWebMessage(`Invitación reenviada a ${result.email}. La anterior dejó de ser válida.`);
      await loadWebAccess(webAccount);
    } catch (caught) {
      setWebError(caught instanceof ApiError ? caught.message : "No se pudo reenviar la invitación.");
    } finally {
      setWebBusy(false);
    }
  }

  async function cancelWebInvitation() {
    if (!webAccount || !webCancelling) return;
    setWebBusy(true);
    setWebError(null);
    try {
      await runWithReauth(() => api(`/invitations/${webCancelling.id}/revoke`, { method: "POST" }));
      setWebMessage(`Invitación cancelada para ${webCancelling.email}.`);
      setWebCancelling(null);
      await loadWebAccess(webAccount);
    } catch (caught) {
      setWebError(caught instanceof ApiError ? caught.message : "No se pudo cancelar la invitación.");
    } finally {
      setWebBusy(false);
    }
  }

  async function removeWebAccess() {
    if (!webAccount || !webRemoving) return;
    setWebBusy(true);
    setWebError(null);
    try {
      const result = await runWithReauth(() =>
        api<MessageView>(`/service-accounts/${webAccount.id}/web-access/${webRemoving.id}`, {
          method: "DELETE",
        }),
      );
      setWebMessage(result.message);
      setWebRemoving(null);
      await loadWebAccess(webAccount);
    } catch (caught) {
      setWebError(caught instanceof ApiError ? caught.message : "No se pudo quitar el acceso.");
    } finally {
      setWebBusy(false);
    }
  }

  function runConfirmed() {
    const request = confirming;
    setConfirming(null);
    void request?.run();
  }

  return (
    <div className={styles.stack}>
      {webAccount ? (
        <>
          <ModalDialog titleId="web-access-title" wide busy={webBusy} onClose={closeWebAccess}>
            <h2 id="web-access-title" className={dialogStyles.title}>
              Acceso web a «{webAccount.name}»
            </h2>
            <p className={dialogStyles.text}>
              Las personas invitadas entran a la interfaz web y ven solo los pozos que crea esta cuenta, en modo
              lectura.
            </p>
            {webError ? <Alert>{webError}</Alert> : null}
            {webMessage ? <Alert tone="ok">{webMessage}</Alert> : null}
            <div className={styles.stack}>
              <span className={styles.groupLabel}>Invitaciones pendientes</span>
              {webLoading ? (
                <p className={styles.faint}>Cargando…</p>
              ) : webInvitations.length > 0 ? (
                <div className={styles.tableWrap}>
                  <table className={[styles.table, styles.stackRows].join(" ")}>
                    <tbody>
                      {webInvitations.map((item) => {
                        const expired = new Date(item.expires_at).getTime() < Date.now();
                        return (
                          <tr key={item.id}>
                            <td className={styles.wrap}>{item.email}</td>
                            <td>
                              <StatusBadge
                                status={expired ? "danger" : "neutral"}
                                label={expired ? "Vencida" : "Pendiente"}
                              />
                            </td>
                            <td className={styles.faint}>Vence {formatDateTime(item.expires_at)}</td>
                            <td>
                              <div className={styles.actions}>
                                {canResendWeb ? (
                                  <Button size="sm" disabled={webBusy} onClick={() => void resendWebInvitation(item)}>
                                    Reenviar
                                  </Button>
                                ) : null}
                                <Button
                                  size="sm"
                                  variant="danger"
                                  disabled={webBusy}
                                  onClick={() => setWebCancelling(item)}
                                >
                                  Cancelar invitación
                                </Button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className={styles.faint}>No hay invitaciones pendientes.</p>
              )}
              <span className={styles.groupLabel}>Personas con acceso</span>
              {webLoading ? (
                <p className={styles.faint}>Cargando…</p>
              ) : webUsers.length > 0 ? (
                <div className={styles.tableWrap}>
                  <table className={[styles.table, styles.stackRows].join(" ")}>
                    <tbody>
                      {webUsers.map((user) => (
                        <tr key={user.id}>
                          <td className={styles.wrap}>{user.email}</td>
                          <td>
                            <StatusBadge
                              status={user.enabled ? "ok" : "danger"}
                              label={user.enabled ? "Activa" : "Deshabilitada"}
                            />
                          </td>
                          <td>
                            <Button size="sm" variant="danger" disabled={webBusy} onClick={() => setWebRemoving(user)}>
                              Quitar acceso
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className={styles.faint}>Nadie tiene acceso web todavía.</p>
              )}
            </div>
            <form className={dialogStyles.form} onSubmit={inviteWebAccess}>
              {canInviteWeb ? (
                <Field
                  label="Correo de la persona"
                  htmlFor="web-access-email"
                  hint="Recibe una invitación que vence en 72 horas."
                >
                  <Input
                    id="web-access-email"
                    type="email"
                    required
                    data-initial-focus
                    value={webEmail}
                    onChange={(event) => setWebEmail(event.target.value)}
                  />
                </Field>
              ) : (
                <p className={styles.faint}>
                  Invitar a una persona requiere tener todos los permisos del lector vinculado.
                </p>
              )}
              <div className={dialogStyles.actions}>
                <Button variant="ghost" disabled={webBusy} onClick={closeWebAccess}>
                  Cerrar
                </Button>
                {canInviteWeb ? (
                  <Button type="submit" variant="primary" disabled={webBusy || !webEmail.trim()}>
                    {webBusy ? "Enviando…" : "Invitar"}
                  </Button>
                ) : null}
              </div>
            </form>
          </ModalDialog>
          {webCancelling ? (
            <ConfirmDialog
              title="Cancelar invitación"
              description={`La invitación enviada a ${webCancelling.email} dejará de ser válida.`}
              confirmLabel="Cancelar invitación"
              tone="danger"
              busy={webBusy}
              onConfirm={() => void cancelWebInvitation()}
              onCancel={() => setWebCancelling(null)}
            />
          ) : null}
          {webRemoving ? (
            <ConfirmDialog
              title="Quitar acceso web"
              description={`${webRemoving.email} dejará de ver los datos de «${webAccount.name}». Sus sesiones se cerrarán.`}
              confirmLabel="Quitar acceso"
              tone="danger"
              busy={webBusy}
              onConfirm={() => void removeWebAccess()}
              onCancel={() => setWebRemoving(null)}
            />
          ) : null}
        </>
      ) : null}

      {rotating ? (
        <ModalDialog titleId="rotate-title" wide busy={rotateBusy} onClose={closeRotate}>
          <h2 id="rotate-title" className={dialogStyles.title}>
            Rotar la credencial de «{rotating.name}»
          </h2>
          <p className={dialogStyles.text}>
            La credencial actual deja de funcionar de inmediato. Déjela vacía para que el servidor genere una nueva; esa
            sí se muestra una sola vez.
          </p>
          {rotateError ? <Alert>{rotateError}</Alert> : null}
          <form className={dialogStyles.form} onSubmit={submitRotate}>
            <Field
              label="Credencial propia (opcional)"
              htmlFor="rotate-credential"
              hint={ownCredentialMax(rotating.name) >= 15 ? `15 caracteres mínimo; letras, números, punto, guion y guion bajo. Máximo ${ownCredentialMax(rotating.name)} para este nombre.` : "Con este nombre no cabe una credencial propia: el servidor generará una."}
            >
              <PasswordInput
                id="rotate-credential"
                data-initial-focus=""
                autoComplete="new-password"
                minLength={15}
                maxLength={ownCredentialMax(rotating.name)}
                disabled={ownCredentialMax(rotating.name) < 15}
                pattern="[A-Za-z0-9._\-]*"
                value={rotateCredential}
                onChange={(event) => setRotateCredential(event.target.value)}
              />
            </Field>
            {rotateCredential ? (
              <Field label="Repetir credencial" htmlFor="rotate-credential-confirm">
                <PasswordInput
                  id="rotate-credential-confirm"
                  autoComplete="new-password"
                  value={rotateConfirm}
                  onChange={(event) => setRotateConfirm(event.target.value)}
                />
              </Field>
            ) : null}
            <div className={dialogStyles.actions}>
              <Button type="button" variant="ghost" onClick={closeRotate} disabled={rotateBusy}>
                Cancelar
              </Button>
              <Button type="submit" variant="primary" disabled={rotateBusy}>
                {rotateBusy ? "Rotando…" : "Rotar credencial"}
              </Button>
            </div>
          </form>
        </ModalDialog>
      ) : null}
      {editing ? (
        <ModalDialog titleId="edit-account-title" wide busy={editBusy} onClose={closeEdit}>
          <h2 id="edit-account-title" className={dialogStyles.title}>
            Editar «{editing.name}»
          </h2>
          <p className={dialogStyles.text}>
            Cambiar lo que puede hacer la cuenta y los pozos que ve. Aplica desde su próxima petición.
          </p>
          {editError ? <Alert>{editError}</Alert> : null}
          <form className={dialogStyles.form} onSubmit={saveEdit}>
            {editMatrix ? (
              <ServicePermissions
                idPrefix="edit"
                matrix={editMatrix}
                preset={editPreset}
                onChange={(next, nextPreset) => {
                  setEditMatrix(next);
                  setEditPreset(nextPreset);
                }}
              />
            ) : (
              <>
                <Alert tone="info">
                  Esta cuenta tiene permisos limitados a pozos concretos, así que se editan permiso por permiso.
                </Alert>
                <Field label="Rol" htmlFor="edit-role">
                  <Select
                    id="edit-role"
                    data-initial-focus=""
                    value={editRole}
                    onChange={(event) => changeEditRole(event.target.value)}
                  >
                    {SERVICE_ROLES.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <div>
                  <span className={styles.groupLabel}>Permisos</span>
                  {editRoleNotice ? (
                    <div className={views.grantNotice}>
                      <Alert tone="info">{editRoleNotice}</Alert>
                    </div>
                  ) : null}
                  <GrantEditor grants={editGrants} onChange={setEditGrants} role={editRole} />
                </div>
              </>
            )}
            <WellScopeChoice name="edit-scope" allWells={editAllWells} onChange={setEditAllWells} />
            <CascadeChoice
              id="edit-cascade"
              allowed={editCanDelete}
              checked={editCascade}
              onChange={setEditCascade}
            />
            <div className={dialogStyles.actions}>
              <Button type="button" variant="ghost" onClick={closeEdit} disabled={editBusy}>
                Cancelar
              </Button>
              <Button type="submit" variant="primary" disabled={editBusy}>
                {editBusy ? "Guardando…" : "Guardar cambios"}
              </Button>
            </div>
          </form>
        </ModalDialog>
      ) : null}
      {deleting ? (
        <DeleteServiceAccountDialog account={deleting} onClose={() => setDeleting(null)} onDeleted={onDeleted} />
      ) : null}
      {confirming ? (
        <ConfirmDialog
          title={confirming.title}
          description={confirming.description}
          confirmLabel={confirming.confirmLabel}
          tone={confirming.tone}
          onConfirm={runConfirmed}
          onCancel={() => setConfirming(null)}
        />
      ) : null}
      <PageHeader
        title="Cuentas de servicio"
        description="Los programas que usan la API WITSML. Cada uno tiene su credencial, sus permisos y sus pozos."
        actions={
          <Button
            variant="primary"
            onClick={() => {
              setFormError(null);
              setCreateStage(0);
              setScopeTouched(false);
              setPermissionsTouched(false);
              setCreating(true);
            }}
          >
            Nueva cuenta
          </Button>
        }
      />

      {error ? <Alert>{error.message}</Alert> : null}
      {actionError ? <Alert>{actionError}</Alert> : null}
      {deletedNotice ? (
        <Alert tone="ok">
          Se eliminó la cuenta «{deletedNotice.name}».{" "}
          {deletedNotice.released_objects > 0 ? (
            <>
              {deletedNotice.released_objects === 1
                ? "1 objeto quedó sin asignar."
                : `${deletedNotice.released_objects} objetos quedaron sin asignar.`}{" "}
              <Link to="/admin/objects?owner=none">Ver objetos sin asignar</Link>
            </>
          ) : null}
        </Alert>
      ) : null}

      {created && !created.credential.secret ? (
        <Alert tone="ok">
          Cuenta <strong>{created.account.name}</strong> creada. {created.credential.message}
        </Alert>
      ) : null}

      {created?.credential.secret ? (
        <ModalDialog
          titleId="created-account-title"
          wide
          onClose={() => {
            // Cerrar sin confirmar haría perder la credencial: solo se cierra con "Listo".
            if (savedCredential) setCreated(null);
          }}
        >
          <h2 id="created-account-title" className={dialogStyles.title}>
            Cuenta «{created.account.name}» creada
          </h2>
          <p className={dialogStyles.text}>
            Configure el programa con estos datos. La credencial no volverá a mostrarse; si se pierde, habrá que
            generar otra.
          </p>
          <ConnectionDetails username={created.account.name} secret={created.credential.secret} />
          <label className={views.check}>
            <input
              type="checkbox"
              data-initial-focus
              checked={savedCredential}
              onChange={(event) => setSavedCredential(event.target.checked)}
            />
            Ya guardé la credencial en un lugar seguro
          </label>
          <div className={dialogStyles.actions}>
            <Button variant="primary" disabled={!savedCredential} onClick={() => setCreated(null)}>
              Listo
            </Button>
          </div>
        </ModalDialog>
      ) : null}

      {rotated ? (
        <Alert tone="warn">
          Nueva credencial para <strong>{rotated.name}</strong>. La anterior ya no funciona.
          {rotated.secret ? <SecretBox secret={rotated.secret} /> : " Se guardó la credencial que usted definió."}
        </Alert>
      ) : null}

      <section className={views.listBlock}>
        <div className={styles.stack}>
          <div className={views.toolbar}>
            <h2>
              {loading && !data
                ? "Cargando…"
                : error
                  ? "Cuentas"
                  : `${data?.length ?? 0} ${data?.length === 1 ? "cuenta" : "cuentas"}`}
            </h2>
            <div className={views.toolbarActions}>
              <Button size="sm" variant="ghost" onClick={reload} disabled={loading}>
                Actualizar
              </Button>
            </div>
          </div>
          {loading && !data ? (
            <Skeleton rows={3} label="Cargando cuentas de servicio" />
          ) : (
            <div className={styles.tableWrap}>
              <table className={[styles.table, views.fixedTable, views.wrapText].join(" ")}>
                <colgroup>
                  <col style={{ width: "24%" }} />
                  <col style={{ width: "32%" }} />
                  <col style={{ width: "14%" }} />
                  <col style={{ width: "16%" }} />
                  <col style={{ width: "14%" }} />
                  <col style={{ width: "120px" }} />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">Cuenta</th>
                    <th scope="col">Permisos</th>
                    <th scope="col">Pozos</th>
                    <th scope="col">Estado</th>
                    <th scope="col">Último uso</th>
                    <th scope="col">
                      <span className={styles.faint}>Acciones</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data && data.length > 0 ? (
                    data.map((account) => {
                      const replacement = account.replaced_by_id
                        ? (data.find((other) => other.id === account.replaced_by_id)?.name ?? "otra cuenta")
                        : null;
                      return (
                        <tr key={account.id}>
                          <td>
                            <span className={views.cellTitle} title={account.name}>
                              {account.name}
                            </span>
                            <span className={views.cellSub}>{roleLabel(account.role)}</span>
                          </td>
                          <td data-label="Permisos">
                            <ul className={views.lines}>
                              {grantSummary(account.grants).map((line) => (
                                <li key={line}>{line}</li>
                              ))}
                            </ul>
                          </td>
                          <td data-label="Pozos">
                            {account.well_scope === null ? (
                              "Todos"
                            ) : account.well_scope.length === 0 ? (
                              <span className={styles.faint}>Ninguno aún</span>
                            ) : (
                              <span title={account.well_scope.join(", ")}>
                                {account.well_scope.length} {account.well_scope.length === 1 ? "pozo" : "pozos"}
                              </span>
                            )}
                            <span className={views.cellSub}>
                              {account.well_scope === null ? "incluye los futuros" : "solo los que crea"}
                            </span>
                          </td>
                          <td data-label="Estado">
                            <StatusBadge
                              status={account.archived_at ? "neutral" : account.enabled ? "ok" : "danger"}
                              label={account.archived_at ? "Archivada" : account.enabled ? "Activa" : "Deshabilitada"}
                            />
                            {account.archived_at && account.purge_at ? (
                              <span className={views.cellSub}>Se elimina el {formatDateTime(account.purge_at)}</span>
                            ) : null}
                            {account.can_cascade_delete ? (
                              <span className={views.cellSub}>Borra en cascada</span>
                            ) : null}
                            {replacement ? (
                              <span
                                className={views.cellSub}
                                title={
                                  account.replacement_expires_at
                                    ? `Se retira el ${formatDateTime(account.replacement_expires_at)}`
                                    : undefined
                                }
                              >
                                Reemplazada por {replacement}
                              </span>
                            ) : null}
                          </td>
                          <td data-label="Último uso">
                            <span className={views.cellText}>
                              {account.last_used_at ? (
                                <time dateTime={account.last_used_at} title={formatDateTime(account.last_used_at)}>
                                  {relativeTime(account.last_used_at)}
                                </time>
                              ) : (
                                "Nunca"
                              )}
                            </span>
                          </td>
                          <td className={views.actionsCell}>
                            {account.archived_at ? (
                              <ActionMenu
                                subject={account.name}
                                items={[
                                  { label: "Eliminar cuenta", danger: true, onSelect: () => setDeleting(account) },
                                ]}
                              />
                            ) : (
                              <ActionMenu
                                subject={account.name}
                                items={[
                                  { label: "Editar permisos", onSelect: () => openEdit(account) },
                                  { label: "Acceso web", onSelect: () => openWebAccess(account) },
                                  {
                                    label: account.enabled ? "Deshabilitar" : "Habilitar",
                                    onSelect: () => (account.enabled ? disable(account) : toggle(account)),
                                  },
                                  { label: "Rotar credencial", onSelect: () => rotate(account) },
                                  { label: "Revocar credencial", danger: true, onSelect: () => revoke(account) },
                                  { label: "Eliminar cuenta", danger: true, onSelect: () => setDeleting(account) },
                                ]}
                              />
                            )}
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <QueryEmptyRow
                      colSpan={6}
                      query={{ loading, error }}
                      empty="Aún no hay cuentas de servicio. Cree la primera con «Nueva cuenta»."
                    />
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {creating ? (
        <ModalDialog titleId="create-account-title" wide busy={busy} onClose={() => setCreating(false)}>
          <h2 id="create-account-title" className={dialogStyles.title}>
            Nueva cuenta de servicio
          </h2>
          <p className={dialogStyles.text}>
            Un programa usa esta cuenta para conectarse a la API WITSML. Al crearla verá su credencial una sola vez.
          </p>
          {formError ? <Alert>{formError}</Alert> : null}
          <form className={styles.form} onSubmit={create}>
            <StageFlow
              title="Antes de crear la cuenta"
              current={createStageIndex}
              onGo={setCreateStage}
              stages={[
                {
                  id: "name",
                  label: "Nombre",
                  done: createNameOk,
                  summary: trimmedName,
                  hint: "Es el usuario con el que el programa entra a WITSML.",
                  body: (
                    <>
            <Field
              label="Nombre"
              htmlFor="account-name"
              hint={
                trimmedName && nameProblem
                  ? undefined
                  : "Es el usuario con el que el programa se conecta a la API WITSML. 3 a 64 caracteres: letras sin acento, números, punto, guion y guion bajo."
              }
              valid={Boolean(trimmedName) && !nameProblem}
            >
              <Input
                id="account-name"
                data-initial-focus
                required
                minLength={3}
                maxLength={64}
                autoComplete="off"
                spellCheck={false}
                placeholder="por ejemplo, perforacion.norte"
                aria-invalid={Boolean(trimmedName && nameProblem) || undefined}
                aria-describedby={trimmedName && nameProblem ? "account-name-problem" : undefined}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            {trimmedName && nameProblem ? (
              <span id="account-name-problem" className={views.fieldError}>
                {nameProblem}
              </span>
            ) : null}
                    </>
                  ),
                },
                {
                  id: "permissions",
                  label: "Permisos",
                  done: createPermissionsDone,
                  summary: `${grantsFromMatrix(matrix).length} permiso(s)${permissionsTouched ? "" : " (predeterminado)"}`,
                  hint: "Elija qué puede leer, escribir o borrar el programa.",
                  body: (
                    <>
            <div onClickCapture={() => setPermissionsTouched(true)}>
              <ServicePermissions
                idPrefix="create"
                matrix={matrix}
                preset={preset}
                onChange={(next, nextPreset) => {
                  setMatrix(next);
                  setPreset(nextPreset);
                  setPermissionsTouched(true);
                  if (!canDelete(next)) setCascade(false);
                }}
              />
            </div>
                    </>
                  ),
                },
                {
                  id: "scope",
                  label: "Pozos",
                  done: scopeTouched,
                  summary: `${allWells ? "Todos los pozos" : "Solo los que crea"}${scopeTouched ? "" : " (predeterminado)"}`,
                  hint: "Recomendado: empiece con los pozos que la cuenta crea.",
                  body: (
                    <>
            <div onClickCapture={() => setScopeTouched(true)}>
              <WellScopeChoice
                name="create-scope"
                allWells={allWells}
                onChange={(value) => {
                  setAllWells(value);
                  setScopeTouched(true);
                }}
              />
            </div>
                    </>
                  ),
                },
                {
                  id: "options",
                  label: "Opciones",
                  done: createOptionsOk,
                  optional: true,
                  summary: optionsSummary,
                  hint: "Todo es opcional: puede crear la cuenta sin tocar estas opciones.",
                  body: (
                    <>
            <div className={styles.form}>
                <CascadeChoice id="create-cascade" allowed={canDelete(matrix)} checked={cascade} onChange={setCascade} />
                <Field
                  label="Credencial (opcional)"
                  htmlFor="account-credential"
                  hint={`Vacía: el servidor genera una y la muestra una vez. Mínimo 15 caracteres; letras, números, punto, guion y guion bajo. Usuario y credencial juntos: máximo 57 caracteres (${Math.max(0, 56 - name.length)} para este nombre).`}
                >
                  <PasswordInput
                    id="account-credential"
                    autoComplete="new-password"
                    minLength={15}
                    maxLength={Math.max(0, 56 - name.length)}
                    pattern="[A-Za-z0-9._\-]*"
                    value={credential}
                    onChange={(event) => setCredential(event.target.value)}
                  />
                </Field>
                {credential ? (
                  <Field label="Repetir credencial" htmlFor="account-credential-confirm">
                    <PasswordInput
                      id="account-credential-confirm"
                      autoComplete="new-password"
                      value={credentialConfirm}
                      onChange={(event) => setCredentialConfirm(event.target.value)}
                    />
                  </Field>
                ) : null}
                <Field
                  label="Reemplaza a una cuenta existente"
                  hint="Opcional. La cuenta anterior sigue activa durante el periodo de gracia y luego se retira."
                  htmlFor="account-replaces"
                >
                  <Select
                    id="account-replaces"
                    value={replacesId}
                    onChange={(event) => setReplacesId(event.target.value)}
                  >
                    <option value="">Ninguna</option>
                    {(data ?? [])
                      .filter((account) => !account.replaced_by_id && !account.archived_at)
                      .map((account) => (
                        <option key={account.id} value={account.id}>
                          {account.name}
                        </option>
                      ))}
                  </Select>
                </Field>
                {replacesId ? (
                  <Field label="Días de gracia" hint="De 0 a 90. Por defecto, 7." htmlFor="account-grace">
                    <Input
                      id="account-grace"
                      type="number"
                      min={0}
                      max={90}
                      value={graceDays}
                      onChange={(event) => setGraceDays(event.target.value)}
                    />
                  </Field>
                ) : null}
            </div>
                    </>
                  ),
                },
              ]}
              actions={
            <div className={dialogStyles.actions}>
              <Button type="button" variant="ghost" onClick={() => setCreating(false)} disabled={busy}>
                Cancelar
              </Button>
              <Button type="submit" variant="primary" disabled={busy || !createOptionsOk}>
                {busy ? "Creando…" : "Crear cuenta"}
              </Button>
            </div>
              }
            />
          </form>
        </ModalDialog>
      ) : null}
    </div>
  );
}

/** Motivo por el que el nombre no sirve, o null. Repite las reglas del servidor para avisar antes de enviar. */
function accountNameProblem(name: string, accounts: ServiceAccountView[]): string | null {
  if (!name) return "Escriba un nombre.";
  if (name.length < 3) return "Use al menos 3 caracteres.";
  if (name.length > 64) return "Use como máximo 64 caracteres.";
  if (!/^[A-Za-z0-9._-]+$/.test(name)) {
    return "Solo letras sin acento, números, punto, guion y guion bajo; sin espacios.";
  }
  const same = accounts.find((account) => account.name.toLowerCase() === name.toLowerCase());
  if (same) {
    return same.name === name
      ? "Ya existe una cuenta con ese nombre."
      : `Ya existe «${same.name}»; un nombre que solo cambia mayúsculas se confunde fácilmente.`;
  }
  return null;
}

/** Permiso de borrado en cascada; solo tiene efecto si la cuenta puede borrar. */
function CascadeChoice({
  id,
  allowed,
  checked,
  onChange,
}: {
  id: string;
  allowed: boolean;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div>
      <label className={styles.groupLabel} htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          checked={checked && allowed}
          disabled={!allowed}
          aria-describedby={`${id}-hint`}
          onChange={(event) => onChange(event.target.checked)}
        />{" "}
        Permitir borrado en cascada
      </label>
      <p id={`${id}-hint`} className={styles.faint}>
        {allowed
          ? "Con cascadedDelete=true, borrar un pozo borra también todo lo que contiene. Sin este permiso, esa petición devuelve error."
          : "Solo para cuentas que pueden borrar."}
      </p>
    </div>
  );
}

/** Alcance de pozos: los que crea la propia cuenta (recomendado) o todos. */
function WellScopeChoice({
  name,
  allWells,
  onChange,
}: {
  name: string;
  allWells: boolean;
  onChange: (allWells: boolean) => void;
}) {
  return (
    <fieldset className={views.choiceGroup}>
      <legend>Pozos que ve</legend>
      <label className={views.choice}>
        <input type="radio" name={name} checked={!allWells} onChange={() => onChange(false)} />
        <span>
          <strong>Solo los que crea</strong>
          <span>Recomendado. Empieza sin pozos y ve los que ella misma da de alta.</span>
        </span>
      </label>
      <label className={views.choice}>
        <input type="radio" name={name} checked={allWells} onChange={() => onChange(true)} />
        <span>
          <strong>Todos los pozos</strong>
          <span>Incluye los de otras cuentas y los que se creen después.</span>
        </span>
      </label>
    </fieldset>
  );
}

/** Datos de conexión de una cuenta recién creada, con botón para copiarlos juntos. */
function ConnectionDetails({ username, secret }: { username: string; secret: string }) {
  const endpoint = `${window.location.origin}/witsml`;
  const [copied, setCopied] = useState(false);
  const text = `Servicio WITSML: ${endpoint}\nUsuario: ${username}\nCredencial: ${secret}`;
  return (
    <div className={views.connection}>
      <dl>
        <dt>Servicio WITSML</dt>
        <dd>
          <code>{endpoint}</code>
        </dd>
        <dt>Usuario</dt>
        <dd>
          <code>{username}</code>
        </dd>
        <dt>Credencial</dt>
        <dd>
          <SecretBox secret={secret} />
        </dd>
      </dl>
      <div>
        <Button
          size="sm"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          {copied ? "Datos copiados" : "Copiar los tres datos"}
        </Button>
      </div>
    </div>
  );
}
