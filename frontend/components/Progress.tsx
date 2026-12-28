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

export type SkeletonVariant = "overview" | "table" | "form" | "tabs";

/** Forma que tendrá cada vista, según su ruta, para que el esqueleto se parezca al contenido real. */
export function skeletonVariantFor(pathname: string): SkeletonVariant {
  const route = pathname.replace(/\/+$/, "");
  if (route === "/admin" || route.endsWith("/overview")) return "overview";
  if (route.endsWith("/profile") || route.endsWith("/objects/new")) return "form";
  if (route.endsWith("/server-configuration")) return "tabs";
  return "table";
}

function Bar({ width, height }: { width: string; height?: number }) {
  return <span className={styles.bar} style={{ width, height }} aria-hidden="true" />;
}

function OverviewShape() {
  return (
    <>
      <div className={styles.skeletonStats} aria-hidden="true">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className={styles.skeletonTile}>
            <Bar width="45%" />
            <Bar width="60%" height={24} />
          </div>
        ))}
      </div>
      <div className={styles.skeletonTwo} aria-hidden="true">
        {[0, 1].map((index) => (
          <div key={index} className={styles.skeletonBlock}>
            <Bar width="40%" />
            <Bar width="100%" />
            <Bar width="85%" />
            <Bar width="70%" />
          </div>
        ))}
      </div>
    </>
  );
}

function TableShape() {
  return (
    <>
      <div className={styles.skeletonToolbar} aria-hidden="true">
        <span className={styles.skeletonInput} />
        <span className={styles.skeletonInput} />
        <span className={styles.skeletonButton} />
      </div>
      <div className={styles.skeletonBlock} aria-hidden="true">
        <div className={styles.skeletonHead}>
          <Bar width="70%" />
          <Bar width="50%" />
          <Bar width="60%" />
          <Bar width="40%" />
        </div>
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className={styles.skeletonRow}>
            <Bar width={index % 2 ? "75%" : "60%"} />
            <Bar width={index % 3 ? "55%" : "80%"} />
            <Bar width="45%" />
            <Bar width={index % 2 ? "65%" : "35%"} />
          </div>
        ))}
      </div>
    </>
  );
}

function FormShape() {
  return (
    <div className={styles.skeletonBlock} aria-hidden="true">
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className={styles.skeletonField}>
          <Bar width="28%" />
          <span className={styles.skeletonInput} />
        </div>
      ))}
      <div className={styles.skeletonFooter}>
        <span className={styles.skeletonButton} />
      </div>
    </div>
  );
}

function TabsShape() {
  return (
    <>
      <div className={styles.skeletonTabs} aria-hidden="true">
        {[64, 96, 70, 84].map((width, index) => (
          <Bar key={index} width={`${width}px`} height={14} />
        ))}
      </div>
      <FormShape />
    </>
  );
}

const SHAPES: Record<SkeletonVariant, () => ReactNode> = {
  overview: () => <OverviewShape />,
  table: () => <TableShape />,
  form: () => <FormShape />,
  tabs: () => <TabsShape />,
};

/** Forma de una vista completa mientras carga su código: título y el bloque que tendrá la vista. */
export function PageSkeleton({
  label = "Cargando la vista",
  variant = "table",
}: {
  label?: string;
  variant?: SkeletonVariant;
}) {
  return (
    <div className={styles.pageSkeleton} role="status" aria-label={label} data-variant={variant}>
      <span className={styles.srOnly}>{label}…</span>
      <div className={styles.skeletonTitle} aria-hidden="true">
        <Bar width="34%" height={22} />
        <Bar width="58%" />
      </div>
      {SHAPES[variant]()}
    </div>
  );
}
