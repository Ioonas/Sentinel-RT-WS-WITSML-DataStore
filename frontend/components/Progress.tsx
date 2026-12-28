import type { ReactNode } from "react";
import styles from "./Progress.module.css";

/**
 * Barra de progreso lineal. Sin `value` es indeterminada: indica que hay trabajo en
 * curso sin prometer un porcentaje que todavía no se conoce.
 */
export function ProgressBar({
  value,
  label,
  detail,
  id,
}: {
  /** 0 a 100. Omitirlo para el modo indeterminado. */
  value?: number;
  label: string;
  detail?: ReactNode;
  id?: string;
}) {
  const determinate = typeof value === "number";
  const clamped = determinate ? Math.min(100, Math.max(0, value)) : undefined;
  return (
    <div className={styles.wrap} id={id}>
      <div className={styles.head}>
        <span className={styles.label}>{label}</span>
        {determinate ? <span className={styles.percent}>{Math.round(clamped!)}%</span> : null}
      </div>
      <div
        className={styles.track}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={determinate ? Math.round(clamped!) : undefined}
        aria-valuetext={determinate ? `${Math.round(clamped!)} por ciento` : "En curso"}
      >
        <span
          className={determinate ? styles.fill : styles.indeterminate}
          style={determinate ? { width: `${clamped}%` } : undefined}
        />
      </div>
      {detail ? <p className={styles.detail}>{detail}</p> : null}
    </div>
  );
}

/** Bloques que imitan el contenido mientras llega. Respeta reduced-motion. */
export function Skeleton({ rows = 3, label = "Cargando" }: { rows?: number; label?: string }) {
  return (
    <div className={styles.skeletonList} role="status" aria-label={label}>
      <span className={styles.srOnly}>{label}…</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className={styles.skeletonCard} aria-hidden="true">
          <span className={styles.bar} style={{ width: "42%" }} />
          <span className={styles.bar} style={{ width: "68%" }} />
          <span className={styles.bar} style={{ width: "28%" }} />
        </div>
      ))}
    </div>
  );
}

function missingText(missing: number): string {
  return missing === 1 ? "Falta 1 dato obligatorio." : `Faltan ${missing} datos obligatorios.`;
}

/** Progreso de un formulario de alta: cuántos datos obligatorios ya están listos. */
export function FormProgress({ done, total, label }: { done: number; total: number; label: string }) {
  const value = total === 0 ? 0 : (done / total) * 100;
  const complete = done === total;
  return (
    <ProgressBar
      value={value}
      label={label}
      detail={complete ? "Listo para guardar." : missingText(total - done)}
    />
  );
}

/** Forma de una vista completa mientras carga su código: título, texto y bloques. */
export function PageSkeleton({ label = "Cargando la vista" }: { label?: string }) {
  return (
    <div className={styles.pageSkeleton} role="status" aria-label={label}>
      <span className={styles.srOnly}>{label}…</span>
      <div className={styles.skeletonTitle} aria-hidden="true">
        <span className={styles.bar} style={{ width: "38%", height: 22 }} />
        <span className={styles.bar} style={{ width: "62%" }} />
      </div>
      <div className={styles.skeletonBlock} aria-hidden="true">
        <span className={styles.bar} style={{ width: "100%", height: 44 }} />
        <span className={styles.bar} style={{ width: "100%", height: 44 }} />
        <span className={styles.bar} style={{ width: "75%", height: 44 }} />
      </div>
    </div>
  );
}
