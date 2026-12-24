import AppLayout from "./components/layout/AppLayout";
import AuthPage from "./pages/AuthPage";
import { isRegistrationPath } from "./utils/routes";
export default function App() {
  return (
    <AppLayout>
      <AuthPage register={isRegistrationPath(location.pathname)} />
    </AppLayout>
  );
}
