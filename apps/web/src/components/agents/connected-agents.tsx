'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Bot, Check, Copy, Send, Trash2, Webhook } from 'lucide-react';
import { useT } from '@/i18n/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { request } from '../workspace/types';

type Notify = (message: string, error?: boolean) => void;
const EVENTS = ['mention', 'comment_reply', 'task_assigned', 'task_reminder', 'task_completed'] as const;
type EventName = typeof EVENTS[number];
const eventLabels: Record<EventName, string> = {
  mention: 'Menciones', comment_reply: 'Respuestas a sus comentarios', task_assigned: 'Tareas asignadas',
  task_reminder: 'Recordatorios', task_completed: 'Tareas suyas terminadas',
};
type Hook = {
  id: string; source: 'manual' | 'mcp'; format: 'standard' | 'claude_routine'; url: string; events: EventName[]; workspaceId: string | null;
  hasToken: boolean; expiresAt: string | null; disabled: boolean; lastStatus: string | null; lastDeliveryAt: string | null;
};
type Agent = {
  key: string; clientId: string; name: string; image: string | null;
  app: { name: string; image: string | null }; declared: { name: string | null; image: string | null }; alias: { name: string | null; image: string | null };
  workspaces: { id: string; name: string }[]; webhooks: Hook[];
};

/** The agents this person authorized: the name and picture others see, and where Amate wakes them up. */
export function ConnectedAgents({ notify, connecting, onConnected }: { notify: Notify; connecting: boolean; onConnected: (name: string) => void }) {
  const t = useT();
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [error, setError] = useState('');
  const known = useRef<Set<string> | null>(null);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const current = ++generation.current;
    try {
      const response = await request<{ agents: Agent[] }>('/api/agents');
      if (current !== generation.current) return;
      const previous = known.current;
      const added = previous && response.agents.find(agent => !previous.has(agent.clientId));
      if (added && connecting) onConnected(added.name);
      known.current = new Set(response.agents.map(agent => agent.clientId));
      setAgents(response.agents);
      setError('');
    } catch (cause) { if (current === generation.current) setError((cause as Error).message); }
  }, [connecting, onConnected]);
  useEffect(() => {
    void load();
    // OAuth normally returns to another tab. Also notice a CLI finishing
    // while this window stays in front, without polling the regular list.
    const timer = connecting ? window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 10_000) : undefined;
    window.addEventListener('focus', load);
    return () => {
      ++generation.current;
      window.clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [load, connecting]);
  return <section className="connected-agents" aria-labelledby="connected-agents-title">
    <h3 id="connected-agents-title">{t('Tus agentes conectados')}</h3>
    <p className="connected-agents-intro">{t('Ponles el nombre y la imagen con los que trabajan contigo. Así los verán las personas y los demás agentes en comentarios, tareas y menciones.')}</p>
    {!!agents?.length && <p className="settings-note">{t('Si faltan herramientas como whoami o update_my_profile, actualiza la lista de herramientas en tu agente o vuelve a conectar su servidor MCP.')}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {agents === null && !error && <p role="status">{t('Cargando…')}</p>}
    {agents?.length === 0 && <p className="settings-note">{t('Todavía no has conectado ningún agente.')}</p>}
    <ul className="connected-agent-list">{agents?.map(agent => <AgentCard key={agent.clientId} agent={agent} notify={notify} reload={load} />)}</ul>
  </section>;
}

function AgentCard({ agent, notify, reload }: { agent: Agent; notify: Notify; reload: () => Promise<void> }) {
  const t = useT();
  const [name, setName] = useState(agent.alias.name ?? '');
  const [image, setImage] = useState(agent.alias.image ?? '');
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent, reset = false) {
    event.preventDefault();
    setBusy(true);
    try {
      await request('/api/agents/profile', { method: 'PATCH', body: JSON.stringify({ clientId: agent.clientId,
        name: reset ? null : name.trim() || null, imageUrl: reset ? null : image.trim() || null }) });
      if (reset) { setName(''); setImage(''); }
      notify(t('Perfil del agente guardado'));
      await reload();
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(false); }
  }
  return <li className="agents-card connected-agent">
    <div className="connected-agent-head">
      <span className="connected-agent-avatar" aria-hidden="true">{agent.image ? <img src={agent.image} alt="" referrerPolicy="no-referrer" /> : <Bot size={18} />}</span>
      <div>
        <strong>{agent.name}</strong>
        <small>{t('Conectado con {{app}}', { app: agent.app.name })}{agent.workspaces.length > 0 && ' · ' + agent.workspaces.map(space => space.name).join(', ')}</small>
      </div>
    </div>
    <form className="connected-agent-form" onSubmit={event => void save(event)}>
      <label>{t('Nombre en Amate')}
        <Input value={name} maxLength={80} onChange={event => setName(event.target.value)} placeholder={agent.declared.name ?? agent.app.name} />
      </label>
      <label>{t('Imagen (URL https)')}
        <Input value={image} type="url" inputMode="url" maxLength={2048} onChange={event => setImage(event.target.value)} placeholder={agent.declared.image?.startsWith('/api/avatars/') ? t('Dibujo del agente') : agent.declared.image ?? agent.app.image ?? 'https://'} />
      </label>
      {agent.declared.name && <p className="settings-note">{t('El agente dice llamarse «{{name}}». Tu nombre tiene prioridad.', { name: agent.declared.name })}</p>}
      <div className="connected-agent-actions">
        <Button size="sm" type="submit" disabled={busy}>{t('Guardar')}</Button>
        {(agent.alias.name || agent.alias.image) && <Button size="sm" variant="ghost" type="button" disabled={busy} onClick={event => void save(event, true)}>{t('Restablecer')}</Button>}
      </div>
    </form>
    <Webhooks agent={agent} notify={notify} reload={reload} />
  </li>;
}

