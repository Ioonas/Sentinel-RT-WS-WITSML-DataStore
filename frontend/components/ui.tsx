import { useState } from "react";
import type {
  ButtonHTMLAttributes,
  Ref,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";
import styles from "./ui.module.css";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** React 19 pasa `ref` como prop normal. */
  ref?: Ref<HTMLButtonElement>;
  variant?: "primary" | "secondary" | "danger" | "ghost";
  size?: "sm" | "md";
};

export function Button({
  variant = "secondary",
  size = "md",
  className,
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      className={[styles.button, styles[variant], styles[size], className]
        .filter(Boolean)
        .join(" ")}
    />
  );
}

export function Card({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <section className={[styles.card, className].filter(Boolean).join(" ")}>{children}</section>;
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className={styles.pageHeader}>
      <div>
        <h1>{title}</h1>
        {description ? <p className={styles.muted}>{description}</p> : null}
      </div>
      {actions ? <div className={styles.actions}>{actions}</div> : null}
    </header>
  );
}

/** Marca de dato listo: va dentro del campo, a la derecha, y se anuncia con texto. */
function ValidIcon() {
  return (
    <svg
      className={styles.validIcon}
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label="Dato válido"
      role="img"
    >
      <circle cx="12" cy="12" r="9.5" />
      <path d="M7.8 12.4l2.7 2.6 5.7-5.9" />
    </svg>
  );
}

/**
 * Campo con etiqueta. Con ``valid`` se muestra la marca de validación en línea:
 * verde y con icono cuando el dato es correcto; sin marca mientras no lo sea.
 */
export function Field({
  label,
  hint,
  htmlFor,
  valid,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  valid?: boolean;
  children: ReactNode;
}) {
  return (
    <label className={styles.field} htmlFor={htmlFor}>
      <span className={styles.label}>{label}</span>
      {valid === undefined ? (
        children
      ) : (
        <span className={styles.control}>
          {children}
          {valid ? <ValidIcon /> : null}
        </span>
      )}
      {hint ? <span className={styles.hint}>{hint}</span> : null}
    </label>
  );
}

/**
 * Como ``Field``, para un control con varias partes interactivas (un combobox con su lista):
 * la etiqueta se liga con ``aria-labelledby`` y no envuelve la lista, así el nombre accesible
 * no incluye las opciones.
 */
export function FieldGroup({
  label,
  labelId,
  hint,
  valid,
  children,
}: {
  label: string;
  labelId: string;
  hint?: string;
  valid?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={styles.field} role="group" aria-labelledby={labelId}>
      <span className={styles.label} id={labelId}>
        {label}
      </span>
      <span className={styles.control}>
        {children}
        {valid ? <ValidIcon /> : null}
      </span>
      {hint ? <span className={styles.hint}>{hint}</span> : null}
    </div>
  );
}

/**
 * Atributos por tipo de dato: abren el teclado correcto en el celular y evitan
 * correcciones que estorban (mayúsculas en un correo, corrector en un código).
 * Lo que pase el llamador siempre gana.
 */
function inputDefaults(props: InputHTMLAttributes<HTMLInputElement>): InputHTMLAttributes<HTMLInputElement> {
  const decimal = props.step === "any" || (typeof props.step === "number" && !Number.isInteger(props.step));
  switch (props.type) {
    case "email":
      return { inputMode: "email", autoComplete: "email", autoCapitalize: "none", autoCorrect: "off", spellCheck: false, enterKeyHint: "next" };
    case "tel":
      return { inputMode: "tel", autoComplete: "tel", enterKeyHint: "next" };
    case "number":
      return { inputMode: decimal ? "decimal" : "numeric", enterKeyHint: "next" };
    case "search":
      return { inputMode: "search", enterKeyHint: "search", autoCapitalize: "none", spellCheck: false };
    case "url":
      return { inputMode: "url", autoCapitalize: "none", autoCorrect: "off", spellCheck: false, enterKeyHint: "next" };
    default:
      return {};
  }
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...inputDefaults(props)}
      {...props}
      className={[styles.input, props.className].filter(Boolean).join(" ")}
    />
  );
}

/** Ojo para mostrar la contraseña; con la línea cruzada cuando ya se ve. */
function PasswordEyeIcon({ hidden }: { hidden: boolean }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
      {hidden ? null : <path d="M3 3l18 18" />}
    </svg>
  );
}

export function PasswordInput({
  minLength,
  value,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const [visible, setVisible] = useState(false);
  const length = typeof value === "string" ? value.length : 0;
  const belowMin = typeof minLength === "number" && length < minLength;
  const counter =
    typeof minLength === "number"
      ? `${length} caracteres · mínimo ${minLength}`
      : `${length} caracteres`;
  return (
    <div className={styles.passwordBlock}>
      <div className={styles.passwordWrap}>
        <Input
          {...props}
          type={visible ? "text" : "password"}
          minLength={minLength}
          value={value}
          autoCapitalize="none"
          spellCheck={false}
        />
        <button
          type="button"
          className={styles.passwordToggle}
          aria-pressed={visible}
          aria-label={visible ? "Ocultar contraseña" : "Mostrar contraseña"}
          title={visible ? "Ocultar contraseña" : "Mostrar contraseña"}
          onClick={() => setVisible((current) => !current)}
        >
          <PasswordEyeIcon hidden={visible} />
        </button>
      </div>
      <span className={belowMin && length > 0 ? styles.counterWarn : styles.counter}>{counter}</span>
    </div>
  );
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={[styles.input, props.className].filter(Boolean).join(" ")} />;
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={[styles.input, props.className].filter(Boolean).join(" ")} />;
}

export function StatusBadge({
  status,
  label,
}: {
  status: "ok" | "warn" | "danger" | "neutral";
  label: string;
}) {
  return <span className={[styles.badge, styles[status]].join(" ")}>{label}</span>;
}

export function Alert({
  tone = "danger",
  children,
}: {
  tone?: "danger" | "warn" | "ok" | "info";
  children: ReactNode;
}) {
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={[styles.alert, styles[tone]].join(" ")}>
      {children}
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className={styles.empty}>{children}</div>;
}

export function Mono({ children }: { children: ReactNode }) {
  return <span className={styles.mono}>{children}</span>;
}

export function Spinner() {
  return <span aria-label="Cargando" className={styles.spinner} />;
}
