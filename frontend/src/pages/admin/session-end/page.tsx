import { useEffect } from "react";
import { useNavigate } from "react-router";
import { Spinner } from "@/components/ui";

// Sesión que el servidor ya no reconoce (cuenta eliminada, sesión revocada o expirada).
// La cookie httponly la borra nginx en esta misma ruta (ver README); aquí se limpia la
// cookie legible y se lleva al inicio de sesión con el aviso.
export default function SessionEndPage() {
  const navigate = useNavigate();
  useEffect(() => {
    document.cookie = "sentinel_csrf=; path=/; max-age=0";
    navigate("/admin/login?reason=session_ended", { replace: true });
  }, [navigate]);
  return <Spinner />;
}
