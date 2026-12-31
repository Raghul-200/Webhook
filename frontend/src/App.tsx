import AppLayout from "./components/layout/AppLayout";
import AuthPage from "./pages/AuthPage";
import HomePage from "./pages/HomePage";
import { currentPage, paths } from "./utils/routes";

const page = currentPage();
if (location.pathname !== paths[page]) {
  history.replaceState(null, "", paths[page]);
}
const titles = { login: "Sign in", register: "Create account", home: "Home" };
document.title = titles[page] + " | Webhook";

export default function App() {
  if (page === "home") return <HomePage />;
  return (
    <AppLayout>
      <AuthPage register={page === "register"} />
    </AppLayout>
  );
}
