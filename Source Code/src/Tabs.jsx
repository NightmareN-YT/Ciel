// Pill-style tabs with clear spacing. tabs: [{ id, label, badge? }]
export default function Tabs({ tabs, value, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          className={'tab' + (value === t.id ? ' on' : '')}
          onClick={() => onChange(t.id)}
        >
          {t.label}
          {t.badge != null && <span className="badge">{t.badge}</span>}
        </button>
      ))}
    </div>
  );
}
