import { FormProgress } from "./Progress";
import styles from "./FormGuide.module.css";

export type GuideStep = {
  id: string;
  label: string;
  done: boolean;
  /** Qué falta o qué significa el paso, en una línea. */
  hint?: string;
};

/**
 * Guía de un formulario de alta: barra con los datos obligatorios listos y la lista
 * de pasos. El estado se dice con texto ("Listo" / "Pendiente"), no solo con color.
 */
export function FormGuide({ title, steps }: { title: string; steps: GuideStep[] }) {
  const done = steps.filter((step) => step.done).length;
  return (
    <section className={styles.guide} aria-labelledby={`guide-${title.replace(/\s+/g, "-")}`}>
      <h3 id={`guide-${title.replace(/\s+/g, "-")}`} className={styles.title}>
        {title}
      </h3>
      <FormProgress done={done} total={steps.length} label={`Datos listos: ${done} de ${steps.length}`} />
      <ol className={styles.steps}>
        {steps.map((step, index) => (
          <li key={step.id} className={styles.step} data-state={step.done ? "done" : "pending"}>
            <span className={styles.index} aria-hidden="true">
              {step.done ? "✓" : index + 1}
            </span>
            <span className={styles.stepText}>
              <span className={styles.stepLabel}>{step.label}</span>
              {step.hint ? <span className={styles.stepHint}>{step.hint}</span> : null}
            </span>
            <span className={styles.state}>
              {step.done ? "Listo" : "Pendiente"}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
