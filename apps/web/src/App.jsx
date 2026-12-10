import { lazy, Suspense } from "react";
import { Routes, Route } from "react-router-dom";
import { Layout } from "./components/Layout.jsx";
import { RequireRole, RequireGate } from "./components/RequireRole.jsx";
import { PAGES, routePath } from "./navigation/navConfig.js";
import { EventList } from "./pages/EventList.jsx";
import { EventDetail } from "./pages/EventDetail.jsx";
import { AuthPage } from "./pages/Auth.jsx";
import { OrderPage } from "./pages/OrderPage.jsx";
import { MyTickets } from "./pages/MyTickets.jsx";
import { NotFound } from "./pages/NotFound.jsx";
import { Profile } from "./pages/Profile.jsx";
import { Dashboard } from "./pages/organizer/Dashboard.jsx";
import { OrganizerHome } from "./pages/organizer/OrganizerHome.jsx";
import { EventEditor } from "./pages/organizer/EventEditor.jsx";
import { Analytics } from "./pages/organizer/Analytics.jsx";
import { AnalyticsPicker } from "./pages/organizer/AnalyticsPicker.jsx";
import { ApplyOrganizer } from "./pages/ApplyOrganizer.jsx";
import { AdminPage } from "./pages/admin/AdminPage.jsx";
import { AdminOrder } from "./pages/admin/AdminOrder.jsx";
import { StaffHome } from "./pages/StaffHome.jsx";
import { Skeleton } from "./components/ui.jsx";

// Code-split: the scanner pulls in the QR decoding library, which buyers never need.
const ScannerPage = lazy(() =>
  import("./pages/staff/ScannerPage.jsx").then((m) => ({ default: m.ScannerPage })),
);

/**
 * The guard for a page's `access` (navigation/navConfig.js). Pages the navigation links to are
 * guarded through this, with the same entry the navigation reads, so the two cannot disagree.
 * Gate pages: a `user` account with at least one gate assignment (gate access is not a role).
 */
const guard = (access, page) => {
  if (access === "public") return page;
  if (access === "gate") return <RequireGate>{page}</RequireGate>;
  return <RequireRole roles={access}>{page}</RequireRole>;
};
const organizerOnly = (page) => guard(PAGES.dashboard.access, page);
const adminOnly = (page) => guard(PAGES.admin.access, page);

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<EventList />} />
        <Route path="events/:id" element={<EventDetail />} />
        <Route path="orders/:id" element={<OrderPage />} />
        <Route
          path={routePath(PAGES.tickets)}
          element={guard(PAGES.tickets.access, <MyTickets />)}
        />
        <Route path={routePath(PAGES.login)} element={<AuthPage mode="login" />} />
        <Route path={routePath(PAGES.register)} element={<AuthPage mode="register" />} />
        <Route path={routePath(PAGES.profile)} element={guard(PAGES.profile.access, <Profile />)} />
        <Route
          path={routePath(PAGES.dashboard)}
          element={guard(PAGES.dashboard.access, <Dashboard />)}
        />
        <Route
          path={routePath(PAGES.myEvents)}
          element={guard(PAGES.myEvents.access, <OrganizerHome />)}
        />
        <Route path="organizer/events/new" element={organizerOnly(<EventEditor />)} />
        <Route path="organizer/events/:id" element={organizerOnly(<EventEditor />)} />
        <Route
          path={routePath(PAGES.analytics)}
          element={guard(PAGES.analytics.access, <AnalyticsPicker />)}
        />
        <Route path="organizer/events/:id/analytics" element={organizerOnly(<Analytics />)} />
        <Route path={routePath(PAGES.gates)} element={guard(PAGES.gates.access, <StaffHome />)} />
        <Route
          path="staff/events/:id/scan"
          element={guard(
            PAGES.gates.access,
            <Suspense fallback={<Skeleton className="h-96" />}>
              <ScannerPage />
            </Suspense>,
          )}
        />
        <Route
          path={routePath(PAGES.apply)}
          element={guard(PAGES.apply.access, <ApplyOrganizer />)}
        />
        <Route path={routePath(PAGES.admin)} element={adminOnly(<AdminPage />)} />
        <Route path="admin/orders/:id" element={adminOnly(<AdminOrder />)} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
