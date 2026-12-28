import type { ReactNode } from "react";
import { Button } from "./ui";
import { FormGuide, type GuideStep } from "./FormGuide";
import styles from "./StageFlow.module.css";

export type FlowStage = GuideStep & {
  /** Dato que ya quedó en la etapa, para leerlo sin volver a abrirla. */
  summary?: string;
  body: ReactNode;
};

/**
 * Formulario por etapas: se muestra una etapa a la vez. Las completadas quedan como resumen
 * con su dato; la siguiente solo se abre cuando la actual está lista. La última etapa pone
 * sus propias acciones (enviar). Enter en una etapa intermedia avanza, no envía.
 */
export function StageFlow({
  title,
  stages,
  current,
  onGo,
  actions,
}: {
  title: string;
  stages: FlowStage[];
  current: number;
  onGo: (index: number) => void;
  actions: ReactNode;
}) {
  const index = Math.min(current, stages.length - 1);
  const stage = stages[index];
  const last = index === stages.length - 1;
  return (
    <div className={styles.flow}>
      <FormGuide title={title} steps={stages} current={index} />
      {stages.slice(0, index).map((item) => (
        <div key={item.id} className={styles.doneRow}>
          <span className={styles.doneLabel}>{item.label}</span>
          <span className={styles.doneValue}>{item.summary || "Listo"}</span>
        </div>
      ))}
      <section className={styles.current} aria-labelledby={`stage-${stage.id}`}>
        <h4 id={`stage-${stage.id}`} className={styles.heading}>
          Paso {index + 1} de {stages.length}: {stage.label}
        </h4>
        {stage.hint ? <p className={styles.hint}>{stage.hint}</p> : null}
        {last && stage.summary ? <p className={styles.chosen}>Elegido: {stage.summary}</p> : null}
        <div className={styles.body}>{stage.body}</div>
      </section>
      <div className={styles.nav}>
        {index > 0 ? (
          <Button type="button" variant="ghost" onClick={() => onGo(index - 1)}>
            Atrás
          </Button>
        ) : (
          <span />
        )}
        {last ? (
          actions
        ) : (
          <Button type="button" variant="primary" disabled={!stage.done} onClick={() => onGo(index + 1)}>
            Siguiente
          </Button>
        )}
      </div>
    </div>
  );
}
