export const mcpResourceScopes = ['documents:read', 'documents:write', 'documents:delete'];
export const oauthScopes = ['openid', 'profile', 'email', 'offline_access', ...mcpResourceScopes];

export const toolScope: Record<string,string> = {
  query_temporal_memory: 'documents:read',
  list_document_highlights: 'documents:read', create_highlight: 'documents:write', update_highlight: 'documents:write', delete_highlight: 'documents:write',
  list_my_tasks: 'documents:read', list_document_tasks: 'documents:read', read_task: 'documents:read',
  create_task: 'documents:write', update_task: 'documents:write', delete_task: 'documents:write',
  list_notifications:'documents:read',mark_notification_read:'documents:write',
  list_workspaces:'documents:read',list_documents:'documents:read',search_documents:'documents:read',read_document:'documents:read',
  whoami:'documents:read',update_my_profile:'documents:read',get_workspace_guide:'documents:read',search_knowledge:'documents:read',get_document_context:'documents:read',read_sections:'documents:read',lookup_entity:'documents:read',recent_changes:'documents:read',
  upload_voice_note:'documents:write',transcribe_voice_note:'documents:write',
  read_database:'documents:read',create_database:'documents:write',update_database:'documents:write',
  read_application_pattern:'documents:read',create_application_draft:'documents:write',
  read_application_draft:'documents:write',update_application_draft:'documents:write',application_diagnostics:'documents:write',
  create_document:'documents:write',edit_document:'documents:write',edit_section:'documents:write',set_navigation_label:'documents:write',move_document:'documents:write',delete_document:'documents:delete',
  check_project_links:'documents:read',list_skills:'documents:read',read_skill:'documents:read',read_skill_resource:'documents:read',validate_skill:'documents:read',export_skill:'documents:read',
  import_skill:'documents:write',register_skill:'documents:write',update_skill_file:'documents:write',set_skill_enabled:'documents:write',
  list_comments:'documents:read',read_comment:'documents:read',list_comment_mention_targets:'documents:read',
  create_comment:'documents:write',edit_comment:'documents:write',delete_comment:'documents:write',set_comment_reaction:'documents:write',
};
export function requestedToolName(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
  const message = payload as {method?:unknown;params?:{name?:unknown}};
  if (message.method !== 'tools/call' || typeof message.params?.name !== 'string') return;
  return message.params.name;
}
export function requestedToolScope(payload: unknown): string | undefined {
  const name = requestedToolName(payload);
  return name && Object.hasOwn(toolScope, name) ? toolScope[name] : undefined;
}

export function missingMcpScopes(name: string | undefined, scopes: readonly string[], registeredScope?: string): string[] {
  const permission = registeredScope ?? (name && Object.hasOwn(toolScope, name) ? toolScope[name] : undefined);
  const required = permission && permission !== 'documents:read' ? ['documents:read', permission] : ['documents:read'];
  return required.filter(scope => !scopes.includes(scope));
}
export function tokenScopes(claim:unknown):string[] { return typeof claim === 'string'?claim.split(/\s+/).filter(Boolean):[]; }
/** A JWT can outlive a consent change; current consent is the upper bound. */
export function effectiveScopes(tokenClaim: unknown, consentScopes: readonly string[] | null | undefined): string[] {
  const currentlyAllowed = new Set(consentScopes ?? []);
  return tokenScopes(tokenClaim).filter(scope => oauthScopes.includes(scope) && currentlyAllowed.has(scope));
}
