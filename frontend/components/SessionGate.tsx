import { useEffect, useState, type ReactNode } from "react";
import { Alert, Spinner } from "./ui";
import { ApiError, api, type SessionView } from "@/lib/api";
import { Navigate, useLocation } from "react-router";

type SessionState = "checking" | "signed-in" | "anonymous" | "error";

// La cookie de sesión es httponly: la interfaz no puede leerla. Se pregunta a la API
// antes de mostrar contenido privado; sin sesión se envía al inicio de sesión.
export function SessionGate({ children }: { children: ReactNode }) {
  const location = useLocation();
  const [state, setState] = useState<SessionState>("checking");
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<SessionView>("/profile")
      .then(() => {
        if (!cancelled) setState("signed-in");
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        if (caught instanceof ApiError && caught.status === 401) {
          setState("anonymous");
          return;
        }
        setMessage(caught instanceof ApiError ? caught.message : "No se pudo verificar la sesión.");
        setState("error");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (state === "checking") return <Spinner />;
  if (state === "anonymous") {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/admin/login?next=${next}`} replace />;
  }
  if (state === "error") return <Alert>{message}</Alert>;
  return <>{children}</>;
}
