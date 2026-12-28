import type { CSSProperties } from "react";
import styles from "./FormGuide.module.css";

export type GuideStep = {
  id: string;
  label: string;
  done: boolean;
  /** Qué falta o qué significa el paso, en una línea. */
  hint?: string;
  /**
   * Etapa sin datos obligatorios. Lista significa "Opcional" (sus valores son válidos);
   * sin lista, "Revisar" (hay un valor que no cumple y debe corregirse).
   */
  optional?: boolean;
};

/** Texto del estado de una etapa: se lee aunque no se vea el color. */
function stateText(step: GuideStep, state: "done" | "current" | "pending"): string {
  // Un valor que no cumple se marca aunque la etapa esté abierta.
  if (step.optional && !step.done) return "Revisar";
  if (state === "current") return "En curso";
  if (step.optional) return "Opcional";
  return step.done ? "Listo" : "Pendiente";
}

/**
 * Guía de un formulario de alta por etapas: cada dato obligatorio es una etapa, unidas por
 * una línea que se llena al completarlas. La etapa en curso se marca y su indicación se
 * repite debajo. El estado se dice con texto ("Listo", "En curso", "Pendiente"), no solo con color.
 */
export function FormGuide({
  title,
  steps,
  current,
}: {
  title: string;
  steps: GuideStep[];
  /** Etapa que se muestra ahora. Sin él, es la primera que no tiene datos listos. */
  current?: number;
}) {
  const done = steps.filter((step) => step.done).length;
  const currentIndex = current ?? steps.findIndex((step) => !step.done);
  const currentStep = currentIndex < 0 ? null : steps[currentIndex];
  const headingId = `guide-${title.replace(/\s+/g, "-")}`;
  return (
    <section className={styles.guide} aria-labelledby={headingId}>
      <h3 id={headingId} className={styles.title}>
        {title}
      </h3>
      <ol className={styles.track} style={{ "--stages": steps.length } as CSSProperties} aria-label={`Etapas: ${done} de ${steps.length} listas`}>
        {steps.map((step, index) => {
          const state = step.done ? "done" : index === currentIndex ? "current" : "pending";
          return (
            <li
              key={step.id}
              className={styles.stage}
              data-state={state}
              aria-current={state === "current" ? "step" : undefined}
            >
              <span className={styles.node} aria-hidden="true">
                {step.done ? (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                    <path d="M5 12.5l4.5 4.5L19 7.5" />
                  </svg>
                ) : (
                  index + 1
                )}
              </span>
              <span className={styles.stageText}>
                <span className={styles.stageNumber}>Paso {index + 1}</span>
                <span className={styles.stageLabel}>{step.label}</span>
                <span className={styles.stageState}>
                  {stateText(step, state)}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
      {current === undefined ? (
        <p className={styles.summary}>
          {currentStep
            ? `Ahora: ${currentStep.label.toLowerCase()}.${currentStep.hint ? ` ${currentStep.hint}` : ""}`
            : "Listo para guardar."}
        </p>
      ) : null}
    </section>
  );
}
