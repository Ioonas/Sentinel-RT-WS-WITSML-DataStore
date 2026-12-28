import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router";
import { Alert, Button, Field, FieldGroup, Input, PageHeader, Select } from "@/components/ui";
import { TimeZoneField } from "@/components/TimeZoneField";
import { Link } from "@/components/navigation";
import { useReauth } from "@/components/Reauth";
import { ApiError, api, type ObjectOwnerView, type ObjectView, type SessionView } from "@/lib/api";
import { useApiQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";
import {
  WELLBORE_SHAPE,
  WELLBORE_TYPE,
  WELL_PURPOSE,
  WELL_STATUS,
  browserTimeZone,
  objectKey,
  type Choice,
} from "../objectLabels";
import css from "../objects.module.css";

type Kind = "well" | "wellbore";

const WELL_DETAILS = ["field", "country", "operator", "timeZone", "statusWell", "purposeWell"] as const;
const WELLBORE_DETAILS = ["number", "typeWellbore", "shape", "statusWellbore", "purposeWellbore"] as const;
const TIME_ZONE_PATTERN = /^(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

const KINDS: { value: Kind; title: string; text: string }[] = [
  {
    value: "well",
    title: "Pozo",
    text: "Raíz de la jerarquía. Agrupa pozos laterales y todo lo que cuelga de ellos.",
  },
  {
    value: "wellbore",
    title: "Pozo lateral",
    text: "Trayecto perforado dentro de un pozo. Ahí se cargan registros y trayectorias.",
  },
];

function ChoiceSelect({
  id,
  value,
  choices,
  onChange,
}: {
  id: string;
  value: string;
  choices: Choice[];
  onChange: (value: string) => void;
}) {
  return (
    <Select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">Sin indicar</option>
      {choices.map((choice) => (
        <option key={choice.value} value={choice.value}>
          {choice.label}
        </option>
      ))}
    </Select>
  );
}

export default function NewObjectPage() {
  const [params] = useSearchParams();
  const { runWithReauth } = useReauth();
  const profile = useApiQuery<SessionView>("/profile");
  const allowed = can(profile.data, "admin.objects.write");

  const [kind, setKind] = useState<Kind>(params.get("type") === "wellbore" ? "wellbore" : "well");
  const [owner, setOwner] = useState(params.get("owner") ?? "");
  const [parent, setParent] = useState(params.get("well") ?? "");
  const [name, setName] = useState("");
  const [uid, setUid] = useState("");
  const [details, setDetails] = useState<Record<string, string>>({});
  const [showDetails, setShowDetails] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<ObjectView | null>(null);

  const owners = useApiQuery<ObjectOwnerView[]>(allowed ? "/objects/owners" : null);
  const wells = useApiQuery<ObjectView[]>(
    allowed && kind === "wellbore"
      ? `/objects?${new URLSearchParams({ objectType: "well", limit: "1000", ...(owner ? { owner } : {}) })}`
      : null,
  );
  const wellOptions = useMemo(
    () => [...(wells.data ?? [])].sort((a, b) => (a.name || a.uid).localeCompare(b.name || b.uid, "es")),
    [wells.data],
  );
  const parentWell = wellOptions.find((item) => item.uid === parent) ?? null;

  // Si se eligió el pozo antes que la cuenta, la cuenta es la del pozo.
  useEffect(() => {
    if (!owner && parentWell?.owner_id) setOwner(parentWell.owner_id);
  }, [owner, parentWell]);

  // Comprueba en segundo plano si el uid ya existe en esa cuenta (y en ese pozo).
  const [uidTaken, setUidTaken] = useState<boolean | null>(null);
  useEffect(() => {
    setUidTaken(null);
    const value = uid.trim();
    if (!value || !owner || (kind === "wellbore" && !parent)) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const search = new URLSearchParams({ objectType: kind, uid: value, owner, limit: "1" });
      if (kind === "wellbore") search.set("uid_well", parent);
      api<ObjectView[]>(`/objects?${search}`)
        .then((found) => {
          if (!cancelled) setUidTaken(found.length > 0);
        })
        .catch(() => {
          if (!cancelled) setUidTaken(null);
        });
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [uid, owner, parent, kind]);

  const detailKeys: readonly string[] = kind === "well" ? WELL_DETAILS : WELLBORE_DETAILS;
  const filledDetails = Object.fromEntries(
    Object.entries(details).filter(([key, value]) => detailKeys.includes(key) && value.trim()),
  );
  const needsTimeZone =
    kind === "well" && Object.keys(filledDetails).some((key) => key !== "timeZone") && !filledDetails.timeZone;
  const badTimeZone = kind === "well" && !!filledDetails.timeZone && !TIME_ZONE_PATTERN.test(filledDetails.timeZone);

  const missing: string[] = [];
  if (!owner) missing.push("la cuenta dueña");
  if (kind === "wellbore" && !parent) missing.push("el pozo");
  if (!name.trim()) missing.push("el nombre");
  const ready = missing.length === 0 && uidTaken !== true && !needsTimeZone && !badTimeZone;

  function setDetail(key: string, value: string) {
    setDetails((current) => {
      const next = { ...current, [key]: value };
      // WITSML exige la zona horaria en cuanto el pozo lleva datos; se propone la del navegador.
      if (kind === "well" && key !== "timeZone" && value && !next.timeZone) next.timeZone = browserTimeZone();
      return next;
    });
  }

  function chooseKind(next: Kind) {
    setKind(next);
    setError(null);
    setUidTaken(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const result = await runWithReauth(() =>
        api<ObjectView>(`/objects/${kind}`, {
          method: "POST",
          body: JSON.stringify({
            uid: uid.trim() || null,
            name: name.trim(),
            uid_well: kind === "wellbore" ? parent : null,
            owner_id: owner,
            details: filledDetails,
          }),
        }),
      );
      setCreated(result);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "No se pudo crear el objeto.");
    } finally {
      setBusy(false);
    }
  }

  function startAnother(nextKind: Kind, nextParent = "") {
    setCreated(null);
    setKind(nextKind);
    setParent(nextParent);
    setName("");
    setUid("");
    setDetails({});
    setShowDetails(false);
    setError(null);
  }

  const ownerLabel = owners.data?.find((item) => item.id === owner)?.name;
  const kindLabel = kind === "well" ? "pozo" : "pozo lateral";

  if (profile.data && !allowed) {
    return (
      <div className={css.createPage}>
        <PageHeader title="Crear objeto" description="Alta de pozos y pozos laterales en el Store." />
        <Alert>Su cuenta no tiene permiso para crear objetos. Pídalo a un administrador.</Alert>
        <Link href="/admin/objects">Volver a Objetos WITSML</Link>
      </div>
    );
  }

  if (created) {
    const createdKind = created.object_type === "well" ? "Pozo" : "Pozo lateral";
    return (
      <div className={css.createPage}>
        <PageHeader title="Crear objeto" />
        <section className={css.done} aria-live="polite">
          <h2>{createdKind} creado</h2>
          <p>
            <strong>{created.name || created.uid}</strong> con uid <code>{created.uid}</code> ya está en el Store
            {ownerLabel ? (
              <>
                {" "}
                y pertenece a <strong>{ownerLabel}</strong>
              </>
            ) : null}
            . El alta quedó en auditoría.
          </p>
          <div className={css.doneActions}>
            <Link className={css.primaryLink} href={`/admin/objects?obj=${encodeURIComponent(objectKey(created))}`}>
              Ver en el inventario
            </Link>
            {created.object_type === "well" ? (
              <Button onClick={() => startAnother("wellbore", created.uid)}>Crear un pozo lateral en este pozo</Button>
            ) : (
              <Button onClick={() => startAnother("wellbore", created.uid_well ?? "")}>
                Crear otro pozo lateral en el mismo pozo
              </Button>
            )}
            <Button variant="ghost" onClick={() => startAnother(created.object_type as Kind)}>
              Crear otro {created.object_type === "well" ? "pozo" : "pozo lateral"}
            </Button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className={css.createPage}>
      <PageHeader
        title="Crear objeto"
        description="Alta directa en el Store, con las mismas validaciones XSD que WMLS_AddToStore. Pide confirmar su identidad y queda en auditoría."
        actions={<Link href="/admin/objects">Volver al inventario</Link>}
      />

      <form className={css.createLayout} onSubmit={submit} noValidate>
        <div className={css.createForm}>
          <fieldset className={css.fieldset}>
            <legend>Qué va a crear</legend>
            <div className={css.kindCards} role="radiogroup" aria-label="Tipo de objeto">
              {KINDS.map((option) => (
                <label key={option.value} className={css.kindCard} data-checked={kind === option.value || undefined}>
                  <input
                    type="radio"
                    name="kind"
                    value={option.value}
                    checked={kind === option.value}
                    onChange={() => chooseKind(option.value)}
                  />
                  <strong>{option.title}</strong>
                  <span>{option.text}</span>
                </label>
              ))}
            </div>
            <p className={css.faint}>
              Los registros, registros de lodo y trayectorias los envían las cuentas por WITSML; no se crean desde aquí.
            </p>
          </fieldset>

          <fieldset className={css.fieldset}>
            <legend>A quién pertenece</legend>
            <div className={css.fieldGrid}>
              <Field
                label="Cuenta dueña"
                htmlFor="create-owner"
                hint="Solo esa cuenta verá y modificará el objeto por WITSML."
              >
                <Select
                  id="create-owner"
                  required
                  value={owner}
                  onChange={(event) => {
                    setOwner(event.target.value);
                    setParent("");
                  }}
                >
                  <option value="">Seleccione una cuenta…</option>
                  {(owners.data ?? []).map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                      {item.enabled ? "" : " (deshabilitada)"}
                    </option>
                  ))}
                </Select>
              </Field>
              {kind === "wellbore" ? (
                <Field
                  label="Pozo"
                  htmlFor="create-parent"
                  hint={owner ? "Pozos de la cuenta elegida." : "Puede elegir el pozo primero; la cuenta se toma de él."}
                >
                  <Select id="create-parent" required value={parent} onChange={(event) => setParent(event.target.value)}>
                    <option value="">
                      {wells.loading ? "Cargando pozos…" : wellOptions.length ? "Seleccione un pozo…" : "Esta cuenta no tiene pozos"}
                    </option>
                    {wellOptions.map((item) => (
                      <option key={`${item.owner_id}:${item.uid}`} value={item.uid}>
                        {item.name ? `${item.name} · ${item.uid}` : item.uid}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}
            </div>
          </fieldset>

          <fieldset className={css.fieldset}>
            <legend>Identificación</legend>
            <div className={css.fieldGrid}>
              <Field label="Nombre" htmlFor="create-name" hint="Hasta 64 caracteres.">
                <Input
                  id="create-name"
                  required
                  maxLength={64}
                  autoComplete="off"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field
                label="uid (opcional)"
                htmlFor="create-uid"
                hint={
                  uidTaken
                    ? `Ya existe un ${kindLabel} con ese uid en esta cuenta.`
                    : uidTaken === false
                      ? "Disponible."
                      : "Si lo deja vacío, el sistema genera uno."
                }
              >
                <Input
                  id="create-uid"
                  maxLength={64}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={uidTaken === true || undefined}
                  value={uid}
                  onChange={(event) => setUid(event.target.value)}
                />
              </Field>
            </div>
          </fieldset>

          <fieldset className={css.fieldset}>
            <legend>
              <button
                type="button"
                className={css.disclosure}
                aria-expanded={showDetails}
                aria-controls="create-details"
                onClick={() => setShowDetails((value) => !value)}
              >
                Datos del {kindLabel} <span className={css.faint}>opcional</span>
              </button>
            </legend>
            {showDetails ? (
              <div id="create-details" className={css.fieldGrid}>
                {kind === "well" ? (
                  <>
                    <Field label="Campo" htmlFor="d-field">
                      <Input id="d-field" maxLength={64} value={details.field ?? ""} onChange={(e) => setDetail("field", e.target.value)} />
                    </Field>
                    <Field label="País" htmlFor="d-country">
                      <Input id="d-country" maxLength={32} value={details.country ?? ""} onChange={(e) => setDetail("country", e.target.value)} />
                    </Field>
                    <Field label="Operadora" htmlFor="d-operator">
                      <Input id="d-operator" maxLength={64} value={details.operator ?? ""} onChange={(e) => setDetail("operator", e.target.value)} />
                    </Field>
                    <FieldGroup
                      label="Zona horaria"
                      labelId="d-timezone-label"
                      valid={!!details.timeZone && !badTimeZone}
                      hint={
                        badTimeZone
                          ? "Elija una zona de la lista o escriba un desfase como -06:00."
                          : needsTimeZone
                            ? "WITSML la exige cuando el pozo lleva datos. Elija una zona de la lista o escriba un desfase."
                            : "Elija una zona de la lista o escriba un desfase como -06:00."
                      }
                    >
                      <TimeZoneField
                        id="d-timezone"
                        labelId="d-timezone-label"
                        value={details.timeZone ?? ""}
                        invalid={badTimeZone || needsTimeZone}
                        onChange={(next) => setDetail("timeZone", next)}
                      />
                    </FieldGroup>
                    <Field label="Estado del pozo" htmlFor="d-status">
                      <ChoiceSelect id="d-status" value={details.statusWell ?? ""} choices={WELL_STATUS} onChange={(v) => setDetail("statusWell", v)} />
                    </Field>
                    <Field label="Propósito" htmlFor="d-purpose">
                      <ChoiceSelect id="d-purpose" value={details.purposeWell ?? ""} choices={WELL_PURPOSE} onChange={(v) => setDetail("purposeWell", v)} />
                    </Field>
                  </>
                ) : (
                  <>
                    <Field label="Número del operador" htmlFor="d-number">
                      <Input id="d-number" maxLength={32} value={details.number ?? ""} onChange={(e) => setDetail("number", e.target.value)} />
                    </Field>
                    <Field label="Tipo" htmlFor="d-type">
                      <ChoiceSelect id="d-type" value={details.typeWellbore ?? ""} choices={WELLBORE_TYPE} onChange={(v) => setDetail("typeWellbore", v)} />
                    </Field>
                    <Field label="Forma" htmlFor="d-shape">
                      <ChoiceSelect id="d-shape" value={details.shape ?? ""} choices={WELLBORE_SHAPE} onChange={(v) => setDetail("shape", v)} />
                    </Field>
                    <Field label="Estado" htmlFor="d-wb-status">
                      <ChoiceSelect id="d-wb-status" value={details.statusWellbore ?? ""} choices={WELL_STATUS} onChange={(v) => setDetail("statusWellbore", v)} />
                    </Field>
                    <Field label="Propósito" htmlFor="d-wb-purpose">
                      <ChoiceSelect id="d-wb-purpose" value={details.purposeWellbore ?? ""} choices={WELL_PURPOSE} onChange={(v) => setDetail("purposeWellbore", v)} />
                    </Field>
                  </>
                )}
              </div>
            ) : null}
          </fieldset>
        </div>

        <aside className={css.preview} aria-label="Resumen">
          <h2>Resumen</h2>
          <ol className={css.previewTrail}>
            <li data-empty={!ownerLabel || undefined}>
              <span>Cuenta</span>
              {ownerLabel ?? "Sin elegir"}
            </li>
            {kind === "wellbore" ? (
              <li data-empty={!parentWell || undefined}>
                <span>Pozo</span>
                {parentWell ? parentWell.name || parentWell.uid : "Sin elegir"}
              </li>
            ) : null}
            <li data-new>
              <span>{kind === "well" ? "Nuevo pozo" : "Nuevo pozo lateral"}</span>
              {name.trim() || "Sin nombre"}
              <code>{uid.trim() || "uid automático"}</code>
            </li>
          </ol>
          {Object.keys(filledDetails).length > 0 ? (
            <p className={css.faint}>
              Con {Object.keys(filledDetails).length} {Object.keys(filledDetails).length === 1 ? "dato" : "datos"} adicionales.
            </p>
          ) : null}

          {error ? <Alert>{error}</Alert> : null}
          {missing.length > 0 ? <p className={css.faint}>Falta {missing.join(", ")}.</p> : null}

          <Button type="submit" variant="primary" disabled={!ready || busy}>
            {busy ? "Creando…" : `Crear ${kindLabel}`}
          </Button>
        </aside>
      </form>
    </div>
  );
}
