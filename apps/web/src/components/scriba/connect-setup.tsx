'use client';

import type { CompanionSetup } from '@amate/db';
import { useEffect, useState, type FormEvent } from 'react';
import { Check, Copy, Globe, Laptop } from 'lucide-react';
import { useT } from '@/i18n/client';
import { validConnectOrigin } from '@/lib/connect-origin';
import { Button } from '../ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { useCommunity } from '../community';
import { useCompanionProfile } from './companion-entry';
import { SettingsGroup, SettingsRow } from '../workspace/settings-fields';
import { request } from '../workspace/types';
import './setup-options.css';

type Choice = NonNullable<CompanionSetup['connect']>;
type Remote = Exclude<Choice['provider'], 'local'>;

function CopyValue({ value, label }: { value: string; label: string }) {
  const t = useT();
  const [result, setResult] = useState<'copied' | 'failed'>();
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(undefined), result === 'copied' ? 2000 : 5000);
    return () => clearTimeout(timer);
  }, [result]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setResult('copied');
    } catch { setResult('failed'); }
  }
  return <>
    <Button variant="outline" size="sm" aria-label={label} onClick={copy}>
      {result === 'copied' ? <Check size={14} /> : <Copy size={14} />}
      <span aria-live="polite">{result === 'copied' ? t('Copiado') : label}</span>
    </Button>
    {result === 'failed' && <small role="alert">{t('No se pudo copiar. Selecciona y copia el texto manualmente.')}</small>}
  </>;
}

export function ConnectCommand({ choice }: { choice: Choice }) {
  const t = useT();
  let command = 'make disconnect';
  if (choice.provider !== 'local') {
    if (!validConnectOrigin(choice.provider, choice.origin)) return null;
    command = 'make connect PROVIDER=' + choice.provider + ' ORIGIN=' + choice.origin;
  }
  return <div className="setup-command">
    <code>{command}</code>
    <CopyValue value={command} label={t('Copiar comando')} />
  </div>;
}

function useConnectEndpoint() {
  const community = useCommunity();
  const [host, setHost] = useState('');
  const [ready, setReady] = useState<boolean>();
  useEffect(() => {
    setHost(window.location.origin);
    const ac = new AbortController();
    void fetch('/.well-known/oauth-protected-resource/mcp', { signal: ac.signal, cache: 'no-store' })
      .then(async response => response.ok && (await response.json()).resource === window.location.origin + '/mcp')
      .then(available => { if (!ac.signal.aborted) setReady(available); })
      .catch(() => { if (!ac.signal.aborted) setReady(false); });
    return () => ac.abort();
  }, []);
  const provider = community?.provider;
  const active: Choice = host.startsWith('https://')
    ? { provider: provider === 'lan' || provider === 'cloudflare' || provider === 'tailscale' ? provider : 'proxy', origin: host }
    : { provider: 'local' };
  const status = ready === undefined ? 'Comprobando conexión…' : ready
    ? 'MCP disponible. Elige los espacios que podrá usar cada agente al autorizarlo.'
    : 'No se pudo comprobar MCP. Puedes revisarlo de nuevo en Configuración → Agentes.';
  return { host, active, status };
}

type ConnectProps = {
  workspace: string;
  current?: Choice;
  onSaved: (setup: CompanionSetup) => void;
};

export function ConnectSetup(props: ConnectProps) {
  const endpoint = useConnectEndpoint();
  return <ConnectionForm {...props} endpoint={endpoint} />;
}

function methodLabel(provider: Choice['provider']) {
  switch (provider) {
    case 'local': return 'Solo en este equipo';
    case 'lan': return 'Red local (LAN)';
    case 'tailscale': return 'Tailscale';
    case 'cloudflare': return 'Cloudflare Tunnel';
    case 'proxy': return 'Proxy HTTPS propio';
  }
}

export function ConnectSettings({ workspace }: { workspace: string }) {
  const t = useT();
  const { profile, saveSetup } = useCompanionProfile();
  const endpoint = useConnectEndpoint();
  const { active, host, status } = endpoint;
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  if (!host) return <p role="status">{t('Cargando…')}</p>;
  const current = profile.setup?.connect ?? active;
  const pending = current.provider !== active.provider || (current.provider !== 'local' && current.origin !== host);

  return <>
    <p className="settings-section-description">{t('Conecta Dots, Duet, Muse y otros agentes al MCP de Amate Server.')}</p>
    <SettingsGroup title={t('Conexión actual')}>
      <SettingsRow label={t(methodLabel(active.provider))} description={t(status)}>
        {!editing && <Button variant="outline" size="sm" onClick={() => { setSaved(false); setEditing(true); }}>
          {t('Cambiar conexión')}
        </Button>}
      </SettingsRow>
      <SettingsRow label={t('URL del servidor MCP')} description={host + '/mcp'}>
        <CopyValue value={host + '/mcp'} label={t('Copiar URL')} />
      </SettingsRow>
    </SettingsGroup>
    {saved && <p role="status" className="setup-feedback">{t('Configuración de Amate Connect guardada.')}</p>}
    {editing && <ConnectionForm workspace={workspace} current={current} endpoint={endpoint}
      onCancel={() => setEditing(false)} onSaved={setup => {
        saveSetup(setup);
        setEditing(false);
        setSaved(true);
      }} />}
    {!editing && pending && <SettingsGroup title={t('Preferencia guardada')}>
      <SettingsRow label={t(methodLabel(current.provider))} description={current.provider === 'local' ? undefined : current.origin} />
      <p className="settings-note">{t('Para aplicar el cambio a toda la instalación, ejecuta este comando en Amate Server.')}</p>
      <ConnectCommand choice={current} />
      {active.provider === 'proxy' && current.provider !== 'proxy' && <p className="settings-note">{t('Retira también la ruta del proxy anterior.')}</p>}
    </SettingsGroup>}
  </>;
}

