import { useId, useState, type PointerEvent } from "react";
import styles from "./services.module.css";

/**
 * Traza de una sola serie con los últimos minutos de un proceso, como una pista de
 * registro. Una sola serie: sin leyenda; el valor actual y el nombre van al lado, en
 * texto. Al pasar el puntero muestra la hora y el valor de la muestra más cercana.
 */
export function ResourceTrace({
  label,
  points,
  format,
  floor,
}: {
  label: string;
  /** [época unix en segundos, valor] de la más antigua a la más reciente. */
  points: [number, number][];
  format: (value: number) => string;
  /** Escala mínima del eje vertical, para que el ruido no parezca un pico. */
  floor: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const gradient = useId();

  const width = 240;
  const height = 44;
  const pad = 3;

  if (points.length < 2) {
    return <div className={styles.traceEmpty}>Reuniendo muestras…</div>;
  }

  const values = points.map((point) => point[1]);
  const max = Math.max(floor, ...values) * 1.1;
  const t0 = points[0][0];
  const span = Math.max(1, points[points.length - 1][0] - t0);
  const x = (time: number) => pad + ((time - t0) / span) * (width - pad * 2);
  const y = (value: number) =>
    height - pad - (value / max) * (height - pad * 2);

  const line = points
    .map(
      (point, index) =>
        `${index ? "L" : "M"}${x(point[0]).toFixed(1)},${y(point[1]).toFixed(1)}`,
    )
    .join("");
  const area = `${line}L${x(points[points.length - 1][0]).toFixed(1)},${height - pad}L${x(t0).toFixed(1)},${height - pad}Z`;

  const peak = Math.max(...values);
  const summary = `${label}, últimos ${Math.round(span / 60)} min: ahora ${format(values[values.length - 1])}, máximo ${format(peak)}.`;

  function onMove(event: PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - box.left) / box.width;
    const time = t0 + ratio * span;
    let nearest = 0;
    for (let index = 1; index < points.length; index += 1) {
      if (
        Math.abs(points[index][0] - time) < Math.abs(points[nearest][0] - time)
      )
        nearest = index;
    }
    setHover(nearest);
  }

  const active = hover === null ? null : points[hover];
  const time = active
    ? new Date(active[0] * 1000).toLocaleTimeString("es", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "";

  return (
    <div className={styles.trace}>
      <div className={styles.tracePlot}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={summary}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        >
          <defs>
            <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
              <stop
                offset="0"
                stopColor="var(--color-accent)"
                stopOpacity="0.16"
              />
              <stop
                offset="1"
                stopColor="var(--color-accent)"
                stopOpacity="0"
              />
            </linearGradient>
          </defs>
          <line
            className={styles.traceBase}
            x1={pad}
            x2={width - pad}
            y1={height - pad}
            y2={height - pad}
          />
          <path d={area} fill={`url(#${gradient})`} />
          <path className={styles.traceLine} d={line} />
          {active ? (
            <>
              <line
                className={styles.traceCursor}
                x1={x(active[0])}
                x2={x(active[0])}
                y1={pad}
                y2={height - pad}
              />
            </>
          ) : null}
        </svg>
        {active ? (
          <span
            className={styles.traceDot}
            aria-hidden="true"
            style={{
              left: `${(x(active[0]) / width) * 100}%`,
              top: `${(y(active[1]) / height) * 100}%`,
            }}
          />
        ) : null}
      </div>
      <span className={styles.traceScale} aria-hidden="true">
        {active ? `${time}  ${format(active[1])}` : `máx. ${format(peak)}`}
      </span>
    </div>
  );
}
