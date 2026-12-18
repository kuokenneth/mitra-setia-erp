import "./mitra.css";
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { LuSparkles } from "react-icons/lu";
import { FiMaximize2, FiPlus, FiX } from "react-icons/fi";
import MitraChat from "./MitraChat";
import useMitraChat from "./useMitraChat";
import { useMitra } from "./mitraContext";

function Panel({ onClose }) {
  const chat = useMitraChat();
  const navigate = useNavigate();
  useEffect(() => {
    const esc = (e) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  const header = (
    <header className="mitra-panel-head">
      <span className="mitra-avatar" aria-hidden="true"><LuSparkles /></span>
      <div><strong>Mitra AI</strong><small>{chat.title || "Asisten data perusahaan"}</small></div>
      <button type="button" className="mitra-icon" onClick={chat.reset} aria-label="Percakapan baru" title="Percakapan baru"><FiPlus /></button>
      <button type="button" className="mitra-icon" onClick={() => { onClose(); navigate("/mitra-ai"); }} aria-label="Buka layar penuh" title="Buka layar penuh"><FiMaximize2 /></button>
      <button type="button" className="mitra-icon" onClick={onClose} aria-label="Tutup Mitra AI" title="Tutup"><FiX /></button>
    </header>
  );
  return (
    <div className="mitra-panel" role="dialog" aria-label="Mitra AI">
      <MitraChat chat={chat} compact header={header} />
    </div>
  );
}

/** Floating assistant button available on every ERP page (except Mitra AI itself). */
export default function MitraFloating() {
  const { access, panelOpen, setPanelOpen, pathname } = useMitra();
  if (!access.allowed || pathname.startsWith("/mitra-ai")) return null;
  return (
    <>
      {panelOpen && <Panel onClose={() => setPanelOpen(false)} />}
      <button type="button" className={`mitra-fab${panelOpen ? " is-open" : ""}`} onClick={() => setPanelOpen(!panelOpen)} aria-expanded={panelOpen} aria-label={panelOpen ? "Tutup Mitra AI" : "Buka Mitra AI"}>
        {panelOpen ? <FiX /> : <LuSparkles />}
        {!panelOpen && <span>Mitra AI</span>}
      </button>
    </>
  );
}
