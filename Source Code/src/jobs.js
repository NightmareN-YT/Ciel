// Download/install queue that lives above any page, so work keeps running and stays visible when you
// leave the Models page. Pure JS (no React) so it can be tested on its own.
//
// A job: { key?, title, run(emit) -> { done: Promise<string|null>, abort() }, doneMessage? }
// Status: queued -> running -> done | error | cancelled. Jobs run one at a time, in order.
export function createJobs({ onChange, onFinished }) {
  let list = [];
  let nextId = 1;
  const aborts = new Map();

  const emit = () => onChange(list);
  const patch = (id, p) => {
    list = list.map((j) => (j.id === id ? { ...j, ...p } : j));
    emit();
  };

  function finish(job, err) {
    aborts.delete(job.id);
    const cancelled = list.find((j) => j.id === job.id)?.cancelled;
    patch(
      job.id,
      cancelled
        ? { status: 'cancelled', progress: null }
        : err
        ? { status: 'error', message: err, progress: null }
        : { status: 'done', message: job.doneMessage || 'Done', progress: null }
    );
    onFinished?.(job, err);
    pump();
  }

  function pump() {
    if (list.some((j) => j.status === 'running')) return;
    const job = list.find((j) => j.status === 'queued');
    if (!job) return;
    patch(job.id, { status: 'running', progress: { status: 'Starting…' } });
    let handle;
    try {
      handle = job.run((p) => patch(job.id, { progress: p }));
    } catch (e) {
      finish(job, String(e?.message || e));
      return;
    }
    aborts.set(job.id, handle.abort);
    handle.done.then((err) => finish(job, err), (e) => finish(job, String(e?.message || e)));
  }

  return {
    enqueue(job) {
      // the same download can't be queued twice
      if (job.key && list.some((j) => j.key === job.key && (j.status === 'queued' || j.status === 'running'))) return null;
      const id = nextId++;
      list = [...list, { ...job, id, status: 'queued' }];
      emit();
      pump();
      return id;
    },
    cancel(id) {
      const j = list.find((x) => x.id === id);
      if (!j) return;
      if (j.status === 'queued') patch(id, { status: 'cancelled' });
      else if (j.status === 'running') {
        patch(id, { cancelled: true });
        aborts.get(id)?.();
      }
    },
    clearFinished() {
      list = list.filter((j) => j.status === 'queued' || j.status === 'running');
      emit();
    },
  };
}
