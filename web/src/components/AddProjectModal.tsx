import { useState, type FormEvent } from "react";
import { FolderOpen } from "lucide-react";
import { actionError, errorClass, inputClass, ModalFrame, outlineButtonClass, primaryButtonClass } from "./SettingsModal.tsx";

interface AddProjectProps {
  onClose: () => void;
  onCreate: (path: string) => Promise<unknown>;
}

export function AddProjectModal({ onClose, onCreate }: AddProjectProps) {
  const [path, setPath] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const bridge = window.agenticDesktopBridge;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || !path.trim()) return;
    setError("");
    setPending(true);
    try {
      await onCreate(path.trim());
      onClose();
    } catch (cause) { setError(actionError(cause)); }
    finally { setPending(false); }
  }

  return <ModalFrame title="Legg til prosjekt" onClose={onClose} widthClass="max-w-md">
    <form onSubmit={submit} className="grid gap-4 p-5">
      <label className="grid gap-2 text-sm font-medium">Lokal prosjektmappe
        <input data-modal-initial required className={inputClass} value={path} onChange={e => setPath(e.target.value)}
          autoComplete="off" spellCheck={false} placeholder="Sti til mappen" />
      </label>
      {bridge && <button type="button" className={outlineButtonClass} onClick={async () => {
        try { const selected = await bridge.pickFolder(); if (selected) setPath(selected); }
        catch (cause) { setError(actionError(cause)); }
      }}><FolderOpen size={15} /> Velg mappe…</button>}
      {error && <p role="alert" className={errorClass}>{error}</p>}
      <button type="submit" disabled={!path.trim() || pending} className={`${primaryButtonClass} justify-self-end`}>
        {pending ? "Legger til…" : "Legg til prosjekt"}
      </button>
    </form>
  </ModalFrame>;
}
