import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "../AuthContext";
import { mitraApi } from "./mitraApi";
import { MitraCtx } from "./mitraContext";

const CONV_KEY = "mitra.activeConversation";

export default function MitraProvider({ children }) {
  const { user } = useAuth();
  const location = useLocation();
  const [fetched, setFetched] = useState(null);
  const [pageExtra, setPageExtra] = useState(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [conversationId, setConversationIdState] = useState(() => sessionStorage.getItem(CONV_KEY) || null);
  const [listVersion, setListVersion] = useState(0);

  const eligible = Boolean(user && user.role !== "DRIVER");
  const userKey = user ? `${user.id || user.name}:${user.role}` : "";
  useEffect(() => {
    if (!eligible) return undefined;
    let alive = true;
    mitraApi.access()
      .then((a) => alive && setFetched({ userKey, value: { loading: false, ...a } }))
      .catch(() => alive && setFetched({ userKey, value: { loading: false, allowed: false } }));
    return () => { alive = false; };
  }, [eligible, userKey]);
  const access = useMemo(() => {
    if (!eligible) return { loading: false, allowed: false };
    return fetched?.userKey === userKey ? fetched.value : { loading: true, allowed: false };
  }, [eligible, fetched, userKey]);

  const setConversationId = useCallback((id) => {
    setConversationIdState(id);
    if (id) sessionStorage.setItem(CONV_KEY, id); else sessionStorage.removeItem(CONV_KEY);
  }, []);

  const getPageContext = useCallback(() => ({
    route: `${location.pathname}${location.search}`,
    filters: pageExtra?.filters || {},
    dateRange: pageExtra?.dateRange || {},
  }), [location.pathname, location.search, pageExtra]);

  const value = useMemo(() => ({
    access, panelOpen, setPanelOpen, conversationId, setConversationId, getPageContext, setPageExtra,
    listVersion, refreshList: () => setListVersion((v) => v + 1), pathname: location.pathname,
  }), [access, panelOpen, conversationId, setConversationId, getPageContext, listVersion, location.pathname]);

  return <MitraCtx.Provider value={value}>{children}</MitraCtx.Provider>;
}
