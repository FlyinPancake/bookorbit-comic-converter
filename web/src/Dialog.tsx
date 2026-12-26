import { type ReactNode, useId, useLayoutEffect, useRef } from "react";
import { Notice } from "./Notice";

/** Opens when it is mounted. Escape and a click outside close it too. */
export function Dialog({
  title,
  detail,
  className,
  onClose,
  children,
}: {
  title: string;
  detail?: string;
  className: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    dialog.current!.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className={className}
      closedby="any"
      // React also reports the closing of a dialog that was opened from this one.
      onClose={(event) => event.target === event.currentTarget && onClose()}
      aria-labelledby={id}
    >
      <header>
        <h2 id={id}>{title}</h2>
        {detail && <span>{detail}</span>}
        <button type="button" onClick={() => dialog.current!.close()}>
          Close
        </button>
      </header>
      {children}
      <Notice />
    </dialog>
  );
}
