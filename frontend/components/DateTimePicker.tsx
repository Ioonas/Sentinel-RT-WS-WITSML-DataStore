import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button, Field } from "./ui";
import { MaskedInput } from "./MaskedInput";
import styles from "./DateTimePicker.module.css";

/** Formato datetime-local ("aaaa-mm-ddThh:mm"), el mismo que usa el filtro. */
const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const WEEKDAYS = ["Lu", "Ma", "Mi", "Ju", "Vi", "Sá", "Do"];

type Parts = { y: number; m: number; d: number; h: number; mi: number };

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function parseIso(value: string): Parts | null {
  const match = ISO.exec(value);
  if (!match) return null;
  const [y, m, d, h, mi] = match.slice(1).map(Number);
  return { y, m, d, h, mi };
}

function toIso(p: Parts): string {
  return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

function daysInMonth(y: number, m: number): number {
  return new Date(y, m, 0).getDate();
}

/** Calendarios abiertos, en orden de apertura: Escape solo cierra el último. */
const openCalendars: object[] = [];

/** Lunes = 0. */
function mondayIndex(y: number, m: number, d: number): number {
  return (new Date(y, m - 1, d).getDay() + 6) % 7;
}

function monthTitle(y: number, m: number): string {
  const text = new Intl.DateTimeFormat("es-MX", { month: "long", year: "numeric" }).format(new Date(y, m - 1, 1));
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function longDate(y: number, m: number, d: number): string {
  return new Intl.DateTimeFormat("es-MX", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(
    new Date(y, m - 1, d),
  );
}

/** Acepta solo dígitos y limita a dos caracteres mientras se escribe. */
function digitsOnly(text: string): string {
  return text.replace(/\D/g, "").slice(0, 2);
}

function clampTo(text: string, max: number): number {
  return Math.min(max, Number(text));
}

/**
 * Calendario con hora. Se abre bajo el campo; el día elegido conserva la hora.
 * Teclado: flechas mueven el día, AvPág/RePág cambian de mes, Escape cierra.
 */
export function DateTimePicker({
  id,
  label,
  value,
  defaultTime,
  onChange,
  onClose,
  focusGrid,
}: {
  id: string;
  label: string;
  value: string;
  defaultTime: "start" | "end";
  onChange: (next: string) => void;
  onClose: () => void;
  /** Al abrirse desde el teclado o el botón del calendario, el foco entra en la cuadrícula. */
  focusGrid: boolean;
}) {
  const parsed = parseIso(value);
  const now = new Date();
  const fallbackTime = defaultTime === "end" ? { h: 23, mi: 59 } : { h: 0, mi: 0 };
  const seed = parsed ?? { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate(), ...fallbackTime };

  const [view, setView] = useState({ y: seed.y, m: seed.m });
  const [focus, setFocus] = useState({ y: seed.y, m: seed.m, d: seed.d });
  const [hourText, setHourText] = useState(parsed ? pad(parsed.h) : pad(fallbackTime.h));
  const [minuteText, setMinuteText] = useState(parsed ? pad(parsed.mi) : pad(fallbackTime.mi));
  const grid = useRef<HTMLDivElement | null>(null);
  const moved = useRef(false);

  useEffect(() => {
    if (!focusGrid) return;
    grid.current?.querySelector<HTMLButtonElement>("button[data-focused='true']")?.focus();
    // Solo al abrir: después el foco lo mueve el usuario.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    const key = `${focus.y}-${pad(focus.m)}-${pad(focus.d)}`;
    grid.current?.querySelector<HTMLButtonElement>(`button[data-key='${key}']`)?.focus();
  }, [focus]);

  const selectedKey = parsed ? `${parsed.y}-${pad(parsed.m)}-${pad(parsed.d)}` : "";
  const todayKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const total = daysInMonth(view.y, view.m);
  const leading = mondayIndex(view.y, view.m, 1);

  function shiftMonth(delta: number) {
    const next = new Date(view.y, view.m - 1 + delta, 1);
    const y = next.getFullYear();
    const m = next.getMonth() + 1;
    setView({ y, m });
    setFocus({ y, m, d: Math.min(focus.d, daysInMonth(y, m)) });
  }

  function moveFocus(delta: number) {
    const date = new Date(focus.y, focus.m - 1, focus.d + delta);
    const next = { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() };
    setView({ y: next.y, m: next.m });
    moved.current = true;
    setFocus(next);
  }

  function pickDay(y: number, m: number, d: number) {
    const hour = clampTo(hourText || "0", 23);
    const minute = clampTo(minuteText || "0", 59);
    setFocus({ y, m, d });
    onChange(toIso({ y, m, d, h: hour, mi: minute }));
  }

  function commitTime(nextHour: string, nextMinute: string) {
    if (!parsed) return;
    onChange(toIso({ ...parsed, h: clampTo(nextHour || "0", 23), mi: clampTo(nextMinute || "0", 59) }));
  }

  function onGridKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, () => void> = {
      ArrowLeft: () => moveFocus(-1),
      ArrowRight: () => moveFocus(1),
      ArrowUp: () => moveFocus(-7),
      ArrowDown: () => moveFocus(7),
      PageUp: () => shiftMonth(-1),
      PageDown: () => shiftMonth(1),
    };
    const action = moves[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  }

  const cells: (number | null)[] = [...Array(leading).fill(null), ...Array.from({ length: total }, (_, i) => i + 1)];
  while (cells.length % 7 !== 0) cells.push(null);

  return (
    <div id={`${id}-panel`} role="dialog" aria-label={`Fecha y hora: ${label}`} className={styles.panel} onKeyDown={onGridKeyDown}>
      <header className={styles.head}>
        <button type="button" className={styles.navButton} onClick={() => shiftMonth(-1)} aria-label="Mes anterior">
          ‹
        </button>
        <span className={styles.month} aria-live="polite">
          {monthTitle(view.y, view.m)}
        </span>
        <button type="button" className={styles.navButton} onClick={() => shiftMonth(1)} aria-label="Mes siguiente">
          ›
        </button>
      </header>

      <div className={styles.weekdays} aria-hidden="true">
        {WEEKDAYS.map((day) => (
          <span key={day}>{day}</span>
        ))}
      </div>

      <div className={styles.grid} role="group" aria-label="Días del mes" ref={grid}>
        {cells.map((day, index) => {
          if (day === null) return <span key={`e${index}`} className={styles.empty} aria-hidden="true" />;
          const key = `${view.y}-${pad(view.m)}-${pad(day)}`;
          const selected = key === selectedKey;
          const focused = focus.y === view.y && focus.m === view.m && focus.d === day;
          return (
            <button
              key={key}
              type="button"
              data-key={key}
              data-focused={focused ? "true" : undefined}
              tabIndex={focused ? 0 : -1}
              aria-pressed={selected}
              aria-label={longDate(view.y, view.m, day)}
              className={[styles.day, selected ? styles.selected : "", key === todayKey ? styles.today : ""].join(" ")}
              onClick={() => pickDay(view.y, view.m, day)}
              onFocus={() => setFocus({ y: view.y, m: view.m, d: day })}
            >
              {day}
            </button>
          );
        })}
      </div>

      <div className={styles.time}>
        <span className={styles.timeLabel}>Hora</span>
        <input
          className={styles.timeInput}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          aria-label="Hora (0 a 23)"
          disabled={!parsed}
          value={hourText}
          onChange={(event) => {
            const text = digitsOnly(event.target.value);
            setHourText(text);
            if (text.length === 2) commitTime(text, minuteText);
          }}
          onBlur={() => {
            const normalized = pad(clampTo(hourText || "0", 23));
            setHourText(normalized);
            commitTime(normalized, minuteText);
          }}
        />
        <span aria-hidden="true">:</span>
        <input
          className={styles.timeInput}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          aria-label="Minutos (0 a 59)"
          disabled={!parsed}
          value={minuteText}
          onChange={(event) => {
            const text = digitsOnly(event.target.value);
            setMinuteText(text);
            if (text.length === 2) commitTime(hourText, text);
          }}
          onBlur={() => {
            const normalized = pad(clampTo(minuteText || "0", 59));
            setMinuteText(normalized);
            commitTime(hourText, normalized);
          }}
        />
        {!parsed ? <span className={styles.timeHint}>Elija primero un día.</span> : null}
      </div>

      <footer className={styles.foot}>
        <Button variant="ghost" size="sm" onClick={() => onChange("")} disabled={!parsed}>
          Limpiar
        </Button>
        <Button variant="primary" size="sm" onClick={onClose}>
          Listo
        </Button>
      </footer>
    </div>
  );
}

/**
 * Campo de fecha y hora: al pulsarlo se abre el calendario. Escribir sigue funcionando
 * con la máscara; Alt+Flecha abajo o el botón del calendario abren el panel desde el teclado.
 */
export function DateTimeField({
  id,
  label,
  value,
  onChange,
  defaultTime,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  defaultTime: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  const [viaKeyboard, setViaKeyboard] = useState(false);
  const anchor = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!anchor.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  function close() {
    setOpen(false);
    document.getElementById(id)?.focus();
  }

  // Escape se escucha en el documento y en captura: el calendario se cierra aunque el foco
  // haya salido del campo, y corre antes que el diálogo, que respeta `defaultPrevented`.
  useEffect(() => {
    if (!open) return;
    const token = {};
    openCalendars.push(token);
    function onEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (openCalendars[openCalendars.length - 1] !== token) return;
      event.preventDefault();
      close();
    }
    document.addEventListener("keydown", onEscape, true);
    return () => {
      document.removeEventListener("keydown", onEscape, true);
      openCalendars.splice(openCalendars.indexOf(token), 1);
    };
    // `close` solo depende de `id`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, id]);

  return (
    <div ref={anchor} className={styles.anchor}>
      <Field label={label} htmlFor={id}>
        <span className={styles.withAction}>
          <MaskedInput
            id={id}
            mask="datetime"
            value={value}
            onValueChange={onChange}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={open ? `${id}-panel` : undefined}
            onClick={() => {
              setViaKeyboard(false);
              setOpen(true);
            }}
            onKeyDown={(event) => {
              if (event.altKey && event.key === "ArrowDown") {
                event.preventDefault();
                setViaKeyboard(true);
                setOpen(true);
              }
            }}
          />
          <button
            type="button"
            className={styles.calendarButton}
            aria-label={`Abrir calendario: ${label}`}
            aria-expanded={open}
            aria-controls={open ? `${id}-panel` : undefined}
            onClick={() => {
              setViaKeyboard(true);
              setOpen((current) => !current);
            }}
          >
            <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false">
              <rect x="2.5" y="3.5" width="15" height="14" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <path d="M2.5 8h15M6.5 2v3M13.5 2v3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </span>
      </Field>
      {open ? (
        <DateTimePicker
          id={id}
          label={label}
          value={value}
          defaultTime={defaultTime}
          onChange={onChange}
          onClose={close}
          focusGrid={viaKeyboard}
        />
      ) : null}
    </div>
  );
}
