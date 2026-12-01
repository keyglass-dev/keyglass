import { useEffect, useRef, useState } from "react";
import { toDaemonError } from "../api/daemonError";
import { type InstallPreview, type SetupModuleNeed, v2Client } from "../api/v2Client";
import { ModuleDisclosureReview } from "./ModuleDisclosureReview";

interface Props {
  modules: SetupModuleNeed[];
  copying: boolean;
  onFinish: (skipped: string[]) => Promise<void>;
  onCancel: () => void;
}

/** Selection never authorizes a package: each one gets its own staged permission review. */
export function SetupModulesDialog({ modules, copying, onFinish, onCancel }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    if (el?.showModal) el.showModal();
    else el?.setAttribute("open", "");
    return () => el?.close?.();
  }, []);
  const [selected, setSelected] = useState(() => modules.filter((m) => m.source).map((m) => m.id));
  const [installed, setInstalled] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [review, setReview] = useState<{ module: SetupModuleNeed; preview: InstallPreview; token: string } | null>(
    null,
  );
  const skipped = modules.filter((m) => !selected.includes(m.id)).map((m) => m.id);
  const pending = modules.filter((m) => selected.includes(m.id) && !installed.includes(m.id));
  const advance = async (next: SetupModuleNeed | undefined) => {
    setReview(null);
    setError("");
    try {
      if (!next) {
        setBusy(copying ? "Applying keyboard settings…" : "Finishing…");
        await onFinish(skipped);
        return;
      }
      if (!next.source) throw new Error("No installation source is available.");
      setBusy(`Checking ${next.name}…`);
      const { preview, inspect_token } = await v2Client.inspectModule(next.source, {
        expected_id: next.id,
        required_version: next.required_version,
      });
      if (!inspect_token || preview.disclosure.module_id !== next.id)
        throw new Error(`The source did not provide ${next.id}.`);
      setReview({ module: next, preview, token: inspect_token });
    } catch (e) {
      setError(`${next ? `${next.name}: ` : ""}${toDaemonError(e).message}`);
    } finally {
      setBusy("");
    }
  };
  const approve = async () => {
    if (!review) return;
    const { module, token } = review;
    setBusy(`Installing ${module.name}…`);
    try {
      if (!module.source) throw new Error("No installation source is available.");
      const result = await v2Client.installModule(module.source, true, token);
      if (!result.installed) throw new Error("Installation wasn't confirmed.");
      setInstalled((ids) => [...ids, module.id]);
      await advance(pending.find((m) => m.id !== module.id));
    } catch (e) {
      setReview(null);
      setError(`${module.name}: ${toDaemonError(e).message}`);
      setBusy("");
    }
  };
  const title = copying ? "Modules for the keyboard’s setup" : "Modules missing from this computer’s setup";
  return (
    <dialog
      ref={dialog}
      className="kg-setup-modules kg-calm-card"
      aria-labelledby="kg-setup-modules-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <h2 id="kg-setup-modules-title">{title}</h2>
      <p>
        This setup uses {modules.length} {modules.length === 1 ? "module that needs" : "modules that need"} to be
        installed or replaced on this computer.
      </p>
      <ul>
        {modules.map((m) => (
          <li key={m.id}>
            <label>
              <input
                type="checkbox"
                disabled={!!busy || !!review || !m.source || installed.includes(m.id)}
                checked={selected.includes(m.id)}
                onChange={(e) =>
                  setSelected(e.target.checked ? [...selected, m.id] : selected.filter((id) => id !== m.id))
                }
              />{" "}
              <strong>{m.name}</strong>
            </label>
            <small>
              {installed.includes(m.id)
                ? "Installed"
                : `${m.installed_version ? `Installed: ${m.installed_version}` : "Not installed"}${m.required_version ? ` · Setup version: ${m.required_version}` : ""}`}
            </small>
            <small>{m.note || `Source: ${m.source}`}</small>
          </li>
        ))}
      </ul>
      {copying && (
        <p>
          Unchecked modules keep their settings but stay off. Settings are copied after review. If you cancel, packages
          you already approved remain installed. Keyglass never installs partial packages from the keyboard.
        </p>
      )}
      {review && (
        <ModuleDisclosureReview
          title="Review permissions"
          disclosure={review.preview.disclosure}
          diff={review.preview.update_diff}
          approveLabel={`Approve and install ${review.module.name}`}
          busy={!!busy}
          onApprove={() => void approve()}
          onCancel={() => setReview(null)}
        />
      )}
      {busy && <p role="status">{busy}</p>}
      {error && <p role="alert">{error} Try again, or uncheck the module to continue without it.</p>}
      {!review && (
        <footer>
          <button type="button" className="kg-btn-ghost" disabled={!!busy} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="kg-btn-primary" disabled={!!busy} onClick={() => void advance(pending[0])}>
            {pending.length === 0
              ? copying
                ? "Copy settings without these modules"
                : "Done"
              : selected.length === modules.filter((m) => m.source).length
                ? "Install all available"
                : "Install selected"}
          </button>
        </footer>
      )}
    </dialog>
  );
}
