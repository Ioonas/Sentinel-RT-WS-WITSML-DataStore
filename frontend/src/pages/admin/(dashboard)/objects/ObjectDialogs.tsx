import { useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { ModalDialog } from "@/components/Dialog";
import { useReauth } from "@/components/Reauth";
import dialogStyles from "@/components/Dialog.module.css";
import { ApiError, api, type MessageView, type ObjectOwnerView, type ObjectView } from "@/lib/api";
import { objectApiPath, typeLabel } from "./objectLabels";
import css from "./objects.module.css";

function subjectOf(item: ObjectView): string {
  return item.name ? `${item.name} (${item.uid})` : item.uid;
}

export function AssignOwnerDialog({
  target,
  owners,
  onClose,
  onDone,
}: {
  target: ObjectView;
  owners: ObjectOwnerView[];
  onClose: () => void;
  onDone: (updated: ObjectView, ownerName: string) => void;
}) {
  const { runWithReauth } = useReauth();
  const [owner, setOwner] = useState(target.owner_id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unchanged = owner === (target.owner_id ?? "");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!owner || unchanged) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await runWithReauth(() =>
        api<ObjectView>(`/objects/${target.object_type}/owner`, {
          method: "POST",
          body: JSON.stringify({
            uid: target.uid,
            uid_well: target.uid_well,
            uid_wellbore: target.uid_wellbore,
            current_owner: target.owner_id ?? "none",
            owner_id: owner,
          }),
        }),
      );
      onDone(updated, owners.find((item) => item.id === owner)?.name ?? "la cuenta indicada");
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "No se pudo asignar el objeto.");
    } finally {
      setBusy(false);
    }
  }

  const movesChildren = target.object_type === "well" || target.object_type === "wellbore";

  return (
    <ModalDialog
      titleId="assign-object-title"
      descriptionId="assign-object-description"
      busy={busy}
      onClose={onClose}
    >
      <h2 id="assign-object-title" className={dialogStyles.title}>
        Cambiar cuenta dueña
      </h2>
      <p id="assign-object-description" className={dialogStyles.text}>
        {typeLabel(target.object_type)} <strong>{subjectOf(target)}</strong>.{" "}
        {movesChildren
          ? "Todo lo que cuelga de él (pozos laterales, registros y trayectorias) se mueve con él."
          : "Solo se mueve este objeto."}{" "}
        Si la cuenta elegida ya tiene un objeto con el mismo uid, el cambio se rechaza.
      </p>
      <form className={dialogStyles.form} onSubmit={submit}>
        <Field label="Nueva cuenta dueña" htmlFor="assign-owner">
          <Select
            id="assign-owner"
            data-initial-focus
            required
            value={owner}
            onChange={(event) => setOwner(event.target.value)}
          >
            <option value="">Seleccione una cuenta…</option>
            {owners.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
                {account.enabled ? "" : " (deshabilitada)"}
                {account.id === target.owner_id ? " · actual" : ""}
              </option>
            ))}
          </Select>
        </Field>
        {error ? <Alert>{error}</Alert> : null}
        <div className={dialogStyles.actions}>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !owner || unchanged}>
            {busy ? "Cambiando…" : "Cambiar cuenta dueña"}
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}

export function DeleteObjectDialog({
  target,
  onClose,
  onDone,
  onOpenDependency,
}: {
  target: ObjectView;
  onClose: () => void;
  onDone: (message: string) => void;
  onOpenDependency?: (type: string, uid: string) => void;
}) {
  const { runWithReauth } = useReauth();
  const [dependencies, setDependencies] = useState<string[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<string[]>(objectApiPath(target, "/dependencies"))
      .then((result) => {
        if (!cancelled) setDependencies(result);
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setLoadError(caught instanceof ApiError ? caught.message : "No se pudieron comprobar las dependencias.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [target]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await runWithReauth(() =>
        api<MessageView>(objectApiPath(target, "/delete"), {
          method: "POST",
          body: JSON.stringify({ reason, confirmation }),
        }),
      );
      onDone(result.message);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "No se pudo eliminar el objeto.");
    } finally {
      setBusy(false);
    }
  }

  const blocked = dependencies !== null && dependencies.length > 0;

  return (
    <ModalDialog
      titleId="delete-object-title"
      descriptionId="delete-object-description"
      role="alertdialog"
      tone="danger"
      busy={busy}
      onClose={onClose}
    >
      <h2 id="delete-object-title" className={dialogStyles.title}>
        Eliminar {typeLabel(target.object_type).toLowerCase()}
      </h2>
      <p id="delete-object-description" className={dialogStyles.text}>
        <strong>{subjectOf(target)}</strong> dejará de existir para las cuentas WITSML. El borrado
        queda en ChangeLog y en auditoría, y nunca es en cascada.
      </p>

      {loadError ? <Alert>{loadError}</Alert> : null}
      {dependencies === null && !loadError ? <p className={dialogStyles.text}>Comprobando dependencias…</p> : null}

      {blocked ? (
        <div className={dialogStyles.text}>
          <p>
            Antes hay que eliminar {dependencies.length === 1 ? "el objeto que depende" : `los ${dependencies.length} objetos que dependen`} de este:
          </p>
          <ul className={css.dependencyList}>
            {dependencies.slice(0, 12).map((dependency) => {
              const [type, ...rest] = dependency.split(":");
              const uid = rest.join(":");
              return (
                <li key={dependency}>
                  <span className={css.typeTag}>{typeLabel(type)}</span>
                  {onOpenDependency ? (
                    <button type="button" className={css.linkButton} onClick={() => onOpenDependency(type, uid)}>
                      <code>{uid}</code>
                    </button>
                  ) : (
                    <code>{uid}</code>
                  )}
                </li>
              );
            })}
          </ul>
          {dependencies.length > 12 ? <p className={css.faint}>y {dependencies.length - 12} más.</p> : null}
          <div className={dialogStyles.actions}>
            <Button variant="ghost" onClick={onClose}>
              Cerrar
            </Button>
          </div>
        </div>
      ) : null}

      {dependencies !== null && !blocked ? (
        <form className={dialogStyles.form} onSubmit={submit}>
          <Field label="Motivo" htmlFor="delete-reason" hint="Queda en auditoría. Mínimo 5 caracteres.">
            <Input
              id="delete-reason"
              data-initial-focus
              required
              minLength={5}
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
          <Field label="Para confirmar, escriba el uid" htmlFor="delete-confirmation" hint={target.uid}>
            <Input
              id="delete-confirmation"
              required
              autoComplete="off"
              spellCheck={false}
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
            />
          </Field>
          {error ? <Alert>{error}</Alert> : null}
          <div className={dialogStyles.actions}>
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              Cancelar
            </Button>
            <Button
              type="submit"
              variant="danger"
              disabled={busy || confirmation.trim() !== target.uid || reason.trim().length < 5}
            >
              {busy ? "Eliminando…" : "Eliminar"}
            </Button>
          </div>
        </form>
      ) : null}
    </ModalDialog>
  );
}
