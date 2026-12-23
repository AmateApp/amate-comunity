import type { ReactNode } from 'react';

export function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  return <section className="settings-group">
    <h2>{title}</h2>
    <div className="settings-card">{children}</div>
  </section>;
}

export function SettingsRow({ label, description, htmlFor, children }: {
  label: string; description?: string; htmlFor?: string; children?: ReactNode;
}) {
  return <div className="settings-row">
    <div className="settings-row-copy">
      {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <strong>{label}</strong>}
      {description && <p id={htmlFor ? htmlFor + '-help' : undefined}>{description}</p>}
    </div>
    {children != null && <div className="settings-control">{children}</div>}
  </div>;
}
