import { createContext, useContext } from "react";

export const NoticeContext = createContext({ message: "", dismiss: () => {} });

/** The latest problem. Dialogs show it too, because an open dialog covers the rest of the page. */
export function Notice() {
  const { message, dismiss } = useContext(NoticeContext);
  if (!message) return null;
  return (
    <div className="notice" role="alert">
      <p>{message}</p>
      <button type="button" onClick={dismiss}>
        Dismiss
      </button>
    </div>
  );
}
