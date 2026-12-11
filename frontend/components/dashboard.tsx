import type { ReactNode } from "react";
import { Button, Input, Select } from "./ui";
import type { Grant } from "@/lib/api";
import styles from "@/src/pages/admin/(dashboard)/dashboard.module.css";
import { permissionInfo } from "@/lib/permissions";
import { actionLabel, objectTypeLabel } from "@/lib/labels";

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const OBJECT_TYPES = ["*", "well", "wellbore", "log", "mudLog", "trajectory"] as const;
const ACTIONS = ["read", "write", "delete"] as const;

/** Acciones que admite cada rol de cuenta de servicio. El servidor aplica la misma regla. */
export function actionsForRole(role: string): readonly Grant["action"][] {
  return role === "reader" ? ["read"] : ACTIONS;
}

/**
 * Ajusta los permisos al rol: con solo lectura, cada permiso pasa a "leer" y se quitan
 * los repetidos. Devuelve los permisos ajustados y cuántos cambiaron.
 */
export function fitGrantsToRole(role: string, grants: Grant[]): { grants: Grant[]; changed: number } {
  const allowed = actionsForRole(role);
  let changed = 0;
  const seen = new Set<string>();
  const result: Grant[] = [];
  for (const grant of grants) {
    const action = allowed.includes(grant.action) ? grant.action : "read";
    if (action !== grant.action) changed += 1;
    const key = `${grant.object_type}|${action}|${grant.uid_well ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ ...grant, action });
  }
  if (result.length === 0) result.push({ object_type: "*", action: "read", uid_well: null });
  return { grants: result, changed };
}

export function Stat({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
}) {
  return (
    <div className={styles.stat}>
      <span className={styles.statLabel}>{label}</span>
      <span className={styles.statValue}>{value}</span>
      {hint ? <span className={styles.statHint}>{hint}</span> : null}
    </div>
  );
}

export function Section({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section>
      <div className={styles.sectionTitle}>
        <div>
          <h2>{title}</h2>
          {description ? <p className={styles.faint}>{description}</p> : null}
        </div>
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function EmptyRow({ colSpan, children }: { colSpan: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={colSpan} className={styles.muted}>
        <span className={styles.emptyText}>{children}</span>
      </td>
    </tr>
  );
}

/** Fila de tabla sin datos: distingue carga, error y lista vacía. */
export function QueryEmptyRow({
  colSpan,
  query,
  empty,
  onRetry,
}: {
  colSpan: number;
  query: { loading: boolean; error: unknown };
  empty: ReactNode;
  onRetry?: () => void;
}) {
  if (query.loading) return <EmptyRow colSpan={colSpan}>Cargando…</EmptyRow>;
  if (query.error) {
    return (
      <EmptyRow colSpan={colSpan}>
        <span>No se pudo cargar esta lista.</span>
        {onRetry ? (
          <>
            {" "}
            <Button variant="ghost" size="sm" onClick={onRetry}>
              Reintentar
            </Button>
          </>
        ) : null}
      </EmptyRow>
    );
  }
  return <EmptyRow colSpan={colSpan}>{empty}</EmptyRow>;
}

export function PermissionList({ names }: { names: string[] }) {
  if (names.length === 0) return <span className={styles.faint}>—</span>;
  return (
    <ul className={styles.permissionList}>
      {names.map((name) => {
        const info = permissionInfo(name);
        return (
          <li key={name}>
            <strong>{info.label}</strong>
            <span className={styles.faint}> — {info.description}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function Tags({ values }: { values: string[] }) {
  if (values.length === 0) return <span className={styles.faint}>—</span>;
  return (
    <span className={styles.tags}>
      {values.map((value) => (
        <span key={value} className={styles.tag}>
          {value}
        </span>
      ))}
    </span>
  );
}

export function GrantEditor({
  grants,
  onChange,
  role,
}: {
  grants: Grant[];
  onChange: (grants: Grant[]) => void;
  /** Rol de la cuenta; limita las acciones que se pueden elegir. */
  role?: string;
}) {
  const allowed = role ? actionsForRole(role) : ACTIONS;
  const readOnly = allowed.length === 1;

  function update(index: number, patch: Partial<Grant>) {
    onChange(grants.map((grant, position) => (position === index ? { ...grant, ...patch } : grant)));
  }

  return (
    <div className={styles.form}>
      {grants.map((grant, index) => (
        <div key={index} className={styles.grantRow}>
          <Select
            aria-label={`Tipo de objeto del permiso ${index + 1}`}
            value={grant.object_type}
            onChange={(event) => update(index, { object_type: event.target.value })}
          >
            {OBJECT_TYPES.map((type) => (
              <option key={type} value={type}>
                {capitalize(objectTypeLabel(type))}
              </option>
            ))}
          </Select>
          <Select
            aria-label={`Acción del permiso ${index + 1}`}
            value={grant.action}
            disabled={readOnly}
            title={readOnly ? "Una cuenta de solo lectura solo puede leer." : undefined}
            onChange={(event) =>
              update(index, { action: event.target.value as Grant["action"] })
            }
          >
            {allowed.map((action) => (
              <option key={action} value={action}>
                {capitalize(actionLabel(action))}
              </option>
            ))}
          </Select>
          <Input
            aria-label={`Pozo del permiso ${index + 1}`}
            placeholder="Pozo (opcional)"
            value={grant.uid_well ?? ""}
            onChange={(event) =>
              update(index, { uid_well: event.target.value.trim() || null })
            }
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onChange(grants.filter((_, position) => position !== index))}
            disabled={grants.length <= 1}
          >
            Quitar
          </Button>
        </div>
      ))}
      <div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => onChange([...grants, { object_type: "well", action: "read", uid_well: null }])}
        >
          Añadir permiso
        </Button>
      </div>
      {readOnly ? (
        <p className={styles.faint}>
          Con el rol Solo lectura, todos los permisos son de lectura. Para escribir o borrar, cambie el rol a Lectura y
          escritura.
        </p>
      ) : null}
    </div>
  );
}

export function PermissionChecks({
  options,
  selected,
  onChange,
}: {
  options: string[];
  selected: string[];
  onChange: (selected: string[]) => void;
}) {
  function toggle(permission: string) {
    onChange(
      selected.includes(permission)
        ? selected.filter((item) => item !== permission)
        : [...selected, permission],
    );
  }

  return (
    <div className={styles.checks}>
      {options.map((permission) => {
        const info = permissionInfo(permission);
        return (
          <label key={permission} className={styles.check}>
            <input
              type="checkbox"
              checked={selected.includes(permission)}
              onChange={() => toggle(permission)}
            />
            <span>
              <strong>{info.label}</strong>
              <span className={styles.faint}> — {info.description}</span>
            </span>
          </label>
        );
      })}
    </div>
  );
}
