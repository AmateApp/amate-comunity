import { describe, expect, it } from "vitest";
import { startPage } from "../../apps/web/src/components/workspace/start-page";
import type { DocumentSummary } from "../../apps/web/src/components/workspace/types";
const page = (id: string, title: string, parentId: string | null = null, kind: "page" | "folder" = "page"): DocumentSummary => ({ id, title, parentId, kind, workspaceId: "space", revision: 1, updatedAt: "2026-11-08" });
const folder = (id: string, parentId: string | null = null) => page(id, id, parentId, "folder");
describe("workspace start page", () => {
  it("opens the first document directly in the first project, before standalone pages and subfolder guides", () => {
    expect(startPage([page("casa", "Casa"), folder("Amate"), folder("Guía", "Amate"), page("guide", "Primeros pasos", "Guía"), page("welcome", "Bienvenida a Amate", "Amate"), page("permissions", "Espacios y permisos", "Amate")])?.id).toBe("welcome");
  });
  it("uses file order without choosing a title or a specific user's project", () => {
    expect(startPage([folder("Zeta"), folder("Alfa"), page("first", "Zoología", "Zeta"), page("second", "Inicio", "Zeta"), page("other", "Bienvenida", "Alfa")])?.id).toBe("first");
  });
  it("descends into subfolders when a project has no direct document", () => {
    expect(startPage([folder("project"), folder("nested", "project"), folder("deep", "nested"), page("doc", "Documento", "deep")])?.id).toBe("doc");
  });
  it("skips empty projects before falling back to standalone pages", () => {
    expect(startPage([folder("empty"), folder("project"), page("root", "Root"), page("doc", "Doc", "project")])?.id).toBe("doc");
  });
  it("opens the first standalone document if no project contains a page", () => {
    expect(startPage([folder("empty"), page("first", "Zeta"), page("other", "Inicio")])?.id).toBe("first");
  });
  it("handles a missing parent like the sidebar does", () => { expect(startPage([page("orphan", "Doc", "deleted")])?.id).toBe("orphan"); });
  it("keeps empty and folder-only spaces in onboarding", () => { expect(startPage([])).toBeUndefined(); expect(startPage([folder("empty")])).toBeUndefined(); });
  it("does not hang on malformed folder cycles", () => { expect(startPage([folder("a", "b"), folder("b", "a")])).toBeUndefined(); });
});
