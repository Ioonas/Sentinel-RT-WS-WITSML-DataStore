import { Fragment, useState, type ReactNode } from "react";
import { Button } from "@/components/ui";
import type { AuditEventView } from "@/lib/api";
import { formatDateTimePrecise } from "@/lib/format";
import {
  CHANNEL_LABELS,
  OPERATION_LABELS,
  RESULT_LABELS,
  describeEvent,
  detailList,
  detailString,
  operationOf,
} from "./auditLabels";
import styles from "./audit.module.css";

// Claves que ya se muestran en una sección propia.
const SHOWN = new Set([
  "operation",
  "uids",
  "uid_well",
  "uid_wells",
  "uid_wellbore",
  "uid_wellbores",
  "objects_in_request",
  "objects_returned",
  "options",
  "request_chars",
  "wmls_code",
  "wmls_description",
  "message",
  "supp_msg",
]);

function Row({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined || children === "") return null;
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

function formatChars(value: string | null): string | null {
  if (value === null) return null;
  const chars = Number(value);
  if (!Number.isFinite(chars)) return value;
  if (chars < 1024) return `${chars} caracteres`;
  if (chars < 1024 * 1024) return `${(chars / 1024).toFixed(1)} KB`;
  return `${(chars / 1024 / 1024).toFixed(2)} MB`;
}

export function AuditEventDetail({
  event,
  onFilterActor,
  onFilterCorrelation,
}: {
  event: AuditEventView;
  onFilterActor: (actor: string) => void;
  onFilterCorrelation: (correlation: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const operation = operationOf(event);
  const code = detailString(event, "wmls_code");
  const message = detailString(event, "message");
  const supp = detailString(event, "supp_msg");
  const uids = detailList(event, "uids");
  const wells = detailList(event, "uid_wells");
  const wellbores = detailList(event, "uid_wellbores");
  const others = Object.entries(event.details ?? {}).filter(([key]) => !SHOWN.has(key));
  const hasDetails = Object.keys(event.details ?? {}).length > 0;
  const problem = event.result !== "success";

  async function copyCorrelation() {
    try {
      await navigator.clipboard.writeText(event.correlation_id);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className={styles.detail}>
      <p className={styles.summary}>{describeEvent(event)}</p>

      {problem && (message || code) ? (
        <div className={styles.reason} data-result={event.result}>
          <span className={styles.reasonLabel}>Respuesta del servidor</span>
          {code ? (
            <span>
              Código <strong>{code}</strong>
              {detailString(event, "wmls_description") ? ` · ${detailString(event, "wmls_description")}` : ""}
            </span>
          ) : null}
          {message ? <span className={styles.reasonMessage}>{message}</span> : null}
        </div>
      ) : null}

      <div className={styles.sections}>
        <section>
          <h3 className={styles.sectionHeading}>Qué pasó</h3>
          <dl className={styles.facts}>
            <Row label="Fecha">{formatDateTimePrecise(event.occurred_at)}</Row>
            <Row label="Cuenta">{event.actor_name}</Row>
            <Row label="Canal">{CHANNEL_LABELS[event.channel] ?? event.channel}</Row>
            <Row label="Operación">
              {operation ? `${OPERATION_LABELS[operation] ?? operation} (${operation})` : null}
            </Row>
            <Row label="Acción">
              <code>{event.action}</code>
            </Row>
            <Row label="Resultado">{RESULT_LABELS[event.result] ?? event.result}</Row>
            {!problem ? (
              <Row label="Código WMLS">
                {code ? `${code}${detailString(event, "wmls_description") ? ` · ${detailString(event, "wmls_description")}` : ""}` : null}
              </Row>
            ) : null}
            <Row label="Mensaje">{!problem ? supp : null}</Row>
            <Row label="Duración">{event.duration_ms !== null ? `${event.duration_ms} ms` : null}</Row>
          </dl>
        </section>

        <section>
          <h3 className={styles.sectionHeading}>Sobre qué</h3>
          <dl className={styles.facts}>
            <Row label="Tipo de objeto">{event.object_type}</Row>
            <Row label={uids.length > 1 ? "Objetos (uid)" : "Objeto (uid)"}>
              {uids.length > 0 ? (
                <span className={styles.uidList}>
                  {uids.map((uid) => (
                    <code key={uid}>{uid}</code>
                  ))}
                </span>
              ) : event.object_uid ? (
                <code>{event.object_uid}</code>
              ) : null}
            </Row>
            <Row label="Pozo (uidWell)">
              {detailString(event, "uid_well") ?? (wells.length ? wells.join(", ") : null)}
            </Row>
            <Row label="Pozo lateral">
              {detailString(event, "uid_wellbore") ?? (wellbores.length ? wellbores.join(", ") : null)}
            </Row>
            <Row label="Objetos en la petición">{detailString(event, "objects_in_request")}</Row>
            <Row label="Objetos devueltos">{detailString(event, "objects_returned")}</Row>
            <Row label="Opciones">
              {detailString(event, "options") ? <code>{detailString(event, "options")}</code> : null}
            </Row>
            <Row label="Tamaño de la petición">{formatChars(detailString(event, "request_chars"))}</Row>
          </dl>
          {event.channel === "wmls" && !hasDetails ? (
            <p className={styles.note}>
              Este evento se registró antes de que la auditoría guardara uids, opciones y mensajes del servidor.
            </p>
          ) : null}
        </section>

        <section>
          <h3 className={styles.sectionHeading}>Rastreo</h3>
          <dl className={styles.facts}>
            <Row label="ID de evento">{String(event.id)}</Row>
            <Row label="ID de cuenta">{event.actor_id ? <code>{event.actor_id}</code> : null}</Row>
            <Row label="Correlación">
              <code>{event.correlation_id}</code>
            </Row>
          </dl>
          <div className={styles.detailActions}>
            <Button size="sm" variant="ghost" onClick={copyCorrelation}>
              {copied ? "Copiado" : "Copiar correlación"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onFilterCorrelation(event.correlation_id)}>
              Ver eventos de esta petición
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onFilterActor(event.actor_name)}>
              Ver solo esta cuenta
            </Button>
          </div>
        </section>
      </div>

      {others.length > 0 ? (
        <section>
          <h3 className={styles.sectionHeading}>Otros detalles</h3>
          <dl className={styles.facts}>
            {others.map(([key, value]) => (
              <Fragment key={key}>
                <dt>{key}</dt>
                <dd>
                  {typeof value === "object" && value !== null ? (
                    <pre className={styles.pre}>{JSON.stringify(value, null, 2)}</pre>
                  ) : (
                    String(value)
                  )}
                </dd>
              </Fragment>
            ))}
          </dl>
        </section>
      ) : null}
    </div>
  );
}
