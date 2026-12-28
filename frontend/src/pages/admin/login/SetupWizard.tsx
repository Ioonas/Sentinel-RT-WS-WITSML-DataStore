import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Alert, Button, Input, PasswordInput } from "@/components/ui";
import { sanitizePhone } from "@/lib/masks";
import { ApiError, api, type SetupMailCheck } from "@/lib/api";
import {
  contextTermIn,
  DEFAULT_SERVICE_DESCRIPTION,
  DEFAULT_SERVICE_NAME,
  PASSWORD_MIN,
  stepForServerMessage,
  validateAccount,
  validateServer,
  type FieldErrors,
  type SetupForm,
} from "./setupRules";
import styles from "./setup.module.css";

const STEPS = [
  { title: "Su cuenta", summary: "Primer superadministrador" },
  { title: "Datos del servidor", summary: "Contacto público" },
  { title: "Revisar", summary: "Confirmar y entrar" },
] as const;

type MailState =
  | { kind: "checking" }
  | { kind: "ready" }
  | { kind: "failed"; message: string }
  | { kind: "unknown" };

const EMPTY: SetupForm = {
  admin_name: "",
  admin_email: "",
  admin_password: "",
  admin_password_confirm: "",
  contact_email: "",
  contact_phone: "",
  server_name: "",
  server_description: "",
};

