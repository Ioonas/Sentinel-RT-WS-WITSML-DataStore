import type { Grant } from "@/lib/api";
import { objectTypeLabel } from "@/lib/labels";
import styles from "./ServicePermissions.module.css";

/** Tipos de objeto que la API WITSML de este servidor acepta. */
export const WITSML_TYPES = ["well", "wellbore", "log", "mudLog", "trajectory"] as const;
type Action = Grant["action"];
const ACTIONS: Action[] = ["read", "write", "delete"];

/** Lo que puede hacer la cuenta con cada tipo de objeto. */
export type PermissionMatrix = Record<string, Set<Action>>;

export type Preset = "read" | "write" | "full" | "custom";

const PRESETS: { value: Exclude<Preset, "custom">; title: string; text: string; actions: Action[] }[] = [
  {
    value: "read",
    title: "Solo consultar",
    text: "Lee pozos, registros y trayectorias. No puede cambiar nada.",
    actions: ["read"],
  },
  {
    value: "write",
    title: "Consultar y cargar datos",
    text: "Lee, da de alta y actualiza objetos. No puede borrar.",
    actions: ["read", "write"],
  },
  {
    value: "full",
    title: "Control total",
    text: "Lee, da de alta, actualiza y borra objetos.",
    actions: ["read", "write", "delete"],
  },
];

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function emptyMatrix(): PermissionMatrix {
  return Object.fromEntries(WITSML_TYPES.map((type) => [type, new Set<Action>()]));
}

export function presetMatrix(preset: Exclude<Preset, "custom">): PermissionMatrix {
  const actions = PRESETS.find((item) => item.value === preset)!.actions;
  return Object.fromEntries(WITSML_TYPES.map((type) => [type, new Set<Action>(actions)]));
}

/**
 * Convierte permisos en matriz. Devuelve null si alguno está limitado a un pozo:
 * esos casos no caben en la tabla y se editan con el editor detallado.
 */
export function matrixFromGrants(grants: Grant[]): PermissionMatrix | null {
  if (grants.some((grant) => grant.uid_well)) return null;
  const matrix = emptyMatrix();
  for (const grant of grants) {
    const types = grant.object_type === "*" ? WITSML_TYPES : [grant.object_type];
    for (const type of types) matrix[type]?.add(grant.action);
  }
  return matrix;
}

/** Permisos mínimos para la matriz: una acción común a todos los tipos se guarda como "todos los objetos". */
export function grantsFromMatrix(matrix: PermissionMatrix): Grant[] {
  const grants: Grant[] = [];
  for (const action of ACTIONS) {
    const types = WITSML_TYPES.filter((type) => matrix[type]?.has(action));
    if (types.length === WITSML_TYPES.length) {
      grants.push({ object_type: "*", action, uid_well: null });
    } else {
      for (const type of types) grants.push({ object_type: type, action, uid_well: null });
    }
  }
  return grants;
}

/** Rol que exige el servidor: solo lectura si ningún permiso escribe ni borra. */
export function roleForMatrix(matrix: PermissionMatrix): "reader" | "writer" {
  return WITSML_TYPES.some((type) => matrix[type]?.has("write") || matrix[type]?.has("delete")) ? "writer" : "reader";
}

export function canDelete(matrix: PermissionMatrix): boolean {
  return WITSML_TYPES.some((type) => matrix[type]?.has("delete"));
}

export function isEmpty(matrix: PermissionMatrix): boolean {
  return WITSML_TYPES.every((type) => (matrix[type]?.size ?? 0) === 0);
}

export function presetOf(matrix: PermissionMatrix): Preset {
  for (const preset of PRESETS) {
    const same = WITSML_TYPES.every(
      (type) =>
        matrix[type]?.size === preset.actions.length && preset.actions.every((action) => matrix[type]?.has(action)),
    );
    if (same) return preset.value;
  }
  return "custom";
}

/**
 * Selector de permisos de una cuenta de servicio: tres perfiles habituales y una
 * tabla por tipo de objeto para casos particulares. Escribir o borrar marca
 * también leer, porque sin leer la cuenta no puede comprobar lo que cambió.
 */
export function ServicePermissions({
  idPrefix,
  matrix,
  preset,
  onChange,
}: {
  idPrefix: string;
  matrix: PermissionMatrix;
  preset: Preset;
  onChange: (matrix: PermissionMatrix, preset: Preset) => void;
}) {
  function toggle(type: string, action: Action, checked: boolean) {
    const next: PermissionMatrix = Object.fromEntries(
      WITSML_TYPES.map((item) => [item, new Set(matrix[item])]),
    );
    if (checked) {
      next[type].add(action);
      if (action !== "read") next[type].add("read");
    } else {
      next[type].delete(action);
      // Sin leer, escribir y borrar dejan de tener sentido.
      if (action === "read") {
        next[type].delete("write");
        next[type].delete("delete");
      }
    }
    onChange(next, "custom");
  }

  return (
    <div className={styles.picker}>
      <fieldset className={styles.presets}>
        <legend className={styles.legend}>Qué puede hacer</legend>
        {PRESETS.map((item) => (
          <label key={item.value} className={styles.preset} data-selected={preset === item.value || undefined}>
            <input
              type="radio"
              name={`${idPrefix}-preset`}
              checked={preset === item.value}
              onChange={() => onChange(presetMatrix(item.value), item.value)}
            />
            <span>
              <strong>{item.title}</strong>
              <span className={styles.presetText}>{item.text}</span>
            </span>
          </label>
        ))}
        <label className={styles.preset} data-selected={preset === "custom" || undefined}>
          <input
            type="radio"
            name={`${idPrefix}-preset`}
            checked={preset === "custom"}
            onChange={() => onChange(matrix, "custom")}
          />
          <span>
            <strong>Personalizado</strong>
            <span className={styles.presetText}>Elegir qué puede hacer con cada tipo de objeto.</span>
          </span>
        </label>
      </fieldset>

      {preset === "custom" ? (
        <table className={styles.matrix}>
          <caption className={styles.caption}>Permisos por tipo de objeto</caption>
          <thead>
            <tr>
              <th scope="col">Tipo de objeto</th>
              <th scope="col">Leer</th>
              <th scope="col">Escribir</th>
              <th scope="col">Borrar</th>
            </tr>
          </thead>
          <tbody>
            {WITSML_TYPES.map((type) => (
              <tr key={type}>
                <th scope="row">{capitalize(objectTypeLabel(type))}</th>
                {ACTIONS.map((action) => (
                  <td key={action} className={styles.matrixTd}>
                    {/* La etiqueta ocupa toda la celda: tocar cerca de la casilla también la marca. */}
                    <label className={styles.matrixCell}>
                      <input
                        type="checkbox"
                        aria-label={`${capitalize(action === "read" ? "leer" : action === "write" ? "escribir" : "borrar")} ${objectTypeLabel(type)}`}
                        checked={matrix[type]?.has(action) ?? false}
                        onChange={(event) => toggle(type, action, event.target.checked)}
                      />
                    </label>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
