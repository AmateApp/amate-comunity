import type { NavigationLabel } from '@amate/db';
import type { MouseEventHandler } from 'react';
import { readableText } from '@/lib/workspace-branding';

export function NavigationBadge({ label, edit }: {
  label?: NavigationLabel | null;
  edit?: { name: string; onClick: MouseEventHandler<HTMLButtonElement> };
}) {
  if (!label) return null;
  const style = { backgroundColor: label.color, color: readableText(label.color) };
  return edit
    ? <button type="button" className="navigation-badge" style={style} aria-label={edit.name} title={edit.name} onClick={edit.onClick}>{label.text}</button>
    : <span className="navigation-badge" style={style} title={label.text}>{label.text}</span>;
}
