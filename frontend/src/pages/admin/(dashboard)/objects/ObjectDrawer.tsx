import { Fragment, useEffect, useRef, useState } from "react";
import { Alert, Button, Spinner } from "@/components/ui";
import { Link } from "@/components/navigation";
import type { ObjectOverviewView, ObjectView } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useApiQuery } from "@/lib/hooks";
import {
  factLabel,
  factValue,
  objectApiPath,
  sortFacts,
  typeLabel,
  sameObject,
  type ObjectTarget,
} from "./objectLabels";
import css from "./objects.module.css";

type Target = ObjectTarget;

const CHILD_ORDER = ["wellbore", "log", "trajectory", "mudLog"];
const CURVES_SHOWN = 24;

export function ObjectDrawer({
  target,
  refreshToken,
  ownerName,
  canWrite,
  canDelete,
  canAudit,
  canEdit,
  onClose,
  onOpen,
  onAssign,
  onDelete,
  onEdit,
  onShowChildren,
}: {
  target: Target;
  /** Cambia cuando la página sabe que el objeto cambió (asignación, por ejemplo). */
  refreshToken: number;
  ownerName: (id: string | null) => string;
  canWrite: boolean;
  canDelete: boolean;
  canAudit: boolean;
  canEdit: boolean;
  onClose: () => void;
  onOpen: (item: Target) => void;
  onAssign: (item: ObjectView) => void;
  onDelete: (item: ObjectView) => void;
  onEdit: (item: ObjectView) => void;
  /** Lleva a la tabla los dependientes de este objeto. */
  onShowChildren: (item: ObjectView) => void;
}) {
  const overview = useApiQuery<ObjectOverviewView>(objectApiPath(target, "/overview"));
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const [copied, setCopied] = useState(false);
  const [allCurves, setAllCurves] = useState(false);

  const { reload } = overview;
  useEffect(() => {
    if (refreshToken > 0) reload();
  }, [refreshToken, reload]);

  useEffect(() => {
    setAllCurves(false);
    setCopied(false);
  }, [target.object_type, target.uid, target.uid_well, target.uid_wellbore, target.owner_id]);

  // Al cargar otro objeto, el foco va al título para que el lector de pantalla lo anuncie.
  const loadedUid = overview.data && sameObject(overview.data.object, target) ? overview.data.object.uid : undefined;
  useEffect(() => {
    if (loadedUid) headingRef.current?.focus();
  }, [loadedUid]);

  async function copyUid(uid: string) {
    try {
      await navigator.clipboard.writeText(uid);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  // Al cambiar de objeto, la consulta anterior puede seguir en memoria (sobre todo si la
  // nueva falla): solo se muestran datos que correspondan al objeto pedido.
  const data = overview.data && sameObject(overview.data.object, target) ? overview.data : null;
  const item = data?.object;

  return (
    <aside className={css.drawer} aria-labelledby="object-drawer-title" aria-busy={overview.loading}>
      <div className={css.drawerTop}>
        <span className={css.typeTag}>{typeLabel(target.object_type)}</span>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="Cerrar detalle">
          Cerrar
        </Button>
      </div>

      {overview.error ? (
        <Alert>
          {overview.error.status === 404
            ? "Este objeto ya no existe o no es visible para usted."
            : overview.error.status === 409
              ? "Varias cuentas de servicio tienen un objeto con este uid. Ábralo desde la lista o filtre por cuenta dueña."
              : overview.error.message}
        </Alert>
      ) : null}
      {!data && overview.loading ? <Spinner /> : null}

      {data && item ? (
        <div className={css.drawerBody}>
          <header className={css.drawerHeader}>
            <h2 id="object-drawer-title" ref={headingRef} tabIndex={-1}>
              {item.name || item.uid}
            </h2>
            <div className={css.uidRow}>
              <code>{item.uid}</code>
              <button type="button" className={css.linkButton} onClick={() => copyUid(item.uid)}>
                {copied ? "Copiado" : "Copiar uid"}
              </button>
            </div>
            <p className={css.ownerLine}>
              {item.owner_id ? (
                <>
                  Cuenta dueña <strong>{ownerName(item.owner_id)}</strong>
                </>
              ) : (
                <span className={css.warnText}>Sin cuenta dueña: ninguna cuenta WITSML lo ve.</span>
              )}
              {item.growing ? <span className={css.growing}>En crecimiento</span> : null}
            </p>
          </header>

          <nav aria-label="Ubicación del objeto" className={css.trail}>
            <ol>
              {data.well ? (
                <li>
                  <button
                    type="button"
                    onClick={() =>
                      onOpen({ object_type: "well", uid: data.well!.uid, uid_well: null, uid_wellbore: null, owner_id: item.owner_id })
                    }
                  >
                    <span>Pozo</span>
                    {data.well.name || data.well.uid}
                  </button>
                </li>
              ) : null}
              {data.wellbore ? (
                <li>
                  <button
                    type="button"
                    onClick={() =>
                      onOpen({
                        object_type: "wellbore",
                        uid: data.wellbore!.uid,
                        uid_well: item.uid_well,
                        uid_wellbore: null,
                        owner_id: item.owner_id,
                      })
                    }
                  >
                    <span>Pozo lateral</span>
                    {data.wellbore.name || data.wellbore.uid}
                  </button>
                </li>
              ) : null}
              <li aria-current="page">
                <span>{typeLabel(item.object_type)}</span>
                {item.name || item.uid}
              </li>
            </ol>
          </nav>

          <div className={css.drawerActions}>
            {canEdit && (item.object_type === "well" || item.object_type === "wellbore") ? (
              <Button size="sm" variant="secondary" onClick={() => onEdit(item)}>
                Editar
              </Button>
            ) : null}
            {canWrite ? (
              <Button size="sm" onClick={() => onAssign(item)}>
                Cambiar cuenta dueña
              </Button>
            ) : null}
            {canWrite && item.object_type === "well" ? (
              <Link
                className={css.buttonLink}
                href={`/admin/objects/new?type=wellbore&well=${encodeURIComponent(item.uid)}${item.owner_id ? `&owner=${encodeURIComponent(item.owner_id)}` : ""}`}
              >
                Crear pozo lateral aquí
              </Link>
            ) : null}
            {canAudit ? (
              <Link className={css.buttonLink} href={`/admin/audit?object_type=${encodeURIComponent(item.object_type)}&object_uid=${encodeURIComponent(item.uid)}`}>
                Ver en auditoría
              </Link>
            ) : null}
            {canDelete ? (
              <Button
                size="sm"
                variant="ghost"
                className={css.dangerGhost}
                onClick={() => onDelete(item)}
                disabled={data.children.length > 0}
                title={data.children.length > 0 ? "Primero elimine los objetos que dependen de este." : undefined}
              >
                Eliminar
              </Button>
            ) : null}
          </div>
          {canDelete && data.children.length > 0 ? (
            <p className={css.faint}>
              Para eliminarlo, primero elimine {data.children.length === 1 ? "el objeto que depende" : `los ${data.children.length}${data.children_truncated ? "+" : ""} objetos que dependen`} de él.
            </p>
          ) : null}

          <section className={css.drawerSection} aria-labelledby="object-facts">
            <h3 id="object-facts">Datos</h3>
            <dl className={css.facts}>
              {sortFacts(data.facts).map(([key, value]) => (
                <Fragment key={key}>
                  <dt>{factLabel(key)}</dt>
                  <dd>{factValue(key, value)}</dd>
                </Fragment>
              ))}
              <dt>Creado</dt>
              <dd>{formatDateTime(item.created_at)}</dd>
              <dt>Último cambio</dt>
              <dd>{formatDateTime(item.changed_at)}</dd>
            </dl>
          </section>

          {item.object_type === "well" || item.object_type === "wellbore" ? (
            <section className={css.drawerSection} aria-labelledby="object-children">
              <div className={css.sectionHead}>
                <h3 id="object-children">
                  Contenido{" "}
                  <span className={css.count}>
                    {data.children.length}
                    {data.children_truncated ? "+" : ""}
                  </span>
                </h3>
                {data.children.length > 0 ? (
                  <button type="button" className={css.linkButton} onClick={() => onShowChildren(item)}>
                    Ver en la tabla
                  </button>
                ) : null}
              </div>
              {data.children.length === 0 ? (
                <p className={css.faint}>
                  {item.object_type === "well"
                    ? "No tiene pozos laterales."
                    : "No tiene registros, trayectorias ni registros de lodo."}
                </p>
              ) : (
                CHILD_ORDER.filter((type) => data.children.some((child) => child.object_type === type)).map((type) => {
                  const group = data.children.filter((child) => child.object_type === type);
                  return (
                    <div key={type} className={css.childGroup}>
                      <h4>
                        {typeLabel(type, group.length !== 1)} <span className={css.count}>{group.length}</span>
                      </h4>
                      <ul className={css.childList}>
                        {group.map((child) => (
                          <li key={`${child.object_type}:${child.uid}`}>
                            <button type="button" onClick={() => onOpen(child)}>
                              <span className={css.childName}>{child.name || child.uid}</span>
                              <code>{child.uid}</code>
                              {child.growing ? <span className={css.growingDot} title="En crecimiento" /> : null}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })
              )}
            </section>
          ) : null}

          {data.curves.length > 0 ? (
            <section className={css.drawerSection} aria-labelledby="object-curves">
              <h3 id="object-curves">
                Curvas <span className={css.count}>{data.facts.curveCount ?? data.curves.length}</span>
              </h3>
              <ul className={css.curves}>
                {(allCurves ? data.curves : data.curves.slice(0, CURVES_SHOWN)).map((curve) => (
                  <li key={curve.mnemonic} title={curve.description ?? undefined} data-index={curve.is_index || undefined}>
                    <code>{curve.mnemonic}</code>
                    {curve.unit ? <span>{curve.unit}</span> : null}
                  </li>
                ))}
              </ul>
              {data.curves.length > CURVES_SHOWN ? (
                <button type="button" className={css.linkButton} onClick={() => setAllCurves((value) => !value)}>
                  {allCurves ? "Mostrar menos" : `Mostrar las ${data.curves.length}`}
                </button>
              ) : null}
            </section>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
