import { useId, useState, type InputHTMLAttributes } from "react";
import { Input } from "./ui";
import styles from "./ui.module.css";
import { formatMasked, fromIsoLocal, maskPlaceholder, parseMasked, type MaskKind } from "@/lib/masks";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> & {
  mask: MaskKind;
  /** Valor en formato datetime-local ("aaaa-mm-ddThh:mm"), igual que antes. */
  value: string;
  onValueChange: (value: string) => void;
};

/**
 * Campo con máscara dd/mm/aaaa (y hh:mm). Muestra el formato mientras se escribe,
 * abre el teclado numérico y avisa cuando la fecha no existe, sin perder lo escrito.
 */
export function MaskedInput({ mask, value, onValueChange, onBlur, id, ...props }: Props) {
  const reactId = useId();
  const hintId = `${id ?? reactId}-mask-hint`;
  const [display, setDisplay] = useState(() => fromIsoLocal(mask, value));
  const [lastValue, setLastValue] = useState(value);

  // Si el padre cambia el valor (presets, limpiar), se refleja en el texto visible.
  if (value !== lastValue) {
    setLastValue(value);
    const current = parseMasked(mask, display);
    const currentIso = current.status === "ok" ? current.value : "";
    if (value !== currentIso) setDisplay(fromIsoLocal(mask, value));
  }

  const parsed = parseMasked(mask, display);
  const problem = parsed.status === "invalid" ? parsed.reason : parsed.status === "partial" ? `Complete ${maskPlaceholder(mask)}.` : null;

  return (
    <>
      <Input
        {...props}
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder={maskPlaceholder(mask)}
        value={display}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? hintId : props["aria-describedby"]}
        onChange={(event) => {
          const next = formatMasked(mask, event.target.value);
          setDisplay(next);
          const result = parseMasked(mask, next);
          const iso = result.status === "ok" ? result.value : "";
          setLastValue(iso);
          onValueChange(iso);
        }}
        onBlur={onBlur}
      />
      {problem ? (
        <span id={hintId} className={styles.counterWarn} role="status">
          {problem}
        </span>
      ) : null}
    </>
  );
}
