import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { Alert, Button, Field, Input, PageHeader, Select } from "@/components/ui";
import { ActionMenu, type ActionMenuItem } from "@/components/ActionMenu";
import { QueryEmptyRow } from "@/components/dashboard";
import { DeniedNotice } from "@/components/Shell";
import { Link } from "@/components/navigation";
import { api, ApiError, type ObjectOwnerView, type ObjectView, type SessionView } from "@/lib/api";
import { useReauth } from "@/components/Reauth";
import { UndoToast } from "@/components/UndoToast";
import { formatDateTime } from "@/lib/format";
import { useApiQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";
import styles from "../dashboard.module.css";
import views from "../views.module.css";
import {
  AssignOwnerDialog,
  DeleteObjectDialog,
  EditObjectDialog,
  ScopedWellDialog,
  fieldLabel,
  type SavedChange,
} from "./ObjectDialogs";
import { ObjectDrawer } from "./ObjectDrawer";
import { OBJECT_TYPES, objectApiPath, objectKey, parseObjectKey, relativeTime, sameObject, typeLabel, type ObjectTarget } from "./objectLabels";
import css from "./objects.module.css";

type Target = ObjectTarget;

const FILTER_KEYS = ["type", "q", "owner", "well", "wellbore", "growing"] as const;
const BASE_LIMIT = 200;
const MAX_LIMIT = 1000;

function byName(a: { name: string | null; uid: string }, b: { name: string | null; uid: string }) {
  return (a.name || a.uid).localeCompare(b.name || b.uid, "es", {
    sensitivity: "base",
  });
}

const NARROW_QUERY = "(max-width: 760px)";

/** En pantallas angostas la tabla muestra menos columnas (se decide aquí, no con CSS,
    para que las celdas no se desacomoden respecto a los encabezados). */
function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    const media = window.matchMedia(NARROW_QUERY);
    const onChange = () => setNarrow(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

export default function ObjectsPage() {
  const [params, setParams] = useSearchParams();
  const type = params.get("type") ?? "all";
  const q = params.get("q") ?? "";
  const owner = params.get("owner") ?? "";
  const well = params.get("well") ?? "";
  const wellbore = params.get("wellbore") ?? "";
  const growing = params.get("growing") ?? "";
  const sort = params.get("sort") === "name" ? "name" : "recent";
  const limit = params.get("limit") === String(MAX_LIMIT) ? MAX_LIMIT : BASE_LIMIT;
  const selected = parseObjectKey(params.get("obj"));

  const profile = useApiQuery<SessionView>("/profile");
  const canWrite = can(profile.data, "admin.objects.write");
  const canDelete =
    can(profile.data, "admin.objects.delete") || can(profile.data, "admin.objects.delete_scoped");
  const canEdit = can(profile.data, "admin.objects.edit_scoped");
  const canCreateScoped = can(profile.data, "admin.objects.create_scoped");
  const [scopedOpen, setScopedOpen] = useState(false);
  const canAudit = can(profile.data, "admin.audit.read");
  const linked = profile.data?.linked_service_account ?? null;

  const owners = useApiQuery<ObjectOwnerView[]>("/objects/owners");
  const ownerNames = useMemo(() => new Map((owners.data ?? []).map((item) => [item.id, item.name])), [owners.data]);
  const ownerName = useCallback((id: string | null) => (id ? (ownerNames.get(id) ?? id) : "Sin asignar"), [ownerNames]);

  // Catálogos para los selectores de pozo y pozo lateral; también dan nombre a la columna Ubicación.
  const wells = useApiQuery<ObjectView[]>(
    `/objects?${new URLSearchParams({ objectType: "well", limit: String(MAX_LIMIT), ...(owner ? { owner } : {}) })}`,
  );
  const wellbores = useApiQuery<ObjectView[]>(
    well
      ? `/objects?${new URLSearchParams({ objectType: "wellbore", uid_well: well, limit: String(MAX_LIMIT) })}`
      : null,
  );
  const wellNames = useMemo(
    () => new Map((wells.data ?? []).map((item) => [item.uid.toLowerCase(), item.name || item.uid])),
    [wells.data],
  );
  const wellboreNames = useMemo(
    () => new Map((wellbores.data ?? []).map((item) => [item.uid.toLowerCase(), item.name || item.uid])),
    [wellbores.data],
  );

  // El texto se escribe libre y se aplica tras una pausa, sin botón de buscar.
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  useEffect(() => {
    if (text.trim() === q) return;
    const timer = window.setTimeout(() => update({ q: text.trim() }), 300);
    return () => window.clearTimeout(timer);
    // Con `params`, un cambio de filtros cancela la espera anterior: si no, al vaciar la búsqueda
    // la espera escribía de nuevo los filtros que se acababan de quitar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, params]);

  const queryPath = useMemo(() => {
    const search = new URLSearchParams({
      objectType: type,
      limit: String(limit),
      sort: "recent",
    });
    if (q) search.set("q", q);
    if (owner) search.set("owner", owner);
    if (growing) search.set("growing", growing);
    if (well) {
      // Un pozo no tiene pozo padre: para "pozos", el filtro de pozo es el propio uid.
      if (type === "well") search.set("uid", well);
      else search.set("uid_well", well);
    }
    if (wellbore && type !== "well") {
      if (type === "wellbore") search.set("uid", wellbore);
      else search.set("uid_wellbore", wellbore);
    }
    return `/objects?${search.toString()}`;
  }, [type, q, owner, growing, well, wellbore, limit]);
  const results = useApiQuery<ObjectView[]>(queryPath);

  // Un enlace guardado antes de que la clave incluyera la cuenta dueña no dice de qué
  // cuenta es el objeto. Si la lista visible tiene una sola coincidencia, se completa.
  useEffect(() => {
    if (!selected || selected.owner_id !== undefined || !results.data) return;
    const matches = results.data.filter((item) => sameObject(item, selected));
    if (matches.length === 1) update({ obj: objectKey(matches[0]) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results.data, params.get("obj")]);

  const rows = useMemo(() => {
    const items = [...(results.data ?? [])];
    if (sort === "name") items.sort(byName);
    return items;
  }, [results.data, sort]);

  const [message, setMessage] = useState<string | null>(null);
  const [assignTarget, setAssignTarget] = useState<ObjectView | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ObjectView | null>(null);
  const [editTarget, setEditTarget] = useState<ObjectView | null>(null);
  const [undo, setUndo] = useState<SavedChange | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const { runWithReauth } = useReauth();
  const [drawerToken, setDrawerToken] = useState(0);

  function update(changes: Record<string, string | null>) {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const [key, value] of Object.entries(changes)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        // Cambiar filtros vuelve al lote normal de resultados.
        if (!("limit" in changes) && Object.keys(changes).some((key) => FILTER_KEYS.includes(key as never))) {
          next.delete("limit");
        }
        return next;
      },
      { replace: true },
    );
  }

  function open(item: Target) {
    update({ obj: objectKey(item) });
  }

  function close() {
    update({ obj: null });
  }

  const hasFilters = FILTER_KEYS.some((key) => key !== "type" && params.get(key)) || type !== "all";
  function clearFilters() {
    setText("");
    update({ type: null, q: null, owner: null, well: null, wellbore: null, growing: null });
  }

  // Filtros de lista que no son la búsqueda ni el tipo: en móvil se pliegan tras un botón.
  const listFilters = ["owner", "well", "wellbore", "growing"].filter((key) => params.get(key)).length;
  const [filtersOpen, setFiltersOpen] = useState(false);

  // Escape cierra el detalle, salvo que haya un diálogo encima.
  useEffect(() => {
    if (!selected || assignTarget || deleteTarget) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) close();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.uid, selected?.object_type, selected?.owner_id, assignTarget, deleteTarget]);

  function showChildren(item: ObjectView) {
    if (item.object_type === "well") {
      update({
        type: "wellbore",
        well: item.uid,
        wellbore: null,
        q: null,
        growing: null,
      });
    } else {
      update({
        type: "all",
        well: item.uid_well,
        wellbore: item.uid,
        q: null,
        growing: null,
      });
    }
  }

  function openDependency(parent: ObjectView, type: string, uid: string) {
    setDeleteTarget(null);
    if (parent.object_type === "well") {
      open({
        object_type: type,
        uid,
        uid_well: parent.uid,
        uid_wellbore: null,
        owner_id: parent.owner_id,
      });
    } else {
      open({
        object_type: type,
        uid,
        uid_well: parent.uid_well,
        uid_wellbore: parent.uid,
        owner_id: parent.owner_id,
      });
    }
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setMessage(`uid ${value} copiado.`);
    } catch {
      setMessage(null);
    }
  }

  function menuItems(item: ObjectView): ActionMenuItem[] {
    const items: ActionMenuItem[] = [
      { label: "Ver detalle", onSelect: () => open(item) },
      { label: "Copiar uid", onSelect: () => copy(item.uid) },
    ];
    if (item.object_type === "well") {
      items.push({
        label: "Ver sus pozos laterales",
        onSelect: () => showChildren(item),
      });
    }
    if (item.object_type === "wellbore") {
      items.push({
        label: "Ver su contenido",
        onSelect: () => showChildren(item),
      });
    }
    if (canWrite)
      items.push({
        label: "Cambiar cuenta dueña",
        onSelect: () => setAssignTarget(item),
      });
    if (canDelete)
      items.push({
        label: "Eliminar",
        danger: true,
        onSelect: () => setDeleteTarget(item),
      });
    return items;
  }

  const showType = type === "all";
  // Con el detalle abierto, la ubicación ya se ve ahí: la tabla deja sitio a lo demás.
  const narrow = useNarrowScreen();
  const showPlace = !selected && !narrow;
  const showChanged = !narrow;
  const columns = 3 + (showPlace ? 1 : 0) + (showChanged ? 1 : 0);
  const capped = (results.data?.length ?? 0) >= limit;

  return (
    <div className={[styles.stack, selected ? css.withDrawer : ""].join(" ")}>
      <PageHeader
        title="Objetos WITSML"
        description="Pozos, pozos laterales, registros y trayectorias guardados en el Store. Seleccione una fila para ver su detalle."
        actions={
          canWrite ? (
            <Link className={css.primaryLink} href="/admin/objects/new">
              Crear objeto
            </Link>
          ) : canCreateScoped ? (
            <Button onClick={() => setScopedOpen(true)}>Dar de alta un pozo</Button>
          ) : null
        }
      />

      {linked ? (
        <Alert tone="ok">
          {canEdit || canCreateScoped || canDelete ? (
            <>
              Cuenta vinculada <strong>{linked}</strong>. Puede editar, dar de alta y eliminar pozos
              dentro de esta cuenta; cada cambio queda en auditoría con su motivo.
            </>
          ) : (
            <>
              Viendo los objetos de la cuenta de servicio <strong>{linked}</strong>. Solo lectura.
            </>
          )}
        </Alert>
      ) : null}
      <DeniedNotice />
      {message ? <Alert tone="ok">{message}</Alert> : null}
      {results.error ? <Alert>{results.error.message}</Alert> : null}

      <section className={css.filters} aria-label="Filtros">
        <div className={css.searchRow}>
          <label className={css.search}>
            <span className={css.visuallyHidden}>Buscar por nombre o uid</span>
            <Input
              type="search"
              placeholder="Buscar por nombre o uid…"
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          <div className={css.segmented} role="radiogroup" aria-label="Tipo de objeto">
            {["all", ...OBJECT_TYPES].map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={type === value}
                onClick={() =>
                  update({
                    type: value === "all" ? null : value,
                    // Un pozo lateral solo aplica a objetos que viven dentro de él.
                    ...(value === "well" ? { wellbore: null } : {}),
                  })
                }
              >
                {value === "all" ? "Todos" : typeLabel(value, true)}
              </button>
            ))}
          </div>
        </div>

        <Button
          variant="ghost"
          className={css.filtersToggle}
          aria-expanded={filtersOpen}
          aria-controls="object-list-filters"
          onClick={() => setFiltersOpen((value) => !value)}
        >
          {filtersOpen ? "Ocultar filtros" : listFilters > 0 ? `Filtros (${listFilters})` : "Filtros"}
        </Button>

        <div id="object-list-filters" className={css.filterRow} data-open={filtersOpen || undefined}>
          {!linked ? (
            <Field label="Cuenta dueña" htmlFor="filter-owner">
              <Select
                id="filter-owner"
                value={owner}
                onChange={(event) =>
                  update({
                    owner: event.target.value,
                    well: null,
                    wellbore: null,
                  })
                }
              >
                <option value="">Todas las cuentas</option>
                <option value="none">Sin asignar</option>
                {(owners.data ?? []).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                    {item.enabled ? "" : " (deshabilitada)"}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field label="Pozo" htmlFor="filter-well">
            <Select
              id="filter-well"
              value={well}
              onChange={(event) => update({ well: event.target.value, wellbore: null })}
            >
              <option value="">Todos los pozos</option>
              {[...(wells.data ?? [])].sort(byName).map((item) => (
                <option key={`${item.owner_id}:${item.uid}`} value={item.uid}>
                  {item.name ? `${item.name} · ${item.uid}` : item.uid}
                </option>
              ))}
              {well && !wellNames.has(well.toLowerCase()) ? <option value={well}>{well}</option> : null}
            </Select>
          </Field>
          <Field label="Pozo lateral" htmlFor="filter-wellbore">
            <Select
              id="filter-wellbore"
              value={wellbore}
              disabled={!well || type === "well"}
              onChange={(event) => update({ wellbore: event.target.value })}
            >
              <option value="">{well ? "Todos sus pozos laterales" : "Elija antes un pozo"}</option>
              {[...(wellbores.data ?? [])].sort(byName).map((item) => (
                <option key={item.uid} value={item.uid}>
                  {item.name ? `${item.name} · ${item.uid}` : item.uid}
                </option>
              ))}
              {wellbore && !wellboreNames.has(wellbore.toLowerCase()) ? (
                <option value={wellbore}>{wellbore}</option>
              ) : null}
            </Select>
          </Field>
          <Field label="Crecimiento" htmlFor="filter-growing">
            <Select id="filter-growing" value={growing} onChange={(event) => update({ growing: event.target.value })}>
              <option value="">Cualquiera</option>
              <option value="true">En crecimiento</option>
              <option value="false">Estables</option>
            </Select>
          </Field>
          {hasFilters ? (
            <Button
              variant="ghost"
              className={css.clear}
              onClick={clearFilters}
            >
              Limpiar filtros
            </Button>
          ) : null}
        </div>
      </section>

      <section className={css.results} aria-labelledby="results-title">
        <div className={css.resultsHead}>
          <h2 id="results-title">
            {results.loading && !results.data
              ? "Buscando…"
              : results.error
                ? "Objetos"
                : `${rows.length}${capped ? "+" : ""} ${rows.length === 1 ? "objeto" : "objetos"}`}
          </h2>
          <div className={css.resultsTools}>
            <label className={css.sortLabel}>
              Ordenar por
              <Select
                value={sort}
                onChange={(event) =>
                  update({
                    sort: event.target.value === "name" ? "name" : null,
                  })
                }
              >
                <option value="recent">Último cambio</option>
                <option value="name">Nombre</option>
              </Select>
            </label>
            <Button size="sm" variant="ghost" onClick={results.reload} disabled={results.loading}>
              {results.loading ? "Actualizando…" : "Actualizar"}
            </Button>
          </div>
        </div>

        <div className={styles.tableWrap}>
          <table className={[styles.table, views.fixedTable, css.objectsTable, showPlace ? "" : css.compactTable].join(" ")}>
            <colgroup>
              <col className={css.colObject} />
              {showPlace ? <col className={css.colPlace} /> : null}
              <col className={css.colOwner} />
              {showChanged ? <col className={css.colChanged} /> : null}
              <col className={css.colActions} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Objeto</th>
                {showPlace ? <th scope="col">Ubicación</th> : null}
                <th scope="col">Cuenta dueña</th>
                {showChanged ? <th scope="col">Último cambio</th> : null}
                <th scope="col">
                  <span className={css.visuallyHidden}>Acciones</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.length > 0 ? (
                rows.map((item) => {
                  const key = objectKey(item);
                  const isSelected = selected !== null && objectKey(selected) === key;
                  // Un pozo es la raíz: su uid_well es él mismo.
                  const wellLabel =
                    item.object_type !== "well" && item.uid_well
                      ? (wellNames.get(item.uid_well.toLowerCase()) ?? item.uid_well)
                      : null;
                  const wellboreLabel = item.uid_wellbore
                    ? (wellboreNames.get(item.uid_wellbore.toLowerCase()) ?? item.uid_wellbore)
                    : null;
                  return (
                    <tr
                      key={`${item.owner_id}:${key}`}
                      className={isSelected ? css.selectedRow : undefined}
                      onClick={(event) => {
                        // Los clics en botones o menús de la fila no abren el detalle.
                        if ((event.target as HTMLElement).closest("button, a, [role='menu']")) return;
                        open(item);
                      }}
                    >
                      <td data-label="Objeto">
                        <button
                          type="button"
                          className={css.rowTitle}
                          aria-pressed={isSelected}
                          onClick={() => open(item)}
                          title={item.name || item.uid}
                        >
                          {item.name || item.uid}
                        </button>
                        <div className={css.rowMeta}>
                          {showType ? <span className={css.typeTag}>{typeLabel(item.object_type)}</span> : null}
                          <code title={item.uid}>{item.uid}</code>
                          {item.growing ? <span className={css.growing}>En crecimiento</span> : null}
                        </div>
                      </td>
                      {showPlace ? (
                        <td data-label="Ubicación">
                          {wellLabel ? (
                            <div className={css.place}>
                              <span title={item.uid_well ?? undefined}>{wellLabel}</span>
                              {wellboreLabel ? (
                                <span className={css.placeChild} title={item.uid_wellbore ?? undefined}>
                                  {wellboreLabel}
                                </span>
                              ) : null}
                            </div>
                          ) : (
                            <span className={styles.faint} title="Los pozos no dependen de otro objeto">—</span>
                          )}
                        </td>
                      ) : null}
                      <td className={css.wrapCell} title={ownerName(item.owner_id)} data-label="Cuenta dueña">
                        {item.owner_id ? ownerName(item.owner_id) : <span className={css.warnText}>Sin asignar</span>}
                      </td>
                      {showChanged ? (
                        <td className={css.wrapCell} title={formatDateTime(item.changed_at)} data-label="Último cambio">
                          <span className={css.changed}>{relativeTime(item.changed_at)}</span>
                        </td>
                      ) : null}
                      <td className={[css.actionsCell, views.actionsCell].join(" ")}>
                        <ActionMenu label="Acciones" subject={item.name || item.uid} items={menuItems(item)} />
                      </td>
                    </tr>
                  );
                })
              ) : (
                <QueryEmptyRow
                  colSpan={columns}
                  query={results}
                  onRetry={results.reload}
                  empty={
                    hasFilters ? (
                      <>
                        Ningún objeto coincide con estos filtros.{" "}
                        <Button variant="ghost" size="sm" onClick={clearFilters}>
                          Quitar filtros
                        </Button>
                      </>
                    ) : canWrite
                        ? "Todavía no hay objetos. Cree un pozo o espere a que una cuenta los envíe por WITSML."
                        : (
                      "Todavía no hay objetos."
                    )
                  }
                />
              )}
            </tbody>
          </table>
        </div>

        {capped ? (
          <p className={css.capNote}>
            Se muestran los {limit} cambios más recientes.{" "}
            {limit < MAX_LIMIT ? (
              <button type="button" className={css.linkButton} onClick={() => update({ limit: String(MAX_LIMIT) })}>
                Mostrar hasta {MAX_LIMIT}
              </button>
            ) : (
              "Afine la búsqueda para ver el resto."
            )}
          </p>
        ) : null}
      </section>

      {selected ? (
        <ObjectDrawer
          target={selected}
          refreshToken={drawerToken}
          ownerName={ownerName}
          canWrite={canWrite}
          canDelete={canDelete}
          canAudit={canAudit}
          canEdit={canEdit}
          onClose={close}
          onOpen={open}
          onAssign={setAssignTarget}
          onDelete={setDeleteTarget}
          onEdit={setEditTarget}
          onShowChildren={showChildren}
        />
      ) : null}

      {scopedOpen ? (
        <ScopedWellDialog
          onClose={() => setScopedOpen(false)}
          onDone={(created) => {
            setScopedOpen(false);
            setMessage(`${created.name || created.uid}: dado de alta en su cuenta.`);
            results.reload();
            wells.reload();
          }}
        />
      ) : null}

      {assignTarget ? (
        <AssignOwnerDialog
          target={assignTarget}
          owners={owners.data ?? []}
          onClose={() => setAssignTarget(null)}
          onDone={(updated, name) => {
            const moved = assignTarget;
            setAssignTarget(null);
            // El objeto cambió de cuenta: el detalle abierto pasa a apuntar a la nueva.
            if (selected && objectKey(selected) === objectKey(moved)) open(updated);
            setMessage(`${typeLabel(updated.object_type)} ${updated.name || updated.uid} ahora pertenece a ${name}.`);
            results.reload();
            wells.reload();
            setDrawerToken((value) => value + 1);
          }}
        />
      ) : null}

      {editTarget ? (
        <EditObjectDialog
          target={editTarget}
          onClose={() => setEditTarget(null)}
          onSaved={(change) => {
            setEditTarget(null);
            setUndo(change);
            setMessage(`${change.target.name || change.target.uid}: cambio guardado.`);
            results.reload();
            if (change.target.object_type === "well") wells.reload();
            setDrawerToken((value) => value + 1);
          }}
        />
      ) : null}

      {undo ? (
        <UndoToast
          message={`Cambio guardado en ${undo.target.name || undo.target.uid}.`}
          busy={undoBusy}
          details={Object.keys(undo.changes).map((key) => ({
            label: fieldLabel(key),
            before: undo.before[key] ?? "",
            after: undo.changes[key] ?? "",
          }))}
          onKeep={() => setUndo(null)}
          onUndo={async () => {
            const saved = undo;
            setUndoBusy(true);
            try {
              await runWithReauth(() =>
                api<ObjectView>(objectApiPath(saved.target), {
                  method: "PATCH",
                  body: JSON.stringify({ changes: saved.before, reason: "Deshacer cambio reciente" }),
                }),
              );
              setUndo(null);
              setMessage(`${saved.target.name || saved.target.uid}: cambio deshecho.`);
              results.reload();
              if (saved.target.object_type === "well") wells.reload();
              setDrawerToken((value) => value + 1);
            } catch (caught) {
              setMessage(caught instanceof ApiError ? caught.message : "No se pudo deshacer el cambio.");
              setUndo(null);
            } finally {
              setUndoBusy(false);
            }
          }}
        />
      ) : null}

      {deleteTarget ? (
        <DeleteObjectDialog
          target={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onOpenDependency={(type, uid) => openDependency(deleteTarget, type, uid)}
          onDone={(text) => {
            const removed = deleteTarget;
            setDeleteTarget(null);
            setMessage(`${typeLabel(removed.object_type)} ${removed.name || removed.uid}: ${text}`);
            if (selected && objectKey(selected) === objectKey(removed)) close();
            results.reload();
            if (removed.object_type === "well") wells.reload();
            setDrawerToken((value) => value + 1);
          }}
        />
      ) : null}
    </div>
  );
}
