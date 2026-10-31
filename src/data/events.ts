// Every write in src/data/ calls notifyChange(), so open screens refresh (e.g. after Undo).
// 'sync' marks rows written by cloud sync: screens refresh, but it must not trigger another sync.
export type ChangeSource = 'local' | 'sync';

const listeners = new Set<(source: ChangeSource) => void>();

export function notifyChange(source: ChangeSource = 'local') {
  listeners.forEach((listener) => listener(source));
}

export function onChange(listener: (source: ChangeSource) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
