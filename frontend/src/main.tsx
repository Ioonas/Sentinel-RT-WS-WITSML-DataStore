import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
// Fuentes autohospedadas: la interfaz no contacta CDN externos (ui-spec §12, criterio 30).
import "@fontsource-variable/roboto-flex";
import "@fontsource-variable/jetbrains-mono";
import "./pages/globals.css";
import DashboardLayout from "./pages/admin/(dashboard)/layout";
import { Link } from "@/components/navigation";
import { Card, EmptyState, PageHeader, Spinner } from "@/components/ui";
import { PageSkeleton } from "@/components/Progress";

const LoginPage = lazy(() => import("./pages/admin/login/page"));
const RecoverPage = lazy(() => import("./pages/admin/recover/page"));
const ResetPasswordPage = lazy(() => import("./pages/admin/reset-password/page"));
const AcceptInvitationPage = lazy(() => import("./pages/admin/accept-invitation/page"));
const SessionEndPage = lazy(() => import("./pages/admin/session-end/page"));
const OverviewPage = lazy(() => import("./pages/admin/(dashboard)/overview/page"));
const ServerConfigurationPage = lazy(
  () => import("./pages/admin/(dashboard)/server-configuration/page"),
);
const ServiceAccountsPage = lazy(
  () => import("./pages/admin/(dashboard)/service-accounts/page"),
);
const AdminUsersPage = lazy(() => import("./pages/admin/(dashboard)/admin-users/page"));
const AccessPage = lazy(() => import("./pages/admin/(dashboard)/access/page"));
const ObjectsPage = lazy(() => import("./pages/admin/(dashboard)/objects/page"));
const NewObjectPage = lazy(() => import("./pages/admin/(dashboard)/objects/new/page"));
const AuditPage = lazy(() => import("./pages/admin/(dashboard)/audit/page"));
const ProfilePage = lazy(() => import("./pages/admin/(dashboard)/profile/page"));

// La sesión es una cookie httponly: solo el servidor (nginx) puede comprobarla antes de
// servir la interfaz. Aquí, una respuesta 401 de la API lleva al inicio de sesión.
function NotFound() {
  return (
    <Card>
      <PageHeader title="Página no encontrada" />
      <EmptyState>
        <Link href="/admin/overview">Ir al resumen</Link>
      </EmptyState>
    </Card>
  );
}

function App() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Routes>
        <Route path="/" element={<Navigate to="/admin/overview" replace />} />
        <Route path="/admin" element={<Navigate to="/admin/overview" replace />} />
        <Route path="/admin/login" element={<LoginPage />} />
        <Route path="/admin/recover" element={<RecoverPage />} />
        <Route path="/admin/reset-password" element={<ResetPasswordPage />} />
        <Route path="/admin/accept-invitation" element={<AcceptInvitationPage />} />
        <Route path="/admin/session-end" element={<SessionEndPage />} />
        <Route element={<DashboardLayout />}>
          <Route path="/admin/overview" element={<OverviewPage />} />
          <Route path="/admin/server-configuration" element={<ServerConfigurationPage />} />
          <Route path="/admin/service-accounts" element={<ServiceAccountsPage />} />
          <Route path="/admin/admin-users" element={<AdminUsersPage />} />
          <Route path="/admin/access" element={<AccessPage />} />
          <Route path="/admin/objects" element={<ObjectsPage />} />
          <Route path="/admin/objects/new" element={<NewObjectPage />} />
          <Route path="/admin/audit" element={<AuditPage />} />
          <Route path="/admin/profile" element={<ProfilePage />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
