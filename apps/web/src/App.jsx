import { Routes, Route } from "react-router-dom";
import { Layout } from "./components/Layout.jsx";
import { EventList } from "./pages/EventList.jsx";
import { EventDetail } from "./pages/EventDetail.jsx";
import { AuthPage } from "./pages/Auth.jsx";
import { OrderPage } from "./pages/OrderPage.jsx";

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<EventList />} />
        <Route path="events/:id" element={<EventDetail />} />
        <Route path="orders/:id" element={<OrderPage />} />
        <Route path="login" element={<AuthPage mode="login" />} />
        <Route path="register" element={<AuthPage mode="register" />} />
        <Route path="*" element={<p className="text-gray-500">Page not found.</p>} />
      </Route>
    </Routes>
  );
}
