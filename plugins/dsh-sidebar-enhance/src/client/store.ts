/** Minimal zero-dependency observable snapshot store compatible with DSH slot hooks. */

export interface ObservableSnapshot<T> {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
}

export interface SnapshotStore<T> extends ObservableSnapshot<T> {
  set(next: T): void;
  update(updater: (current: T) => T): void;
}

export function createObservableStore<T>(initial: T): SnapshotStore<T> {
  let value = initial;
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  return {
    getSnapshot: () => value,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set: (next) => {
      if (Object.is(value, next)) return;
      value = next;
      notify();
    },
    update: (updater) => {
      const next = updater(value);
      if (Object.is(value, next)) return;
      value = next;
      notify();
    },
  };
}
