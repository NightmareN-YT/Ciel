import { gb } from './api.js';

const pct = (p) => (p?.total ? Math.round((p.completed / p.total) * 100) : null);

function JobRow({ job, onCancel }) {
  const p = job.progress;
  const n = pct(p);
  return (
    <li className={'job ' + job.status}>
      <div className="row-main">
        <strong>{job.title}</strong>
        {(job.status === 'running' || job.status === 'queued') && <button onClick={() => onCancel(job.id)}>Cancel</button>}
      </div>
      {job.status === 'running' && (
        <>
          <div className="bar"><div style={{ width: (n ?? 0) + '%' }} /></div>
          <span className="muted">
            {p?.step ? `Step ${p.step} of ${p.steps} · ` : ''}
            {p?.status}
            {n != null ? ` · ${n}% (${gb(p.completed)} of ${gb(p.total)} GB)` : ''}
          </span>
        </>
      )}
      {job.status === 'queued' && <span className="muted">Waiting for the current download</span>}
      {job.status === 'done' && <span className="ok">{job.message}</span>}
      {job.status === 'error' && <span className="bad">{job.message}</span>}
      {job.status === 'cancelled' && <span className="muted">Cancelled. Start it again to resume where it stopped.</span>}
    </li>
  );
}

// Full list, shown on the Models page.
export default function Downloads({ jobs }) {
  if (!jobs.list.length) return null;
  const finished = jobs.list.some((j) => !['queued', 'running'].includes(j.status));
  return (
    <div className="card downloads">
      <div className="row-main">
        <strong>Downloads and tasks</strong>
        {finished && <button className="link" onClick={jobs.clearFinished}>Clear finished</button>}
      </div>
      <ul className="jobs">
        {jobs.list.map((j) => <JobRow key={j.id} job={j} onCancel={jobs.cancel} />)}
      </ul>
    </div>
  );
}

// Small status in the sidebar so a running download is visible from any page.
export function JobsChip({ jobs, onOpen }) {
  const active = jobs.active;
  const waiting = jobs.list.filter((j) => j.status === 'queued').length;
  const failed = jobs.list.some((j) => j.status === 'error');
  if (!active && !failed) return null;
  const n = pct(active?.progress);
  return (
    <button className={'jobs-chip' + (active ? '' : ' err')} onClick={onOpen} title="Open Models">
      {active ? (
        <>
          <span className="jc-title">{active.title}{waiting ? ` (+${waiting} waiting)` : ''}</span>
          <span className="jc-bar"><span style={{ width: (n ?? 0) + '%' }} /></span>
          <span className="muted">{n != null ? `${n}%` : active.progress?.status}</span>
        </>
      ) : (
        <span>A download failed. Click to see why.</span>
      )}
    </button>
  );
}
