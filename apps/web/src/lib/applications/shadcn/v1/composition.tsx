import { useSyncExternalStore, type ReactNode } from 'react';

function subscribeLanguage(notify: () => void) {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  return () => observer.disconnect();
}
export function useAppLanguage() {
  return useSyncExternalStore(subscribeLanguage, () => document.documentElement.lang === 'en' ? 'en' : 'es');
}

export function AppLayout({ title, description, children, footer }: {
  title: string; description?: string; children: ReactNode; footer?: ReactNode;
}) {
  return <section className="app-layout">
    <header><h1>{title}</h1>{description && <p>{description}</p>}</header>
    <div className="app-columns">{children}</div>
    {footer && <footer>{footer}</footer>}
  </section>;
}

export function FieldGroup({ title, children }: { title: string; children: ReactNode }) {
  return <fieldset className="app-fields"><legend>{title}</legend>{children}</fieldset>;
}

export function ResultPanel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="app-results" aria-label={title}>{children}</section>;
}

export function Metric({ label, value, primary = false }: { label: string; value: ReactNode; primary?: boolean }) {
  return <div className="app-metric" data-primary={primary || undefined}><span>{label}</span><strong>{value}</strong></div>;
}

export function AppMessage({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return <p className="app-message" role={error ? 'alert' : 'status'}>{children}</p>;
}
