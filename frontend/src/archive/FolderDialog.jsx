import { useEffect, useId, useRef, useState } from "react";
import { FiFolder, FiFolderPlus } from "react-icons/fi";
import { Button, FormField, Input, Modal, PrimaryButton } from "../ui";

export default function FolderDialog({ folder, onSave, onClose }) {
  const formId = useId();
  const input = useRef(null);
  const [name, setName] = useState(folder?.name || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const valid = name.trim() && name.trim() !== folder?.name;
  const Icon = folder ? FiFolder : FiFolderPlus;

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    try {
      await onSave(name.trim());
      onClose();
    } catch (err) {
      setError(err.message || "Folder gagal disimpan. Coba lagi.");
      setBusy(false);
    }
  }

  return (
    <Modal open size="sm" dismissible={!busy} onClose={onClose}
      title={<span className="arc-folder-title"><Icon aria-hidden="true" />{folder ? "Ganti nama folder" : "Folder baru"}</span>}
      footer={<>
        <Button disabled={busy} onClick={onClose}>Batal</Button>
        <PrimaryButton form={formId} type="submit" loading={busy} disabled={!valid || busy}>
          {folder ? "Simpan perubahan" : "Buat folder"}
        </PrimaryButton>
      </>}>
      <form id={formId} onSubmit={submit}>
        <FormField label="Nama folder" required hint="Maksimal 60 karakter" error={error}>
          {id => <Input id={id} ref={input} value={name} required maxLength={60} readOnly={busy}
            placeholder="Contoh: Berita Acara 2026" autoComplete="off"
            onChange={e => { setName(e.target.value); setError(""); }} />}
        </FormField>
      </form>
    </Modal>
  );
}
