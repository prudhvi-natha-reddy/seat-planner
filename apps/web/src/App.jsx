import { lazy, Suspense } from "react";
import { Routes, Route } from "react-router-dom";
import { Layout } from "./components/Layout.jsx";
import { RequireRole } from "./components/RequireRole.jsx";
import { EventList } from "./pages/EventList.jsx";
import { EventDetail } from "./pages/EventDetail.jsx";
import { AuthPage } from "./pages/Auth.jsx";
import { OrderPage } from "./pages/OrderPage.jsx";
import { MyTickets } from "./pages/MyTickets.jsx";
import { NotFound } from "./pages/NotFound.jsx";
import { OrganizerHome } from "./pages/organizer/OrganizerHome.jsx";
import { EventEditor } from "./pages/organizer/EventEditor.jsx";
import { Analytics } from "./pages/organizer/Analytics.jsx";
import { ApplyOrganizer } from "./pages/ApplyOrganizer.jsx";
import { AdminPage } from "./pages/admin/AdminPage.jsx";
import { AdminOrder } from "./pages/admin/AdminOrder.jsx";
import { StaffHome } from "./pages/StaffHome.jsx";
import { Skeleton } from "./components/ui.jsx";

// Code-split: the scanner pulls in the QR decoding library, which buyers never need.
const ScannerPage = lazy(() =>
  import("./pages/staff/ScannerPage.jsx").then((m) => ({ default: m.ScannerPage })),
);
const staffOnly = (page) => <RequireRole roles={["staff"]}>{page}</RequireRole>;
const adminOnly = (page) => <RequireRole roles={["admin"]}>{page}</RequireRole>;

const organizerOnly = (page) => <RequireRole roles={["organizer"]}>{page}</RequireRole>;

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<EventList />} />
        <Route path="events/:id" element={<EventDetail />} />
        <Route path="orders/:id" element={<OrderPage />} />
        <Route
          path="tickets"
          element={
            <RequireRole roles={["buyer"]}>
              <MyTickets />
            </RequireRole>
          }
        />
        <Route path="login" element={<AuthPage mode="login" />} />
        <Route path="register" element={<AuthPage mode="register" />} />
        <Route path="organizer" element={organizerOnly(<OrganizerHome />)} />
        <Route path="organizer/events/new" element={organizerOnly(<EventEditor />)} />
        <Route path="organizer/events/:id" element={organizerOnly(<EventEditor />)} />
        <Route path="organizer/events/:id/analytics" element={organizerOnly(<Analytics />)} />
        <Route path="staff" element={staffOnly(<StaffHome />)} />
        <Route
          path="staff/events/:id/scan"
          element={staffOnly(
            <Suspense fallback={<Skeleton className="h-96" />}>
              <ScannerPage />
            </Suspense>,
          )}
        />
        <Route
          path="apply"
          element={
            <RequireRole roles={["buyer", "organizer"]}>
              <ApplyOrganizer />
            </RequireRole>
          }
        />
        <Route path="admin" element={adminOnly(<AdminPage />)} />
        <Route path="admin/orders/:id" element={adminOnly(<AdminOrder />)} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
