import { useMemo, useRef, useState } from 'react';
import { createJobs } from './jobs.js';

export function useJobs({ onFinished } = {}) {
  const [list, setList] = useState([]);
  const cb = useRef(onFinished);
  cb.current = onFinished;
  const mgr = useRef(null);
  if (!mgr.current) mgr.current = createJobs({ onChange: setList, onFinished: (j, e) => cb.current?.(j, e) });
  const m = mgr.current;

  return useMemo(() => {
    const open = list.filter((j) => j.status === 'queued' || j.status === 'running');
    return {
      list,
      enqueue: m.enqueue,
      cancel: m.cancel,
      clearFinished: m.clearFinished,
      active: list.find((j) => j.status === 'running'),
      busy: open.length > 0,
      keys: new Set(open.map((j) => j.key)), // keys of jobs still queued or running
    };
  }, [list, m]);
}
