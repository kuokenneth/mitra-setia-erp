import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "./AuthContext";
import { AppBootLoader } from "./components/LoadingState";

export default function ProtectedRoute({ children, reportAccess }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) return <AppBootLoader />;
  if (!user) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;

  if (user.allowedPages && !user.allowedPages.includes(location.pathname.replace(/\/+$/, "").toLowerCase())) {
    return <Navigate to="/dashboard" replace />;
  }

  if (reportAccess && user[reportAccess] === false) return <Navigate to="/dashboard" replace />;

  return children;
}
