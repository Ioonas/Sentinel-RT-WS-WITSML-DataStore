import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router";
import { Alert, Button, Spinner } from "./ui";
import { ApiError, api, type SessionView } from "@/lib/api";

type SessionState =
  | { status: "checking" }
  | { status: "anonymous" }
  | { status: "error"; message: string }
  | { status: "signed-in"; session: SessionView };

const SessionContext = createContext<SessionView | null>(null);

/** Sesión verificada por SessionGate; solo se usa dentro de él. */
export function useSession(): SessionView | null {
  return useContext(SessionContext);
}

// La cookie de sesión es httponly: la interfaz no puede leerla. Se pregunta a la API
// antes de mostrar contenido privado; sin sesión se envía al inicio de sesión.
export function SessionGate({ children }: { children: ReactNode }) {
  const location = useLocation();
  const [state, setState] = useState<SessionState>({ status: "checking" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api<SessionView>("/profile")
      .then((session) => {
        if (!cancelled) setState({ status: "signed-in", session });
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        if (caught instanceof ApiError && caught.status === 401) {
          setState({ status: "anonymous" });
          return;
        }
        setState({
          status: "error",
          message: caught instanceof ApiError ? caught.message : "No se pudo verificar la sesión.",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (state.status === "checking") return <Spinner />;
  if (state.status === "anonymous") {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/admin/login?next=${next}`} replace />;
  }
  if (state.status === "error") {
    const retry = () => {
      setState({ status: "checking" });
      setAttempt((value) => value + 1);
    };
    return (
      <Alert>
        {state.message}{" "}
        <Button variant="ghost" size="sm" onClick={retry}>
          Reintentar
        </Button>
      </Alert>
    );
  }
  return (
    <SessionContext.Provider value={state.session}>{children}</SessionContext.Provider>
  );
}
