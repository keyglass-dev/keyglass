import { createContext, type PropsWithChildren, useCallback, useContext, useEffect, useRef, useState } from "react";

export interface Notice {
  kind: "success" | "info" | "warning" | "error";
  title: string;
  detail?: string;
  label?: string;
  /** `keepOpen`: the notice stays up after its action (it describes something still true). */
  action?: { label: string; run: () => void; keepOpen?: boolean };
  onDismiss?: () => void;
}

type Notify = (notice: Notice) => () => void;
const Context = createContext<Notify | null>(null);

export function useNotify(): Notify {
  const notify = useContext(Context);
  if (!notify) throw new Error("useNotify needs a NotificationProvider");
  return notify;
}

function noticeKey(n: Notice) {
  return JSON.stringify([n.kind, n.title, n.detail, n.action?.label]);
}

function Toast({ notice, remove }: { notice: Notice; remove: (n: Notice) => void }) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const persistent = notice.kind === "warning" || notice.kind === "error";
  const dismiss = useCallback(() => {
    remove(notice);
    notice.onDismiss?.();
  }, [notice, remove]);
  useEffect(() => {
    if (persistent || hover || focus) return;
    const id = window.setTimeout(dismiss, 5000);
    return () => window.clearTimeout(id);
  }, [dismiss, persistent, hover, focus]);

  return (
    <section
      className={`kg-toast is-${notice.kind}`}
      aria-label={notice.label ?? notice.title}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocus(false);
      }}
    >
      <div className="kg-toast-text" role={persistent ? "alert" : "status"}>
        <strong>{notice.title}</strong>
        {notice.detail && <div>{notice.detail}</div>}
      </div>
      {notice.action && (
        <button
          type="button"
          className="kg-btn-primary"
          onClick={() => {
            if (!notice.action?.keepOpen) dismiss();
            notice.action?.run();
          }}
        >
          {notice.action.label}
        </button>
      )}
      <button type="button" className="kg-btn-ghost" aria-label={`Dismiss: ${notice.title}`} onClick={dismiss}>
        ×
      </button>
    </section>
  );
}

/** Mount once in the shell, outside the scrolling page. Repeating a notice refreshes its timer and action. */
export function NotificationProvider({ children }: PropsWithChildren) {
  const [items, setItems] = useState<Notice[]>([]);
  const remove = useCallback((n: Notice) => setItems((items) => items.filter((item) => item !== n)), []);
  const notify = useCallback<Notify>(
    (n) => {
      const key = noticeKey(n);
      setItems((items) => [n, ...items.filter((item) => noticeKey(item) !== key)]);
      return () => remove(n);
    },
    [remove],
  );
  return (
    <Context.Provider value={notify}>
      {children}
      <section className="kg-notifications" aria-label="Notifications">
        {items.map((n) => (
          <Toast key={noticeKey(n)} notice={n} remove={remove} />
        ))}
      </section>
    </Context.Provider>
  );
}

/**
 * Keeps a notice up for as long as the condition it describes holds: shown while `notice` is set,
 * replaced when its `id` changes, and taken down once it is `null`. If the person dismisses it, it
 * stays down until the condition changes (a different `id`) or clears and comes back.
 */
export function useStandingNotice(notice: (Notice & { id: string }) | null) {
  const notify = useNotify();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const latest = useRef(notice);
  latest.current = notice;
  const id = notice?.id ?? null;
  useEffect(() => {
    if (id === null) setDismissed(null);
  }, [id]);
  // The notice's text is part of its `id`; reading the latest copy keeps its action current.
  const shown = id !== null && id !== dismissed;
  useEffect(() => {
    const current = latest.current;
    if (!shown || !current || current.id !== id) return;
    const { id: shownId, ...rest } = current;
    return notify({
      ...rest,
      action: rest.action && { ...rest.action, run: () => latest.current?.action?.run() },
      onDismiss: () => setDismissed(shownId),
    });
  }, [shown, id, notify]);
}

/** `useStandingNotice` as an element, for a list of conditions. */
export function StandingNoticeView({ notice }: { notice: (Notice & { id: string }) | null }) {
  useStandingNotice(notice);
  return null;
}
