const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const publicCommentPath = new RegExp(`^/help/${uuid}/docs/${uuid}#comentarios$`, 'i');
const workspaceId = new RegExp(`^${uuid}$`, 'i');

export function validJoinCode(code: string) { return /^[A-Za-z0-9_-]{22}$/.test(code); }
export function invitedWorkspacePath(id: string, tour: boolean) {
  return `/app?workspace=${encodeURIComponent(id)}&view=all${tour ? '&tour=invitation' : ''}`;
}

export function commentAuthPath(mode: 'sign-in' | 'sign-up', workspace: string, document: string) {
  return `/${mode}?${new URLSearchParams({ returnTo: `/help/${workspace}/docs/${document}#comentarios` })}`;
}

export function loginDestination(params: URLSearchParams) {
  const returnTo = params.get('returnTo');
  if (returnTo && publicCommentPath.test(returnTo)) return returnTo;
  const join = params.get('join');
  if (join && validJoinCode(join)) return '/i/' + join;
  const invitation = params.get('invitation');
  if (invitation && /^[A-Za-z0-9_-]{43}$/.test(invitation)) return `/invitation?token=${invitation}`;
  const workspace = params.get('workspace');
  if (workspace && workspaceId.test(workspace) && params.get('tour') === 'invitation') return invitedWorkspacePath(workspace, true);
  return workspace && workspaceId.test(workspace) ? `/app?workspace=${workspace}` : '/';
}

export function oauthLoginPending(params: URLSearchParams) {
  return params.has('client_id') && params.has('sig');
}

/** Carry the already-validated, same-origin social callback into the MFA screen. */
export function socialChallengePath(location: string | null, origin: string) {
  if (!location) return '/two-factor';
  const target = new URL(location, origin);
  if (target.origin !== origin) return '/two-factor';
  const params = target.searchParams;
  const join = target.pathname.match(/^\/i\/([A-Za-z0-9_-]{22})$/);
  if (join) return '/two-factor?join=' + join[1];
  if (target.pathname === '/sign-in' && oauthLoginPending(params)) return `/two-factor?${params}`;
  if (target.pathname === '/app' && params.has('workspace')) return `/two-factor?${new URLSearchParams({ workspace: params.get('workspace')!, ...(params.get('tour') === 'invitation' && { tour: 'invitation' }) })}`;
  if (target.pathname === '/invitation' && params.has('token')) return `/two-factor?${new URLSearchParams({ invitation: params.get('token')! })}`;
  const guide = target.pathname + target.hash;
  return publicCommentPath.test(guide) ? `/two-factor?${new URLSearchParams({ returnTo: guide })}` : '/two-factor';
}
