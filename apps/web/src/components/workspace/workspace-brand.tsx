import type { WorkspaceBranding } from '@amate/db';
type BrandProps = { workspaceId: string; branding?: WorkspaceBranding | null; published?: boolean };
export function WorkspaceBrandStyle(_props: BrandProps) { return null; }
export function WorkspaceLogo({ name }: BrandProps & { name: string }) {
  return <span className="workspace-icon" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>;
}
