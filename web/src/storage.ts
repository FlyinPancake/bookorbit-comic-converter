import { useEffect, useState } from "react";

/** State kept in this browser. The caller remounts (with a `key`) to switch to another `name`. */
export function useStored<T>(name: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(name) ?? "null");
      if (saved === null) return initial;
      // Fill in settings added since this was saved.
      return Array.isArray(initial) ? saved : { ...initial, ...saved };
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(name, JSON.stringify(value));
    } catch {
      // Private windows can refuse storage. The page works without it.
    }
  }, [name, value]);
  return [value, setValue] as const;
}
