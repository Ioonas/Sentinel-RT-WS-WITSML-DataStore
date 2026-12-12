import { Link, useRouter } from "@/components/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Field, Input, PasswordInput } from "@/components/ui";
import { ApiError, api, type SetupStatus } from "@/lib/api";
import styles from "../auth.module.css";
import { SetupWizard } from "./SetupWizard";

// Solo se aceptan rutas internas de la administración; cualquier otra cosa va al resumen.
function requestedNextPath(): string {
  try {
    const next = new URLSearchParams(window.location.search).get("next") ?? "";
    if (next.startsWith("/admin/") && !next.startsWith("//") && !next.includes("\\")) {
      return next;
    }
  } catch {
    // Sin acceso a la URL (p. ej. entorno sin ventana): se usa la ruta por defecto.
  }
  return "/admin/overview";
}

export default function LoginPage() {
  const router = useRouter();
  const [setupCompleted, setSetupCompleted] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Tras aceptar una invitación se llega con el correo ya escrito.
  const [form, setForm] = useState(() => ({
    email: new URLSearchParams(window.location.search).get("email") ?? "",
    password: "",
  }));

  const [sessionEnded, setSessionEnded] = useState(false);

  useEffect(() => {
    // Llegó desde una sesión que el servidor ya no reconoce: se limpia lo guardado localmente.
    if (new URLSearchParams(window.location.search).get("reason") === "session_ended") {
      setSessionEnded(true);
      try {
        window.sessionStorage.clear();
        window.localStorage.clear();
      } catch {
        // Sin acceso al almacenamiento del navegador: el aviso se muestra igual.
      }
    }
  }, []);

  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusAttempt, setStatusAttempt] = useState(0);

  useEffect(() => {
    api<SetupStatus>("/setup/status")
      .then((status) => {
        setStatusError(null);
        setSetupCompleted(status.setup_completed);
      })
      .catch((caught: unknown) =>
        setStatusError(caught instanceof ApiError ? caught.message : "No se pudo consultar el estado del servidor."),
      );
  }, [statusAttempt]);

  function update(key: keyof typeof form, value: string) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/auth/sessions", {
        method: "POST",
        body: JSON.stringify({ email: form.email, password: form.password }),
      });
      router.push(requestedNextPath());
      router.refresh();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "No se pudo iniciar sesión.");
    } finally {
      setBusy(false);
    }
  }

  // El asistente avisa si otra persona completó el setup mientras tanto: se muestra el login.
  const showLogin = useCallback(() => {
    setError("La configuración inicial ya fue completada. Inicie sesión.");
    setSetupCompleted(true);
  }, []);
  const enterPanel = useCallback(() => {
    router.push("/admin/overview");
    router.refresh();
  }, [router]);

  if (setupCompleted === false) {
    return (
      <main className={`${styles.page} ${styles.pageTop}`}>
        <SetupWizard onAlreadyDone={showLogin} onCompleted={enterPanel} />
      </main>
    );
  }

  return (
    <main className={styles.page}>
      <section className={styles.panel} aria-labelledby="login-title">
        <div className={styles.brand}>
          <span className={styles.mark} aria-hidden="true" />
          <div>
            <div className={styles.title} id="login-title">
              Sentinel RT&amp;WS WITSML DataStore
            </div>
            <div className={styles.subtitle}>Administración</div>
          </div>
        </div>

        {setupCompleted === null && !statusError ? <p className={styles.note}>Comprobando el servidor…</p> : null}
        {statusError ? (
          <Alert>
            {statusError}{" "}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setStatusError(null);
                setStatusAttempt((value) => value + 1);
              }}
            >
              Reintentar
            </Button>
          </Alert>
        ) : null}

        {error ? <Alert>{error}</Alert> : null}
        {sessionEnded ? (
          <Alert tone="warn">
            Su sesión terminó. Si su cuenta fue eliminada, ya no puede iniciar sesión; contacte a un superadministrador.
          </Alert>
        ) : null}

        <form className={styles.form} onSubmit={submit}>
          {setupCompleted ? (
            <>
              <Field label="Correo" htmlFor="email">
                <Input
                  id="email"
                  type="email"
                  autoComplete="username"
                  required
                  value={form.email}
                  onChange={(event) => update("email", event.target.value)}
                />
              </Field>
              <Field label="Contraseña" htmlFor="password">
                <PasswordInput
                  id="password"
                  autoComplete="current-password"
                  required
                  value={form.password}
                  onChange={(event) => update("password", event.target.value)}
                />
              </Field>
              <Button type="submit" variant="primary" disabled={busy}>
                {busy ? "Ingresando…" : "Iniciar sesión"}
              </Button>
            </>
          ) : null}
        </form>

        {setupCompleted ? (
          <div className={styles.links}>
            <Link href="/admin/recover">Recuperar acceso</Link>
          </div>
        ) : null}
        {setupCompleted ? (
          <p className={styles.note}>
            Los mensajes de credenciales son genéricos y no confirman la existencia de cuentas.
          </p>
        ) : null}
      </section>
    </main>
  );
}
