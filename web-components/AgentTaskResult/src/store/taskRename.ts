import { useEffect, useRef } from 'react';

/** A task chain that was given a title the person typed, in this window or in another one. */
export interface TaskRename {
  rootTaskId: string;
  title: string;
}

const listeners = new Set<(rename: TaskRename) => void>();

/** Tells every part of this window that shows a task title, such as the sidebar lists and the open task's header, about a rename. Safe to call twice for the same rename, because the listeners only set a title. */
export function notifyTaskRenamed(rename: TaskRename): void {
  listeners.forEach(listener => listener(rename));
}

/** Calls `listener` for every rename until the returned function is called. */
export function subscribeTaskRenamed(listener: (rename: TaskRename) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Calls `onRenamed` for every rename. The newest callback is always the one called, so it may use current state. */
export function useTaskRenamed(onRenamed: (rename: TaskRename) => void): void {
  const latest = useRef(onRenamed);
  latest.current = onRenamed;
  useEffect(() => subscribeTaskRenamed(rename => latest.current(rename)), []);
}
