import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import legacyMarkup from './legacy-ui.html?raw';
import '@fontsource-variable/atkinson-hyperlegible-next/index.css';
import '@fontsource-variable/atkinson-hyperlegible-mono/index.css';
import '../style.css';
import './app.css';

function ThemeToggle() {
  const [theme, setTheme] = useState(() => { try { return localStorage.getItem('ghpm-theme') || 'system'; } catch { return 'system'; } });
  const [actual, setActual] = useState('light');
  useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => { const mode = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme; root.dataset.theme = mode; setActual(mode); };
    apply();
    media.addEventListener?.('change', apply);
    return () => media.removeEventListener?.('change', apply);
  }, [theme]);
  const toggle = () => { const next = actual === 'dark' ? 'light' : 'dark'; setTheme(next); setActual(next); try { localStorage.setItem('ghpm-theme', next); } catch {} };
  return <button className="theme-toggle" type="button" onClick={toggle} aria-label={`Switch to ${actual === 'dark' ? 'light' : 'dark'} mode`} title={`${actual === 'dark' ? 'Light' : 'Dark'} appearance`}><span aria-hidden="true">{actual === 'dark' ? '☼' : '☾'}</span></button>;
}

function UploadQueue() {
  const [jobs, setJobs] = useState([]);
  const [open, setOpen] = useState(false);
  const hadActive = useRef(false);
  useEffect(() => {
    const update = (event) => {
      const next = event.detail || [];
      const active = next.some(job => job.status === 'queued' || job.status === 'running');
      if (active && !hadActive.current) setOpen(true);
      hadActive.current = active;
      setJobs(next);
    };
    window.addEventListener('ghpm:upload-jobs', update);
    return () => window.removeEventListener('ghpm:upload-jobs', update);
  }, []);
  if (!jobs.length) return null;
  const activeCount = jobs.filter(job => job.status === 'queued' || job.status === 'running').length;
  const hasFinished = jobs.some(job => job.status === 'complete' || job.status === 'failed');
  return (
    <section className={`upload-queue ${open ? 'is-open' : ''}`} aria-label="Background upload queue">
      {!open ? <button className="queue-launcher" type="button" onClick={() => setOpen(true)}><span className="queue-launcher-icon" aria-hidden="true">↑</span><span>Uploads</span><b>{activeCount || jobs.length}</b>{activeCount > 0 && <i className="queue-pulse" aria-hidden="true" />}</button> : <>
        <header className="queue-header"><div><span className="queue-kicker">BACKGROUND TASKS</span><h2>Upload queue <small>{activeCount ? `${activeCount} active` : 'All done'}</small></h2></div><div className="queue-header-actions">{hasFinished && <button type="button" className="queue-text-button" onClick={() => window.GHPMUploads?.clearCompleted()}>Clear finished</button>}<button type="button" className="queue-close" aria-label="Minimize upload queue" onClick={() => setOpen(false)}>−</button></div></header>
        <div className="queue-list">{jobs.map(job => <article className={`queue-job status-${job.status}`} key={job.id}><div className="queue-job-top"><span className="queue-job-name" title={job.projectName}>{job.projectName}</span><span className="queue-job-state">{job.status === 'queued' ? 'Waiting' : job.status === 'running' ? `${job.progress}%` : job.status === 'complete' ? 'Done' : 'Failed'}</span></div><div className="queue-job-repo">{job.mode} · {job.repo} · {job.account}</div><div className="queue-track"><span style={{ width: `${job.progress}%` }} /></div><div className="queue-job-bottom"><span>{job.status === 'failed' ? (job.error || 'Upload failed') : job.message}</span>{job.status === 'failed' && <button type="button" className="queue-retry" onClick={() => window.GHPMUploads?.retry(job.id)}>Retry</button>}</div></article>)}</div>
        {activeCount > 0 && <p className="queue-footnote">Uploads run one at a time to avoid commit conflicts. Keep this browser tab open.</p>}
      </>}
    </section>
  );
}

function App() {
  const [themeTarget, setThemeTarget] = useState(null);
  useEffect(() => {
    setThemeTarget(document.getElementById('themeToggleMount'));
    import('../script.js').catch(error => console.error('App initialization failed:', error));
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('/service-worker.js').catch(() => {});
  }, []);
  return <>
    <div id="legacyAppRoot" dangerouslySetInnerHTML={{ __html: legacyMarkup }} />
    {themeTarget && createPortal(<ThemeToggle />, themeTarget)}
    {createPortal(<UploadQueue />, document.body)}
  </>;
}

createRoot(document.getElementById('root')).render(<App />);
