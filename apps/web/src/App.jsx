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
import { StaffHome } from "./pages/StaffHome.jsx";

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
        <Route
          path="staff"
          element={
            <RequireRole roles={["staff"]}>
              <StaffHome />
            </RequireRole>
          }
        />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