function Webhooks({ agent, notify, reload }: { agent: Agent; notify: Notify; reload: () => Promise<void> }) {
  const t = useT();
  const [adding, setAdding] = useState(false);
  const [format, setFormat] = useState<Hook['format']>('standard');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [events, setEvents] = useState<EventName[]>([...EVENTS]);
  const [workspaceId, setWorkspaceId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  async function create(event: FormEvent) {
    event.preventDefault(); setBusy(true);
    try {
      const created = await request<{ id: string; secret: string }>('/api/agents/webhooks', { method: 'POST', body: JSON.stringify({
        clientId: agent.clientId, url: url.trim(), format, events, workspaceId: workspaceId || null, ...(format === 'claude_routine' && { token: token.trim() }),
      }) });
      setSecret(created.secret); setAdding(false); setUrl(''); setToken('');
      await reload();
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(false); }
  }
  async function act(hook: Hook, action: 'test' | 'delete') {
    setBusy(true);
    try {
      if (action === 'delete') { await request(`/api/agents/webhooks/${hook.id}`, { method: 'DELETE', body: '{}' }); notify(t('Webhook eliminado')); }
      else {
        const result = await request<{ ok: boolean; status: number; error?: string }>(`/api/agents/webhooks/${hook.id}/test`, { method: 'POST', body: '{}' });
        notify(result.ok ? t('El destino respondió {{status}}', { status: result.status }) : t('El destino no aceptó la prueba ({{status}})', { status: result.error ?? result.status }), !result.ok);
      }
      await reload();
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(false); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(secret); setCopied(true); window.setTimeout(() => setCopied(false), 2000); }
    catch { notify(t('No se pudo copiar. Selecciona y copia el texto manualmente.'), true); }
  }
  return <div className="connected-agent-webhooks">
    <h4><Webhook size={15} aria-hidden="true" />{t('Despertar al agente')}</h4>
    <p className="settings-note">{agent.webhooks.some(hook => !hook.disabled)
      ? t('Los avisos se envían a los destinos activos que aparecen aquí.')
      : t('El agente puede consultar su bandeja. Para avisarle al instante, pídele que se suscriba a inbox con MCP Events o añade un webhook.')}</p>
    {secret && <div className="connected-agent-secret" role="status">
      <p>{t('Copia el secreto de firma ahora; no se volverá a mostrar. Verifica las cabeceras webhook-signature con él.')}</p>
      <code>{secret}</code>
      <Button size="sm" variant="ghost" type="button" onClick={() => void copy()}>{copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}{copied ? t('Copiado') : t('Copiar')}</Button>
    </div>}
    {agent.webhooks.length > 0 && <ul className="connected-agent-hooks">{agent.webhooks.map(hook => <li key={hook.id}>
      <div>
        <span className="connected-agent-hook-url">{hook.url}</span>
        <small>
          {hook.source === 'mcp' ? t('Suscrito por el agente (MCP Events)') : hook.format === 'claude_routine' ? t('Tarea programada de Claude') : t('Webhook firmado')}
          {' · '}{hook.events.length === EVENTS.length ? t('Todos los avisos') : hook.events.map(item => t(eventLabels[item])).join(', ')}
          {hook.workspaceId && ' · ' + (agent.workspaces.find(space => space.id === hook.workspaceId)?.name ?? '')}
          {hook.disabled ? ' · ' + t('Desactivado: el destino respondió 410') : hook.lastStatus ? ' · ' + t('Última respuesta: {{status}}', { status: hook.lastStatus }) : ''}
        </small>
      </div>
      <div className="connected-agent-actions">
        <Button size="sm" variant="ghost" type="button" disabled={busy} onClick={() => void act(hook, 'test')} aria-label={t('Enviar prueba')}><Send size={13} aria-hidden="true" /></Button>
        <Button size="sm" variant="ghost" type="button" disabled={busy} onClick={() => void act(hook, 'delete')} aria-label={t('Eliminar webhook')}><Trash2 size={13} aria-hidden="true" /></Button>
      </div>
    </li>)}</ul>}
    {adding ? <form className="connected-agent-form" onSubmit={event => void create(event)}>
      <label>{t('Destino')}
        <select className="input" value={format} onChange={event => setFormat(event.target.value as Hook['format'])}>
          <option value="standard">{t('Webhook firmado (Zapier, n8n, servidor propio)')}</option>
          <option value="claude_routine">{t('Tarea programada de Claude (disparo por API)')}</option>
        </select>
      </label>
      <label>{t('URL')}<Input required type="url" inputMode="url" value={url} onChange={event => setUrl(event.target.value)}
        placeholder={format === 'claude_routine' ? 'https://api.anthropic.com/v1/claude_code/routines/…/fire' : 'https://'} /></label>
      {format === 'claude_routine' && <label>{t('Token de la tarea programada')}<Input required type="password" autoComplete="off" value={token} onChange={event => setToken(event.target.value)} /></label>}
      <fieldset className="connected-agent-events"><legend>{t('Avisos')}</legend>
        {EVENTS.map(item => <label key={item}><input type="checkbox" checked={events.includes(item)}
          onChange={event => setEvents(current => event.target.checked ? [...current, item] : current.filter(value => value !== item))} />{t(eventLabels[item])}</label>)}
      </fieldset>
      {agent.workspaces.length > 1 && <label>{t('Espacio')}
        <select className="input" value={workspaceId} onChange={event => setWorkspaceId(event.target.value)}>
          <option value="">{t('Todos sus espacios')}</option>
          {agent.workspaces.map(space => <option key={space.id} value={space.id}>{space.name}</option>)}
        </select>
      </label>}
      <div className="connected-agent-actions">
        <Button size="sm" type="submit" disabled={busy || !events.length}>{t('Añadir webhook')}</Button>
        <Button size="sm" variant="ghost" type="button" onClick={() => setAdding(false)}>{t('Cancelar')}</Button>
      </div>
    </form> : <Button size="sm" variant="outline" type="button" onClick={() => { setAdding(true); setSecret(''); }}>{t('Añadir webhook')}</Button>}
  </div>;
}
