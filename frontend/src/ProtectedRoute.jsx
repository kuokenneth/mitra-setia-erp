import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "./AuthContext";
import { AppBootLoader } from "./components/LoadingState";

export default function ProtectedRoute({ children, reportAccess }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) return <AppBootLoader />;
  if (!user) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;

  const path = location.pathname.replace(/\/+$/, "").toLowerCase();
  const detail = path.match(/^\/(orders|trips)\/[^/]+$/);
  if (user.operationsWeightOnly && path === "/orders/new") return <Navigate to="/orders" replace />;
  const permissionPath = path === "/trips-cangkang" ? "/trips" : detail ? "/" + detail[1] : path;
  if (user.allowedPages && !user.allowedPages.includes(permissionPath)) {
    return <Navigate to="/dashboard" replace />;
  }

  if (reportAccess && user[reportAccess] === false) return <Navigate to="/dashboard" replace />;

  return children;
}