function ConnectionForm({ workspace, current, onSaved, onCancel, endpoint }: ConnectProps & {
  onCancel?: () => void; endpoint: ReturnType<typeof useConnectEndpoint>;
}) {
  const t = useT();
  const { host, active, status } = endpoint;
  const welcome = !onCancel;
  const usingServerOrigin = welcome && active.provider !== 'local';
  const [remote, setRemote] = useState(Boolean(current && current.provider !== 'local'));
  const [provider, setProvider] = useState<Remote>(current && current.provider !== 'local' ? current.provider : 'tailscale');
  const [origin, setOrigin] = useState(current && current.provider !== 'local' ? current.origin : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const valid = !remote || validConnectOrigin(provider, origin);
  const option: Choice = usingServerOrigin ? active : remote ? { provider, origin } : { provider: 'local' };
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      onSaved(await request<CompanionSetup>('/api/workspaces/' + workspace + '/connect-setup' + (welcome ? '' : '?settings'), {
        method: 'PATCH', body: JSON.stringify(option),
      }));
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  return <form className="setup-options" onSubmit={save}>
    {!usingServerOrigin && <fieldset disabled={busy}>
      <legend className="sr-only">{t('Acceso de los agentes')}</legend>
      <div className="setup-options-list">
        <label className="setup-option"><Laptop size={21} />
          <span><strong>{t('Solo en este equipo')}</strong><small>{t('Usa MCP en la misma computadora que Amate Server.')}</small></span>
          <input type="radio" name="connect" checked={!remote} onChange={() => setRemote(false)} />
        </label>
        <label className="setup-option"><Globe size={21} />
          <span><strong>{t('Preparar acceso remoto')}</strong><small>{t('Conecta otros equipos mediante HTTPS y OAuth.')}</small></span>
          <input type="radio" name="connect" checked={remote} onChange={() => setRemote(true)} />
        </label>
      </div>
      {remote && <div className="setup-details">
        <label>{t('Método de conexión')}
          <Select value={provider} onValueChange={value => { setProvider(value as Remote); setOrigin(''); }}>
            <SelectTrigger className="input" aria-label={t('Método de conexión')}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="lan">{t('Red local (LAN)')}</SelectItem>
              <SelectItem value="tailscale">Tailscale</SelectItem>
              <SelectItem value="cloudflare">Cloudflare Tunnel</SelectItem>
              <SelectItem value="proxy">{t('Proxy HTTPS propio')}</SelectItem>
            </SelectContent>
          </Select>
        </label>
        <label>{t('Origen HTTPS')}<input type="url" className="input" value={origin} required spellCheck={false} autoComplete="off"
          placeholder={provider === 'lan' ? 'https://192.168.1.50' : provider === 'tailscale' ? 'https://amate.mi-red.ts.net' : 'https://docs.example.org'}
          onChange={e => setOrigin(e.target.value.trim())} /></label>
        {origin && !valid && <p role="alert">{t(provider === 'lan' ? 'Usa https:// y la IPv4 privada del servidor, sin puerto ni ruta.' : 'Escribe un origen HTTPS válido sin ruta ni puerto.')}</p>}
        <p>{t(provider === 'lan'
          ? 'Ejecuta make lan-ips en el servidor y elige la IP de tu red doméstica. Reserva esa IP en el router. Después de conectar, instala el certificado .local/amate-lan.crt en cada dispositivo por un canal seguro. No abras el puerto 443 a Internet.'
          : provider === 'tailscale'
          ? 'Guarda la clave del nodo en .local/tailscale.key. Solo los equipos de tu red privada podrán entrar.'
          : provider === 'cloudflare'
            ? 'Guarda el token en .local/cloudflare.token y dirige el dominio a http://proxy:8080. La web quedará accesible por Internet.'
            : 'Dirige el proxy a http://127.0.0.1:3180 con HTTPS y soporte para WebSocket.')}</p>
        {(provider === 'lan' || provider === 'tailscale' || (provider === 'proxy' && validConnectOrigin('tailscale', origin))) &&
          <p>{t('Las apps integradas usan esta misma dirección HTTPS y se ejecutan aisladas en tu navegador. Mantén el acceso privado.')}</p>}
        {welcome && valid && <ConnectCommand key={origin} choice={{ provider, origin }} />}
        {welcome && <p>{t('Guardaremos la configuración en Agentes. Para activar el acceso, ejecuta el comando en el servidor después de terminar la bienvenida.')}</p>}
      </div>}
    </fieldset>}
    {welcome && (usingServerOrigin || !remote) && <div className="setup-details">
      <strong>{t(usingServerOrigin ? 'MCP remoto' : 'MCP local')}</strong>
      <code>{host}/mcp</code>
      <p role="status">{t(status)}</p>
    </div>}
    {!welcome && <p className="setup-note">{t('Guarda tu elección y ejecuta el comando en el servidor para cambiar el acceso de toda la instalación.')}</p>}
    {error && <p role="alert" className="form-error">{error}</p>}
    <div className="setup-actions">
      {onCancel && <Button variant="outline" disabled={busy} onClick={onCancel}>{t('Cancelar')}</Button>}
      <Button type="submit" disabled={!host || busy || (!usingServerOrigin && !valid)}>
        {t(busy ? 'Guardando…' : welcome ? 'Continuar' : 'Guardar cambios')}
      </Button>
    </div>
  </form>;
}