function SetupField({
  id,
  label,
  hint,
  error,
  optional,
  children,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  error?: string;
  optional?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={styles.field}>
      <label className={styles.label} htmlFor={id}>
        {label}
        {optional ? <span className={styles.optional}> (opcional)</span> : null}
      </label>
      {children}
      {error ? (
        <p className={styles.fieldError} id={`${id}-error`}>
          {error}
        </p>
      ) : hint ? (
        <p className={styles.hint} id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function describedBy(id: string, error?: string, hint?: boolean): string | undefined {
  if (error) return `${id}-error`;
  return hint ? `${id}-hint` : undefined;
}

export function SetupWizard({ onAlreadyDone, onCompleted }: { onAlreadyDone: () => void; onCompleted: () => void }) {
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<SetupForm>(EMPTY);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mail, setMail] = useState<MailState>({ kind: "checking" });
  const [mailAttempt, setMailAttempt] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);

  useEffect(() => {
    let active = true;
    setMail({ kind: "checking" });
    api<SetupMailCheck>("/setup/mail-check")
      .then((result) => {
        if (!active) return;
        setMail(result.ready ? { kind: "ready" } : { kind: "failed", message: result.message ?? "" });
      })
      .catch((caught: unknown) => {
        if (!active) return;
        if (caught instanceof ApiError && caught.status === 409) {
          onAlreadyDone();
          return;
        }
        // Sin respuesta de la comprobación: no se bloquea; el servidor vuelve a comprobar al final.
        setMail({ kind: "unknown" });
      });
    return () => {
      active = false;
    };
  }, [mailAttempt, onAlreadyDone]);

  useEffect(() => {
    // Al cambiar de paso, el foco va al título para que el lector de pantalla anuncie dónde está.
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [step]);

  function update(key: keyof SetupForm, value: string) {
    setForm((current) => ({ ...current, [key]: value }));
    if (errors[key]) setErrors((current) => ({ ...current, [key]: undefined }));
  }

  function goTo(next: number) {
    setServerError(null);
    setStep(next);
  }

  function next(event: FormEvent) {
    event.preventDefault();
    const found = step === 0 ? validateAccount(form) : validateServer(form);
    setErrors(found);
    const firstKey = Object.keys(found)[0];
    if (firstKey) {
      document.getElementById(fieldId(firstKey as keyof SetupForm))?.focus();
      return;
    }
    goTo(step + 1);
  }

  async function complete() {
    const accountErrors = validateAccount(form);
    const serverErrors = validateServer(form);
    if (Object.keys(accountErrors).length || Object.keys(serverErrors).length) {
      setErrors({ ...accountErrors, ...serverErrors });
      goTo(Object.keys(accountErrors).length ? 0 : 1);
      return;
    }
    setBusy(true);
    setServerError(null);
    try {
      await api("/setup", {
        method: "POST",
        body: JSON.stringify({
          contact_email: form.contact_email.trim(),
          contact_phone: form.contact_phone.trim(),
          admin_email: form.admin_email.trim(),
          admin_name: form.admin_name.trim(),
          admin_password: form.admin_password,
          server_name: form.server_name.trim() || undefined,
          server_description: form.server_description.trim() || undefined,
        }),
      });
      onCompleted();
    } catch (caught) {
      const message = caught instanceof ApiError ? caught.message : "No se pudo completar la configuración.";
      if (caught instanceof ApiError && caught.status === 409) {
        onAlreadyDone();
        return;
      }
      if (/smtp/i.test(message)) {
        setMail({ kind: "failed", message });
        setBusy(false);
        return;
      }
      const target = stepForServerMessage(message);
      if (target !== null) setStep(target);
      setServerError(message);
    } finally {
      setBusy(false);
    }
  }

  const passwordTerm =
    form.admin_password.length > 0 ? contextTermIn(form.admin_password, form.admin_name, form.admin_email) : null;
  const passwordChecks = [
    { ok: form.admin_password.length >= PASSWORD_MIN, text: `Al menos ${PASSWORD_MIN} caracteres` },
    {
      ok: form.admin_password.length > 0 && !passwordTerm,
      text: "Sin su nombre, su correo, «sentinel» ni «witsml»",
    },
    {
      ok: form.admin_password.length > 0 && form.admin_password === form.admin_password_confirm,
      text: "Las dos contraseñas coinciden",
    },
  ];

  const mailBlocked = mail.kind === "failed";

  return (
    <div className={styles.wizard}>
      <header className={styles.header}>
        <div className={styles.brand}>
          <span className={styles.mark} aria-hidden="true" />
          <span>Sentinel RT&amp;WS WITSML DataStore</span>
        </div>
        <h1 className={styles.title}>Configuración inicial</h1>
        <p className={styles.lead}>
          Cree la cuenta que administrará el servidor y los datos de contacto que verán los clientes WITSML. Se hace una
          sola vez; el contacto y el nombre del servicio se pueden cambiar después en Configuración.
        </p>
      </header>

      <ol className={styles.steps} aria-label="Pasos">
        {STEPS.map((item, index) => {
          const state = index < step ? "done" : index === step ? "current" : "todo";
          return (
            <li key={item.title} className={styles.step} data-state={state} aria-current={state === "current" ? "step" : undefined}>
              <span className={styles.stepNumber} aria-hidden="true">
                {state === "done" ? "✓" : index + 1}
              </span>
              <span className={styles.stepText}>
                <span className={styles.stepTitle}>{item.title}</span>
                <span className={styles.stepSummary}>{item.summary}</span>
              </span>
            </li>
          );
        })}
      </ol>

      <MailNotice mail={mail} compact={step !== 2} onRetry={() => setMailAttempt((value) => value + 1)} />

      <section className={styles.card} aria-labelledby="setup-step-title">
        <h2 id="setup-step-title" className={styles.stepHeading} tabIndex={-1} ref={headingRef}>
          {STEPS[step].title}
        </h2>
        {serverError ? <Alert>{serverError}</Alert> : null}

        {step === 0 ? (
          <form className={styles.form} onSubmit={next} noValidate>
            <p className={styles.stepIntro}>
              Será el primer superadministrador: podrá invitar a otras personas y crear cuentas de servicio.
            </p>
            <div className={styles.grid}>
              <SetupField id="admin-name" label="Nombre" error={errors.admin_name}>
                <Input
                  id="admin-name"
                  autoComplete="name"
                  autoFocus
                  value={form.admin_name}
                  aria-invalid={errors.admin_name ? true : undefined}
                  aria-describedby={describedBy("admin-name", errors.admin_name)}
                  onChange={(event) => update("admin_name", event.target.value)}
                />
              </SetupField>
              <SetupField
                id="admin-email"
                label="Correo"
                hint="Con él iniciará sesión y recuperará el acceso."
                error={errors.admin_email}
              >
                <Input
                  id="admin-email"
                  type="email"
                  autoComplete="username"
                  value={form.admin_email}
                  aria-invalid={errors.admin_email ? true : undefined}
                  aria-describedby={describedBy("admin-email", errors.admin_email, true)}
                  onChange={(event) => update("admin_email", event.target.value)}
                />
              </SetupField>
            </div>
            <div className={styles.grid}>
              <SetupField id="admin-password" label="Contraseña" error={errors.admin_password}>
                <PasswordInput
                  id="admin-password"
                  autoComplete="new-password"
                  minLength={PASSWORD_MIN}
                  value={form.admin_password}
                  aria-invalid={errors.admin_password ? true : undefined}
                  aria-describedby={["admin-password-rules", errors.admin_password ? "admin-password-error" : ""]
                    .filter(Boolean)
                    .join(" ")}
                  onChange={(event) => update("admin_password", event.target.value)}
                />
              </SetupField>
              <SetupField id="admin-password-confirm" label="Repita la contraseña" error={errors.admin_password_confirm}>
                <PasswordInput
                  id="admin-password-confirm"
                  autoComplete="new-password"
                  value={form.admin_password_confirm}
                  aria-invalid={errors.admin_password_confirm ? true : undefined}
                  aria-describedby={describedBy("admin-password-confirm", errors.admin_password_confirm)}
                  onChange={(event) => update("admin_password_confirm", event.target.value)}
                />
              </SetupField>
            </div>
            <ul className={styles.rules} id="admin-password-rules" aria-label="Requisitos de la contraseña">
              {passwordChecks.map((check) => (
                <li key={check.text} data-ok={check.ok}>
                  <span aria-hidden="true">{check.ok ? "✓" : "○"}</span>
                  {check.text}
                  <span className={styles.srOnly}>{check.ok ? " (cumple)" : " (pendiente)"}</span>
                </li>
              ))}
              <li data-ok="info">
                <span aria-hidden="true">·</span>
                El servidor también rechaza contraseñas comunes o filtradas.
              </li>
            </ul>
            <div className={styles.actions}>
              <span />
              <Button type="submit" variant="primary">
                Continuar
              </Button>
            </div>
          </form>
        ) : null}

        {step === 1 ? (
          <form className={styles.form} onSubmit={next} noValidate>
            <p className={styles.stepIntro}>
              Estos datos se publican en la respuesta de capacidades (WMLS_GetCap) para que los clientes sepan a quién
              contactar.
            </p>
            <div className={styles.grid}>
              <SetupField id="contact-email" label="Correo de contacto" error={errors.contact_email}>
                <Input
                  id="contact-email"
                  type="email"
                  autoComplete="email"
                  autoFocus
                  value={form.contact_email}
                  aria-invalid={errors.contact_email ? true : undefined}
                  aria-describedby={describedBy("contact-email", errors.contact_email)}
                  onChange={(event) => update("contact_email", event.target.value)}
                />
              </SetupField>
              <SetupField
                id="contact-phone"
                label="Teléfono de contacto"
                hint="Por ejemplo: +52 993 262 1105"
                error={errors.contact_phone}
              >
                <Input
                  id="contact-phone"
                  type="tel"
                  autoComplete="tel"
                  maxLength={32}
                  value={form.contact_phone}
                  aria-invalid={errors.contact_phone ? true : undefined}
                  aria-describedby={describedBy("contact-phone", errors.contact_phone, true)}
                  onChange={(event) => update("contact_phone", sanitizePhone(event.target.value))}
                />
              </SetupField>
            </div>
            <SetupField
              id="server-name"
              label="Nombre del servicio"
              optional
              hint={`Si lo deja vacío: ${DEFAULT_SERVICE_NAME}`}
              error={errors.server_name}
            >
              <Input
                id="server-name"
                maxLength={255}
                placeholder={DEFAULT_SERVICE_NAME}
                value={form.server_name}
                aria-invalid={errors.server_name ? true : undefined}
                aria-describedby={describedBy("server-name", errors.server_name, true)}
                onChange={(event) => update("server_name", event.target.value)}
              />
            </SetupField>
            <SetupField
              id="server-description"
              label="Descripción del servicio"
              optional
              hint={`Si la deja vacía: ${DEFAULT_SERVICE_DESCRIPTION}`}
            >
              <Input
                id="server-description"
                maxLength={512}
                placeholder={DEFAULT_SERVICE_DESCRIPTION}
                value={form.server_description}
                aria-describedby="server-description-hint"
                onChange={(event) => update("server_description", event.target.value)}
              />
            </SetupField>
            <CapPreview form={form} />
            <div className={styles.actions}>
              <Button type="button" variant="ghost" onClick={() => goTo(0)}>
                Atrás
              </Button>
              <Button type="submit" variant="primary">
                Continuar
              </Button>
            </div>
          </form>
        ) : null}

        {step === 2 ? (
          <div className={styles.form}>
            <p className={styles.stepIntro}>
              Revise los datos. Al confirmar se crea su cuenta y entra al panel; esta pantalla no vuelve a aparecer.
            </p>
            <div className={styles.review}>
              <ReviewGroup title="Su cuenta" onEdit={() => goTo(0)}>
                <ReviewRow label="Nombre" value={form.admin_name} />
                <ReviewRow label="Correo" value={form.admin_email} />
                <ReviewRow label="Contraseña" value={`${form.admin_password.length} caracteres`} />
              </ReviewGroup>
              <ReviewGroup title="Datos del servidor" onEdit={() => goTo(1)}>
                <ReviewRow label="Correo de contacto" value={form.contact_email} />
                <ReviewRow label="Teléfono" value={form.contact_phone} />
                <ReviewRow label="Nombre del servicio" value={form.server_name.trim() || DEFAULT_SERVICE_NAME} />
                <ReviewRow
                  label="Descripción"
                  value={form.server_description.trim() || DEFAULT_SERVICE_DESCRIPTION}
                />
              </ReviewGroup>
            </div>
            <div className={styles.actions}>
              <Button type="button" variant="ghost" onClick={() => goTo(1)} disabled={busy}>
                Atrás
              </Button>
              <Button
                type="button"
                variant="primary"
                onClick={complete}
                disabled={busy || mailBlocked || mail.kind === "checking"}
              >
                {busy ? "Creando la cuenta…" : "Completar configuración"}
              </Button>
            </div>
            {mailBlocked ? (
              <p className={styles.blockedNote}>
                Para completar, el servidor necesita enviar correo. Corrija SMTP y pulse «Comprobar de nuevo».
              </p>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}

function fieldId(key: keyof SetupForm): string {
  return key.replace(/_/g, "-");
}

function MailNotice({ mail, compact, onRetry }: { mail: MailState; compact: boolean; onRetry: () => void }) {
  if (mail.kind === "checking") {
    return compact ? null : <p className={styles.mailLine}>Comprobando el correo saliente…</p>;
  }
  if (mail.kind === "ready") {
    return compact ? null : (
      <p className={styles.mailLine} data-tone="ok">
        <span aria-hidden="true">✓</span> El servidor puede enviar correo.
      </p>
    );
  }
  if (mail.kind === "unknown") {
    return compact ? null : (
      <p className={styles.mailLine}>
        No se pudo comprobar el correo saliente; el servidor lo comprobará al completar.
      </p>
    );
  }
  return (
    <div className={styles.mailProblem} role="status">
      <div>
        <strong>El servidor no puede enviar correo.</strong> Sin correo no se pueden enviar invitaciones ni recuperar el
        acceso, así que la configuración se rechazará hasta corregirlo.
        <span className={styles.mailDetail}>Motivo: {mail.message || "sin detalle"}</span>
        <span className={styles.mailDetail}>
          Revise las variables SENTINEL_SMTP_* del archivo .env del servidor y reinicie la API administrativa. Puede
          seguir llenando los pasos mientras tanto.
        </span>
      </div>
      <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
        Comprobar de nuevo
      </Button>
    </div>
  );
}

function CapPreview({ form }: { form: SetupForm }) {
  const name = form.server_name.trim() || DEFAULT_SERVICE_NAME;
  const description = form.server_description.trim() || DEFAULT_SERVICE_DESCRIPTION;
  return (
    <figure className={styles.preview}>
      <figcaption>Así lo verán los clientes WITSML</figcaption>
      <pre>
        <code>
          {`<contact>
  <name>${name}</name>
  <email>${form.contact_email.trim() || "…"}</email>
  <phone>${form.contact_phone.trim() || "…"}</phone>
</contact>
<description>${description}</description>`}
        </code>
      </pre>
    </figure>
  );
}

function ReviewGroup({ title, onEdit, children }: { title: string; onEdit: () => void; children: ReactNode }) {
  return (
    <div className={styles.reviewGroup}>
      <div className={styles.reviewHead}>
        <h3>{title}</h3>
        <Button type="button" size="sm" variant="ghost" onClick={onEdit}>
          Cambiar
        </Button>
      </div>
      <dl>{children}</dl>
    </div>
  );
}

function ReviewRow({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.reviewRow}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
