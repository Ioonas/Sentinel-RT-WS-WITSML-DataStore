import { useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Field, FieldGroup, Input, Select } from "@/components/ui";
import { TimeZoneField } from "@/components/TimeZoneField";
import { TIME_ZONE_PATTERN } from "@/lib/timeZones";
import { ModalDialog } from "@/components/Dialog";
import { useReauth } from "@/components/Reauth";
import dialogStyles from "@/components/Dialog.module.css";
import {
  ApiError,
  api,
  type MessageView,
  type ObjectOverviewView,
  type ObjectOwnerView,
  type ObjectView,
} from "@/lib/api";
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
  const [uidCopied, setUidCopied] = useState(false);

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
        queda en ChangeLog y en auditoría, y nunca es en cascada. No se puede restaurar.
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
          <div className={css.uidBox}>
            <span className={dialogStyles.text}>
              Uid del objeto: <code id="delete-uid">{target.uid}</code>
            </span>
            <Button variant="ghost" size="sm" onClick={() => copyUid(target.uid, setUidCopied)}>
              {uidCopied ? "Copiado" : "Copiar uid"}
            </Button>
          </div>
          <Field label="Para confirmar, escriba el uid" htmlFor="delete-confirmation">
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

export type SavedChange = {
  target: ObjectView;
  changes: Record<string, string>;
  before: Record<string, string>;
  sensitive: boolean;
};

/** Campos de la cuenta vinculada: los descriptivos no piden reautenticación; los sensibles sí. */
export const DESCRIPTIVE_EDIT_FIELDS = ["name"] as const;
export const SENSITIVE_EDIT_FIELDS = [
  { key: "field", label: "Campo" },
  { key: "country", label: "País" },
  { key: "operator", label: "Operadora" },
  { key: "timeZone", label: "Zona horaria" },
] as const;
const SENSITIVE_KEYS: readonly string[] = SENSITIVE_EDIT_FIELDS.map((item) => item.key);

export function copyUid(uid: string, setCopied: (value: boolean) => void) {
  navigator.clipboard
    ?.writeText(uid)
    .then(() => setCopied(true))
    .catch(() => setCopied(false));
}

