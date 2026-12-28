import { Suspense } from "react";
import { Outlet, useLocation } from "react-router";
import { ReauthProvider } from "@/components/Reauth";
import { SessionGate } from "@/components/SessionGate";
import { Shell } from "@/components/Shell";
import { PageSkeleton, skeletonVariantFor } from "@/components/Progress";

export default function DashboardLayout() {
  // Mientras carga una vista, su esqueleto tiene la misma forma que el contenido que llegará.
  const { pathname } = useLocation();
  return (
    <SessionGate>
      <ReauthProvider>
        <Shell>
          <Suspense fallback={<PageSkeleton variant={skeletonVariantFor(pathname)} />}>
            <Outlet />
          </Suspense>
        </Shell>
      </ReauthProvider>
    </SessionGate>
  );
}
