import { useCallback, useEffect, useRef, useState } from "react";
import { mitraApi, streamChat } from "./mitraApi";
import { useMitra } from "./mitraContext";

let tempId = 0;
const temp = () => `tmp-${Date.now()}-${++tempId}`;

/**
 * Conversation state for one chat view (full page or floating panel).
 * Messages stream in token by token; the final server copy replaces the draft.
 */
export default function useMitraChat() {
  const { conversationId, setConversationId, getPageContext, refreshList } = useMitra();
  const [messages, setMessages] = useState([]);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const abortRef = useRef(null);
  const loadedRef = useRef(null);

  // Load a conversation when it changes from outside (history list, other view).
  useEffect(() => {
    if (!conversationId) { setMessages([]); setTitle(""); loadedRef.current = null; return; }
    if (loadedRef.current === conversationId) return;
    let alive = true;
    setLoading(true);
    setError("");
    mitraApi.get(conversationId)
      .then((data) => { if (!alive) return; loadedRef.current = conversationId; setMessages(data.messages); setTitle(data.conversation.title); })
      .catch((e) => { if (!alive) return; if (/tidak ditemukan|404/i.test(e.message)) setConversationId(null); else setError(e.message); })
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [conversationId, setConversationId]);

  const run = useCallback(async (body, draftUser) => {
    const assistantId = temp();
    setError("");
    setBusy(true);
    setMessages((list) => [...(draftUser ? [...list, draftUser] : list), { id: assistantId, role: "ASSISTANT", content: "", streaming: true, steps: [] }]);
    const controller = new AbortController();
    abortRef.current = controller;
    const patch = (fn) => setMessages((list) => list.map((m) => (m.id === assistantId ? fn(m) : m)));
    try {
      await streamChat({
        body, signal: controller.signal,
        onEvent: (event, data) => {
          if (event === "meta") {
            loadedRef.current = data.conversationId;
            if (!body.conversationId) setConversationId(data.conversationId);
            setTitle(data.title);
            if (draftUser) setMessages((list) => list.map((m) => (m.id === draftUser.id ? { ...m, id: data.userMessageId } : m)));
            refreshList();
          } else if (event === "delta") patch((m) => ({ ...m, content: m.content + data.text }));
          else if (event === "tool") patch((m) => ({ ...m, steps: [...m.steps, { name: data.name, label: data.label, done: false }] }));
          else if (event === "tool_done") patch((m) => ({ ...m, steps: m.steps.map((s) => (s.name === data.name && !s.done ? { ...s, done: true, ok: data.ok } : s)) }));
          else if (event === "done") patch(() => ({ ...data.message }));
          else if (event === "error") patch((m) => ({ ...m, id: data.messageId || m.id, streaming: false, status: "ERROR", content: data.message }));
        },
      });
      patch((m) => (m.streaming ? { ...m, streaming: false } : m));
    } catch (e) {
      if (controller.signal.aborted) patch((m) => ({ ...m, streaming: false, status: "STOPPED", content: m.content || "Jawaban dihentikan." }));
      else {
        patch((m) => ({ ...m, streaming: false, status: "ERROR", content: e.message || "Koneksi terputus. Coba lagi." }));
        setError(e.message);
      }
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }, [refreshList, setConversationId]);

  const send = useCallback((text) => {
    const message = String(text || "").trim();
    if (!message || busy) return;
    const draft = { id: temp(), role: "USER", content: message };
    return run({ conversationId: conversationId || undefined, message, pageContext: getPageContext() }, draft);
  }, [busy, conversationId, getPageContext, run]);

  const regenerate = useCallback(() => {
    if (busy || !conversationId) return;
    setMessages((list) => (list.at(-1)?.role === "ASSISTANT" ? list.slice(0, -1) : list));
    return run({ conversationId, regenerate: true }, null);
  }, [busy, conversationId, run]);

  const stop = useCallback(() => abortRef.current?.abort(), []);
  const reset = useCallback(() => { abortRef.current?.abort(); loadedRef.current = null; setConversationId(null); setMessages([]); setTitle(""); setError(""); }, [setConversationId]);

  useEffect(() => () => abortRef.current?.abort(), []);

  return { messages, title, busy, loading, error, send, regenerate, stop, reset, conversationId };
}
