import { Suspense } from "react";
import { Outlet } from "react-router";
import { ReauthProvider } from "@/components/Reauth";
import { SessionGate } from "@/components/SessionGate";
import { Shell } from "@/components/Shell";
import { PageSkeleton } from "@/components/Progress";

export default function DashboardLayout() {
  return (
    <SessionGate>
      <ReauthProvider>
        <Shell>
          <Suspense fallback={<PageSkeleton />}>
            <Outlet />
          </Suspense>
        </Shell>
      </ReauthProvider>
    </SessionGate>
  );
}
