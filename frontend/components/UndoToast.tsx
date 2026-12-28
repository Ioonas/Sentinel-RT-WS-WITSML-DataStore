import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";
import styles from "./UndoToast.module.css";

export type UndoDetail = { label: string; before: string; after: string };

/**
 * Aviso tras guardar un cambio: permite revisarlo, deshacerlo o dejarlo.
 * Se cierra solo al llegar a cero; al enfocarlo o pasar el puntero, la cuenta se pausa.
 */
export function UndoToast({
  message,
  details,
  seconds = 10,
  busy = false,
  onUndo,
  onKeep,
}: {
  message: string;
  details: UndoDetail[];
  seconds?: number;
  busy?: boolean;
  onUndo: () => void;
  onKeep: () => void;
}) {
  const [remaining, setRemaining] = useState(seconds);
  const [paused, setPaused] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const onKeepRef = useRef(onKeep);
  onKeepRef.current = onKeep;

  useEffect(() => {
    if (paused || busy) return undefined;
    if (remaining <= 0) {
      onKeepRef.current();
      return undefined;
    }
    const timer = window.setTimeout(() => setRemaining((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [remaining, paused, busy]);

  return (
    <section
      className={styles.toast}
      role="status"
      aria-live="polite"
      aria-label="Cambio guardado"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPaused(false);
      }}
    >
      <div className={styles.head}>
        <p className={styles.message}>{message}</p>
        <span className={styles.countdown} aria-label={`Se cierra en ${remaining} segundos`}>
          {remaining} s
        </span>
      </div>

      {reviewing ? (
        <dl className={styles.review}>
          {details.map((item) => (
            <div key={item.label} className={styles.reviewRow}>
              <dt>{item.label}</dt>
              <dd>
                <span className={styles.before}>{item.before || "vacío"}</span>
                <span aria-hidden="true"> → </span>
                <span className={styles.after}>{item.after || "vacío"}</span>
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      <div className={styles.actions}>
        <Button variant="ghost" size="sm" onClick={() => setReviewing((value) => !value)} aria-expanded={reviewing}>
          {reviewing ? "Ocultar cambio" : "Revisar"}
        </Button>
        <Button variant="secondary" size="sm" onClick={onUndo} disabled={busy}>
          {busy ? "Deshaciendo…" : "Deshacer"}
        </Button>
        <Button variant="primary" size="sm" onClick={onKeep} disabled={busy}>
          Dejar
        </Button>
      </div>
    </section>
  );
}
