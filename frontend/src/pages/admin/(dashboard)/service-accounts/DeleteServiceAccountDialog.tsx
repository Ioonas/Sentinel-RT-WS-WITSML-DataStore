import { useEffect, useRef, useState, type FormEvent } from "react";
import { ModalDialog } from "@/components/Dialog";
import dialogStyles from "@/components/Dialog.module.css";
import { Alert, Button, Field, PasswordInput, Spinner } from "@/components/ui";
import {
  ApiError,
  api,
  type ServiceAccountDeleted,
  type ServiceAccountDeletionImpact,
  type ServiceAccountView,
} from "@/lib/api";
import views from "../views.module.css";

function objectsLine(count: number): string {
  if (count === 0) return "La cuenta no tiene objetos WITSML.";
  return count === 1
    ? "1 objeto WITSML quedará sin asignar. No se borra: podrá reasignarlo en Objetos WITSML."
    : `${count} objetos WITSML quedarán sin asignar. No se borran: podrá reasignarlos en Objetos WITSML.`;
}

/**
 * Elimina una cuenta de servicio. Siempre pide la contraseña de quien la elimina,
 * aunque haya confirmado hace poco: no se puede deshacer.
 */
export function DeleteServiceAccountDialog({
  account,
  onClose,
  onDeleted,
}: {
  account: ServiceAccountView;
  onClose: () => void;
  onDeleted: (result: ServiceAccountDeleted) => void;
}) {
  const [impact, setImpact] = useState<ServiceAccountDeletionImpact | null>(null);
  const [impactError, setImpactError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api<ServiceAccountDeletionImpact>(`/service-accounts/${account.id}/deletion-impact`)
      .then((result) => active && setImpact(result))
      .catch((caught: unknown) => {
        if (active) {
          setImpactError(caught instanceof ApiError ? caught.message : "No se pudo revisar la cuenta.");
        }
      });
    return () => {
      active = false;
    };
  }, [account.id]);

  const blocked = (impact?.linked_users.length ?? 0) > 0;
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // Si no se puede eliminar, el campo se deshabilita: el foco pasa a Cancelar para no perderse.
    if (blocked) cancelRef.current?.focus();
  }, [blocked]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!password) {
      setError("Escriba su contraseña para confirmar.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api<ServiceAccountDeleted>(`/service-accounts/${account.id}`, {
        method: "DELETE",
        body: JSON.stringify({ password }),
      });
      onDeleted(result);
    } catch (caught) {
      setPassword("");
      if (caught instanceof ApiError && caught.status === 401) {
        setError("La contraseña no es correcta. La cuenta no se eliminó.");
      } else {
        setError(caught instanceof ApiError ? caught.message : "No se pudo eliminar la cuenta.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalDialog
      titleId="delete-account-title"
      descriptionId="delete-account-text"
      role="alertdialog"
      tone="danger"
      busy={busy}
      onClose={onClose}
    >
      <h2 id="delete-account-title" className={dialogStyles.title}>
        Eliminar la cuenta «{account.name}»
      </h2>
      <p id="delete-account-text" className={dialogStyles.text}>
        Se elimina de forma permanente y no se puede deshacer.
      </p>
      {impactError ? <Alert>{impactError}</Alert> : null}
      {!impact && !impactError ? <Spinner /> : null}
      {impact ? (
        <ul className={views.lines}>
          <li>La credencial deja de funcionar de inmediato.</li>
          <li>{objectsLine(impact.owned_objects)}</li>
          <li>El historial de auditoría de la cuenta se conserva.</li>
        </ul>
      ) : null}
      {blocked && impact ? (
        <Alert>
          No se puede eliminar: {impact.linked_users.length === 1 ? "esta persona tiene" : "estas personas tienen"}{" "}
          acceso web vinculado a la cuenta ({impact.linked_users.join(", ")}). Quíteles el acceso web antes de
          eliminarla.
        </Alert>
      ) : null}
      <form className={dialogStyles.form} onSubmit={submit} noValidate>
        {blocked ? null : (
          <Field label="Su contraseña" htmlFor="delete-account-password">
            <PasswordInput
              id="delete-account-password"
              autoComplete="current-password"
              data-initial-focus=""
              value={password}
              aria-describedby={error ? "delete-account-error" : undefined}
              onChange={(event) => {
                setPassword(event.target.value);
                setError(null);
              }}
            />
          </Field>
        )}
        {error ? (
          <div id="delete-account-error">
            <Alert>{error}</Alert>
          </div>
        ) : null}
        <div className={dialogStyles.actions}>
          <Button ref={cancelRef} type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" variant="danger" disabled={busy || blocked || !impact}>
            {busy ? "Eliminando…" : "Eliminar cuenta"}
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}
