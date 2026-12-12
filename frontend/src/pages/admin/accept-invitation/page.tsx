import { Link } from "@/components/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Field, Input, PasswordInput, Spinner } from "@/components/ui";
import { ApiError, api, type UserView } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { roleDescription, roleLabel } from "@/lib/labels";
import styles from "../auth.module.css";

type InvitationPreview = {
  email: string;
  role: string;
  expires_at: string;
  invited_by: string | null;
  linked_service_account: string | null;
};

const MIN_PASSWORD = 15;

export default function AcceptInvitationPage() {
  const [token] = useState(() => new URLSearchParams(window.location.search).get("token") ?? "");
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [created, setCreated] = useState<UserView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    // El token va en el cuerpo de la petición para que no quede en los registros del servidor web.
    api<InvitationPreview>("/invitations/preview", { method: "POST", body: JSON.stringify({ token }) })
      .then(setPreview)
      .catch((caught) =>
        setPreviewError(caught instanceof ApiError ? caught.message : "No se pudo revisar la invitación."),
      );
  }, [token]);

  const mismatch = confirm.length > 0 && confirm !== password;
  const tooShort = password.length > 0 && password.length < MIN_PASSWORD;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password !== confirm) {
      setError("Las contraseñas no coinciden.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const user = await api<UserView>("/invitations/accept", {
        method: "POST",
        body: JSON.stringify({ token, password, display_name: displayName.trim() || null }),
      });
      setCreated(user);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "No se pudo aceptar la invitación.");
    } finally {
      setBusy(false);
    }
  }

  const roleText = preview
    ? preview.linked_service_account
      ? `Verá, sin poder cambiarlos, los pozos y objetos de la cuenta de servicio «${preview.linked_service_account}».`
      : roleDescription(preview.role)
    : null;

  return (
    <main className={styles.page}>
      <section className={styles.panel} aria-labelledby="invite-title">
        <div className={styles.brand}>
          <span className={styles.mark} aria-hidden="true" />
          <div>
            <div className={styles.title} id="invite-title">
              {created ? "Cuenta creada" : "Aceptar invitación"}
            </div>
            <div className={styles.subtitle}>Sentinel RT&amp;WS WITSML DataStore</div>
          </div>
        </div>

        {!token ? (
          <Alert tone="warn">
            El enlace está incompleto. Ábralo directamente desde el correo de invitación o pida que se la reenvíen.
          </Alert>
        ) : null}

        {token && previewError ? (
          <Alert tone="warn">
            {previewError} Pida a quien le invitó que se la reenvíe desde la sección Usuarios del panel.
          </Alert>
        ) : null}

        {token && !preview && !previewError ? <Spinner /> : null}

        {created ? (
          <div className={styles.success}>
            <Alert tone="ok">
              Ya puede entrar con <strong>{created.email}</strong> y la contraseña que eligió.
            </Alert>
            <Link className={styles.primaryLink} href={`/admin/login?email=${encodeURIComponent(created.email)}`}>
              Iniciar sesión
            </Link>
          </div>
        ) : null}

        {preview && !created ? (
          <>
            <dl className={styles.facts}>
              <dt>Correo</dt>
              <dd>{preview.email}</dd>
              <dt>Rol</dt>
              <dd>
                {preview.linked_service_account ? "Lector vinculado" : roleLabel(preview.role)}
                {roleText ? <span className={styles.factNote}>{roleText}</span> : null}
              </dd>
              {preview.invited_by ? (
                <>
                  <dt>Le invitó</dt>
                  <dd>{preview.invited_by}</dd>
                </>
              ) : null}
              <dt>Vence</dt>
              <dd>{formatDateTime(preview.expires_at)}</dd>
            </dl>

            {error ? <Alert>{error}</Alert> : null}

            <form className={styles.form} onSubmit={submit}>
              <Field label="Su nombre" htmlFor="display-name" hint="Así le verán los demás en el panel y en la auditoría.">
                <Input
                  id="display-name"
                  autoComplete="name"
                  maxLength={255}
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              </Field>
              <Field
                label="Contraseña"
                htmlFor="password"
                hint={`Al menos ${MIN_PASSWORD} caracteres. Una frase larga es más fácil de recordar; no use su correo ni su nombre.`}
              >
                <PasswordInput
                  id="password"
                  autoComplete="new-password"
                  minLength={MIN_PASSWORD}
                  required
                  aria-invalid={tooShort || undefined}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </Field>
              <Field label="Repita la contraseña" htmlFor="password-confirm">
                <PasswordInput
                  id="password-confirm"
                  autoComplete="new-password"
                  required
                  aria-invalid={mismatch || undefined}
                  aria-describedby={mismatch ? "password-mismatch" : undefined}
                  value={confirm}
                  onChange={(event) => setConfirm(event.target.value)}
                />
                {mismatch ? (
                  <span id="password-mismatch" className={styles.fieldError}>
                    No coincide con la contraseña.
                  </span>
                ) : null}
              </Field>
              <Button type="submit" variant="primary" disabled={busy || mismatch || password.length < MIN_PASSWORD}>
                {busy ? "Creando cuenta…" : "Crear mi cuenta"}
              </Button>
            </form>
          </>
        ) : null}

        <div className={styles.links}>
          <Link href="/admin/login">Ir al inicio de sesión</Link>
        </div>
      </section>
    </main>
  );
}