export function EditObjectDialog({
  target,
  onClose,
  onSaved,
}: {
  target: ObjectView;
  onClose: () => void;
  onSaved: (change: SavedChange) => void;
}) {
  const { runWithReauth } = useReauth();
  const [original, setOriginal] = useState<Record<string, string> | null>(null);
  const [available, setAvailable] = useState<readonly string[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<ObjectOverviewView>(objectApiPath(target, "/overview"))
      .then((view) => {
        if (cancelled) return;
        // El servidor devuelve todos los campos editables del tipo; "" significa dato ausente.
        const editable = view.editable ?? {};
        const keys = ["name", ...SENSITIVE_EDIT_FIELDS.map((item) => item.key)].filter(
          (key) => key in editable,
        );
        const current: Record<string, string> = Object.fromEntries(
          keys.map((key) => [key, editable[key] ?? ""]),
        );
        setAvailable(keys);
        setOriginal(current);
        setValues(current);
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setLoadError(caught instanceof ApiError ? caught.message : "No se pudieron cargar los datos del objeto.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [target]);

  const changedKeys = original
    ? Object.keys(values).filter((key) => values[key] !== original[key])
    : [];
  const sensitive = changedKeys.some((key) => SENSITIVE_KEYS.includes(key));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!original || changedKeys.length === 0) return;
    const changes = Object.fromEntries(changedKeys.map((key) => [key, values[key]]));
    const before = Object.fromEntries(changedKeys.map((key) => [key, original[key]]));
    setBusy(true);
    setError(null);
    try {
      await runWithReauth(() =>
        api<ObjectView>(objectApiPath(target), {
          method: "PATCH",
          body: JSON.stringify({ changes, reason }),
        }),
      );
      onSaved({ target, changes, before, sensitive });
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "No se pudo guardar el cambio.");
    } finally {
      setBusy(false);
    }
  }

  const ready = original !== null && changedKeys.length > 0 && reason.trim().length >= 5;

  return (
    <ModalDialog
      titleId="edit-object-title"
      descriptionId="edit-object-description"
      busy={busy}
      onClose={onClose}
    >
      <h2 id="edit-object-title" className={dialogStyles.title}>
        Editar {typeLabel(target.object_type).toLowerCase()}
      </h2>
      <p id="edit-object-description" className={dialogStyles.text}>
        <strong>{subjectOf(target)}</strong>. Cada cambio queda en auditoría y se puede deshacer
        durante 10 segundos desde el aviso que aparece al guardar.
      </p>

      {loadError ? <Alert>{loadError}</Alert> : null}
      {original === null && !loadError ? <p className={dialogStyles.text}>Cargando datos…</p> : null}

      {original !== null ? (
        <form className={dialogStyles.form} onSubmit={submit}>
          <Field label="Nombre" htmlFor="edit-name">
            <Input
              id="edit-name"
              data-initial-focus
              maxLength={64}
              value={values.name ?? ""}
              onChange={(event) => setValues({ ...values, name: event.target.value })}
            />
          </Field>
          {SENSITIVE_EDIT_FIELDS.some((item) => available.includes(item.key)) ? (
          <fieldset className={css.sensitiveFields}>
            <legend>Datos sensibles</legend>
            <p className={css.faint}>
              Cambiarlos pide reautenticación reciente. Un campo vacío se quita del pozo; WITSML no
              admite valores vacíos.
            </p>
            {SENSITIVE_EDIT_FIELDS.filter((item) => available.includes(item.key)).map((item) =>
              item.key === "timeZone" ? (
                <FieldGroup
                  key={item.key}
                  label={item.label}
                  labelId="edit-timeZone-label"
                  valid={TIME_ZONE_PATTERN.test(values.timeZone ?? "")}
                  hint="Elija una zona de la lista o escriba un desfase como -06:00. Vacío quita el dato."
                >
                  <TimeZoneField
                    id="edit-timeZone"
                    labelId="edit-timeZone-label"
                    value={values.timeZone ?? ""}
                    invalid={Boolean(values.timeZone) && !TIME_ZONE_PATTERN.test(values.timeZone)}
                    onChange={(next) => setValues({ ...values, timeZone: next })}
                  />
                </FieldGroup>
              ) : (
                <Field key={item.key} label={item.label} htmlFor={`edit-${item.key}`}>
                  <Input
                    id={`edit-${item.key}`}
                    maxLength={64}
                    value={values[item.key] ?? ""}
                    onChange={(event) => setValues({ ...values, [item.key]: event.target.value })}
                  />
                </Field>
              ),
            )}
          </fieldset>
          ) : null}

          <Field label="Motivo del cambio" htmlFor="edit-reason" hint="Queda en auditoría. Mínimo 5 caracteres.">
            <Input
              id="edit-reason"
              required
              minLength={5}
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>

          {changedKeys.length > 0 ? (
            <p className={dialogStyles.text}>
              Se cambiará: {changedKeys.map((key) => fieldLabel(key)).join(", ")}
              {sensitive ? " (incluye datos sensibles)" : ""}.
            </p>
          ) : (
            <p className={css.faint}>No hay cambios por guardar.</p>
          )}
          {error ? <Alert>{error}</Alert> : null}
          <div className={dialogStyles.actions}>
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              Cancelar
            </Button>
            <Button type="submit" disabled={busy || !ready}>
              {busy ? "Guardando…" : "Guardar cambio"}
            </Button>
          </div>
        </form>
      ) : null}
    </ModalDialog>
  );
}

export function fieldLabel(key: string): string {
  if (key === "name") return "nombre";
  return SENSITIVE_EDIT_FIELDS.find((item) => item.key === key)?.label.toLowerCase() ?? key;
}


/** Alta de pozo por la cuenta vinculada: el pozo queda a nombre de su cuenta de servicio. */
export function ScopedWellDialog({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (created: ObjectView) => void;
}) {
  const [uid, setUid] = useState("");
  const [name, setName] = useState("");
  const [timeZone, setTimeZone] = useState("-06:00");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ready =
    name.trim().length > 0 && TIME_ZONE_PATTERN.test(timeZone.trim()) && reason.trim().length >= 5;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const created = await api<ObjectView>("/objects/well/scoped", {
        method: "POST",
        body: JSON.stringify({
          uid: uid.trim() || null,
          name: name.trim(),
          details: { timeZone: timeZone.trim() },
          reason,
        }),
      });
      onDone(created);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "No se pudo dar de alta el pozo.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalDialog titleId="scoped-well-title" descriptionId="scoped-well-description" busy={busy} onClose={onClose}>
      <h2 id="scoped-well-title" className={dialogStyles.title}>
        Dar de alta un pozo
      </h2>
      <p id="scoped-well-description" className={dialogStyles.text}>
        El pozo queda a nombre de su cuenta de servicio y dentro de su alcance. El alta queda en auditoría con
        su motivo. Si no indica un uid, el sistema asigna uno.
      </p>
      <form className={dialogStyles.form} onSubmit={submit}>
        <Field label="Nombre" htmlFor="scoped-well-name" hint="Hasta 64 caracteres.">
          <Input
            id="scoped-well-name"
            data-initial-focus
            required
            maxLength={64}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="Uid (opcional)" htmlFor="scoped-well-uid">
          <Input id="scoped-well-uid" maxLength={64} value={uid} onChange={(event) => setUid(event.target.value)} />
        </Field>
        <FieldGroup
          label="Zona horaria"
          labelId="scoped-well-tz-label"
          valid={TIME_ZONE_PATTERN.test(timeZone)}
          hint="Elija una zona de la lista o escriba un desfase como -06:00."
        >
          <TimeZoneField
            id="scoped-well-tz"
            labelId="scoped-well-tz-label"
            value={timeZone}
            invalid={Boolean(timeZone) && !TIME_ZONE_PATTERN.test(timeZone)}
            onChange={setTimeZone}
          />
        </FieldGroup>
        <Field label="Motivo del alta" htmlFor="scoped-well-reason" hint="Queda en auditoría. Mínimo 5 caracteres.">
          <Input
            id="scoped-well-reason"
            required
            minLength={5}
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        {error ? <Alert>{error}</Alert> : null}
        <div className={dialogStyles.actions}>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy || !ready}>
            {busy ? "Dando de alta…" : "Dar de alta"}
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}
