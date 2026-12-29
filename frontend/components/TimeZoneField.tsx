import { useId, useState } from "react";
import type { KeyboardEvent } from "react";
import { TIME_ZONES, suggestTimeZones } from "@/lib/timeZones";
import styles from "./TimeZoneField.module.css";
import uiStyles from "./ui.module.css";

/**
 * Zona horaria con autocompletado. Escribir filtra la lista por ciudad, abreviatura o
 * desfase; las flechas recorren las opciones y Enter elige una. El texto libre sigue
 * siendo válido: la validación del formato la hace quien usa el campo.
 */
export function TimeZoneField({
  id,
  labelId,
  value,
  onChange,
  invalid,
}: {
  id: string;
  labelId: string;
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // Al enfocar se ofrece la lista completa; solo al escribir se filtra por el texto.
  const [typing, setTyping] = useState(false);
  const options = typing ? suggestTimeZones(value) : TIME_ZONES;
  const current = TIME_ZONES.find((zone) => zone.value === value)?.value;

  function choose(optionValue: string) {
    onChange(optionValue);
    setTyping(false);
    setOpen(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((index) => (options.length ? (index + step + options.length) % options.length : 0));
    } else if (event.key === "Enter" && open && options[active]) {
      // Enter elige la opción y no envía el formulario.
      event.preventDefault();
      choose(options[active].value);
    } else if (event.key === "Escape" && open) {
      // Escape cierra solo la lista, no el diálogo que la contiene.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  }

  const activeId = open && options[active] ? `${listId}-${active}` : undefined;

  return (
    <div className={styles.wrap}>
      <input
        id={id}
        role="combobox"
        aria-labelledby={labelId}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={activeId}
        aria-invalid={invalid || undefined}
        autoComplete="off"
        spellCheck={false}
        maxLength={6}
        placeholder="-06:00"
        value={value}
        onFocus={() => {
          setTyping(false);
          setOpen(true);
          setActive(0);
        }}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          onChange(event.target.value);
          setTyping(true);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
        className={uiStyles.input}
      />
      {open ? (
        <ul id={listId} role="listbox" aria-labelledby={labelId} className={styles.listbox}>
          {options.length === 0 ? (
            <li className={styles.empty}>Sin coincidencias. Escriba un desfase como -06:00.</li>
          ) : (
            options.map((zone, index) => (
              <li
                key={zone.value}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={zone.value === current}
                data-current={index === active || undefined}
                className={styles.option}
                // El tooltip muestra las ciudades completas de la zona.
                title={zone.places}
                // mousedown evita que el blur cierre la lista antes de elegir.
                onMouseDown={(event) => {
                  event.preventDefault();
                  choose(zone.value);
                }}
                onMouseEnter={() => setActive(index)}
              >
                <span className={styles.offset}>{zone.value}</span>
                <span className={styles.name}>{zone.short}</span>
                <span className={styles.abbr}>{zone.abbreviation}</span>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}
