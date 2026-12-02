import { useCallback, useState } from 'react';

const KEY = 'plimail.folders.collapsed';

function read(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/** Folders the user folded, as `accountId:path`, remembered in this browser. */
export function useCollapsedFolders() {
  const [collapsed, setCollapsed] = useState(read);
  const toggle = useCallback((key: string) => {
    setCollapsed((old) => {
      const next = new Set(old);
      if (!next.delete(key)) next.add(key);
      try {
        localStorage.setItem(KEY, JSON.stringify([...next]));
      } catch {
        // Private mode or a full quota: the fold still works for this visit.
      }
      return next;
    });
  }, []);
  return { collapsed, toggle };
}
