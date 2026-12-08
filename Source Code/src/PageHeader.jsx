import { useEffect } from 'react';
import { ArrowLeft } from './icons.jsx';

// Top bar of the Models and Settings pages. "Back to chat" is the main action here, and Esc does the same.
export default function PageHeader({ title, onBack }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName)) return;
      onBack();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onBack]);

  return (
    <header className="page-head">
      <button className="back" onClick={onBack} title="Back to chat (Esc)">
        <ArrowLeft /> Back to chat
      </button>
      <h1>{title}</h1>
    </header>
  );
}
