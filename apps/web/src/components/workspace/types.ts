import { clientLocale, clientT } from "@/i18n/client";
import type { NavigationLabel, WorkspaceBranding } from '@amate/db';
import type { Role } from "@amate/db/roles";
import type { DocumentVisibility, SidebarItem } from "@/lib/sidebar-options";
import type { ScribaMemoryEntry } from "@/lib/workspace-links";
export type { Role, ShareRole } from "@amate/db/roles";
export type DocumentKind = "page" | "folder";

/** `shared`: not a member; only the pages and folders shared with the person are visible. */
export type Workspace = { homeDocumentId?: string | null; id: string; name: string; role: Role; access?: "member" | "shared"; branding?: WorkspaceBranding | null; brandingRevision?: number; brandingAvailable?: boolean };
export type DocumentSummary = {
  id: string;
  workspaceId: string;
  parentId: string | null;
  kind: DocumentKind;
  skillEnabled?: boolean | null;
  skillFormat?: 'markdown' | 'code' | 'binary' | null;
  title: string;
  navigationLabel?: NavigationLabel | null;
  visibility?: DocumentVisibility;
  scribaMemoryEntry?: ScribaMemoryEntry | null;
  revision: number;
  updatedAt: string;
  /** The person's role on this node: their membership, raised by anything shared with them. */
  role?: Role;
};
export type SidebarDocument = DocumentSummary & { favorite: boolean; visibility: DocumentVisibility; accessBoundary: boolean; starterFolder?: boolean };
export type WorkspaceSidebarData = { documents: SidebarDocument[]; shortcuts: SidebarItem[] };
export type DocumentDetail = Omit<DocumentSummary, "revision"> & {
  revision: string;
  metadataRevision: number;
  operationId?: string;
  createdAt: string;
  creatorName?: string | null;
  markdown: string;
  role: Role;
  sections: { id: string; title: string; hash: string }[];
};
export type Member = { userId: string; id?: string; name: string; email: string; role: Role };
export type Version = { id: string; createdAt: string; revision: string; markdown?: string; authorName?: string; label?: string; reason?: string };
export const roleLabel: Record<Role, string> = { admin: "Administrador", editor: "Editor", reader: "Lector avanzado", viewer: "Lector" };

export async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...options,
    headers: { ...(options?.body ? { "Content-Type": "application/json" } : {}), ...options?.headers },
  });
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(clientT(data?.error?.message || (typeof data?.error === "string" ? data.error : "No se pudo completar la operación. Vuelve a intentarlo."))), { status: response.status });
  return data as T;
}

export function operationId() { return crypto.randomUUID(); }
export function relativeTime(updatedAt: string, now: number) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(updatedAt)) / 60_000));
  if (!Number.isFinite(minutes) || minutes < 1) return null;
  const units = [[525600, 'year'], [43200, 'month'], [1440, 'day'], [60, 'hour'], [1, 'minute']] as const;
  const [length, unit] = units.find(([length]) => minutes >= length)!;
  return new Intl.RelativeTimeFormat(clientLocale(), { style: 'short' }).format(-Math.floor(minutes / length), unit);
}

export function dateLabel(value: string) {
  return new Intl.DateTimeFormat(clientLocale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}
