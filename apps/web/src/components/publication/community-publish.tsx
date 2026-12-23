'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, FileText, Folder, Globe, Lock, Monitor, Network } from 'lucide-react';
import { validConnectOrigin } from '@/lib/connect-origin';
import { useT } from '@/i18n/client';
import { reviewGroup, type SiteSummary } from '@/lib/publication/publish-model';
import { Button } from '../ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { CopyShareLink } from '../workspace/share-controls';
import { SettingsGroup } from '../workspace/settings-fields';
import { request } from '../workspace/types';
import './community-publish.css';

type Site = SiteSummary & { targets: SiteSummary['target'][] };
type Change = (update: Record<string, unknown>) => Promise<void>;
function audience(target: Site['target']) {
  return target.internet ? 'Internet' : target.provider === 'local' ? 'Solo en este equipo' : 'Red privada';
}

export function CommunityPublish({ workspaceId, documentId, settings, onChange }: {
  workspaceId: string; documentId?: string; settings?: boolean; onChange?: () => void;
}) {
  const t = useT();
  const [site, setSite] = useState<Site>();
  const [key, setKey] = useState('');
  const [selected, setSelected] = useState(documentId);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [retry, setRetry] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [withdraw, setWithdraw] = useState(false);
  const path = '/api/workspaces/' + workspaceId + '/publish';
  useEffect(() => {
    const controller = new AbortController();
    setError(''); setNotice(''); setSite(undefined); setWithdraw(false); setDirty(false);
    void request<Site>(path + (key ? '?target=' + encodeURIComponent(key) : ''), { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setSite(value); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [key, path, retry]);
  async function save(update: Record<string, unknown>) {
    if (!site || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const data = await request<Site>(path, { method: 'PATCH', body: JSON.stringify({ revision: site.revision, target: site.target.key, update }) });
      setSite(data); setWithdraw(false); setDirty(false);
      setNotice(t(update.action === 'withdraw' ? 'Se retiraron todas las publicaciones.' : 'Cambios guardados.'));
      onChange?.();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  const failure = error && <p role="alert" className="form-error">{error} <button className="underline" onClick={() => setRetry(retry + 1)}>{t('Actualizar')}</button></p>;
  if (!site) return failure || <p role="status">{t('Cargando publicación…')}</p>;
  const { target, items } = site;
  const Icon = target.internet ? Globe : target.provider === 'local' ? Monitor : Network;
  const published = items.filter(i => i.rootId);
  const matches = items.filter(i => i.title.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a,b) => Number(!!b.rootId) - Number(!!a.rootId));
  const link = selected ? site.url + '/docs/' + selected : site.url;
  const group = (title: string, children: React.ReactNode) => settings
    ? <SettingsGroup title={title}>{children}</SettingsGroup> : <section>{children}</section>;
  return <div className={settings ? 'publish-admin' : 'publish-admin share-publish'}>
    {group(t('Destino de publicación'), <div className="publish-block">
      <div className="publish-line"><Icon size={17} /><strong>{t(audience(target))}</strong>
        {site.protected && <Lock aria-label={t('Sitio protegido')} size={15} />}
        <span>{t(site.enabled ? 'Habilitado' : 'Desactivado')}</span></div>
      {site.targets.length > 1 ? <Select value={target.key} disabled={busy || dirty} onValueChange={setKey}>
        <SelectTrigger aria-label={t('Destino de publicación')}><SelectValue /></SelectTrigger>
        <SelectContent>{site.targets.map(d => <SelectItem key={d.key} value={d.key}>{d.origin}</SelectItem>)}</SelectContent>
      </Select> : <code>{target.origin}</code>}
      <p>{t(target.internet ? 'Cualquier persona en Internet podría acceder al sitio. Revisa el contenido antes de habilitarlo.'
        : target.provider === 'local' ? 'Solo se puede abrir desde esta computadora.' : 'Pueden leerlo quienes lleguen al servidor por esta red privada.')}</p>
      {!site.enabled && !settings && <p>{t('Activa este destino en Configuración → Publicación.')}</p>}
      {settings && <DomainHelp key={target.key} site={site} workspaceId={workspaceId} />}
      {site.enabled && (selected ? published.some(i => i.id === selected) : published.length > 0) &&
        <div className="publish-line"><a href={link} target="_blank" rel="noreferrer" className="underline">{t('Ver como visitante')}</a>
          <CopyShareLink url={link} /></div>}
    </div>)}
    {failure}{notice && <p role="status" className="publish-feedback">{notice}</p>}
    {settings && !selected && group(t('Identidad y acceso'), <SiteForm key={target.key + site.revision} site={site} save={save} busy={busy} changed={() => { setDirty(true); setNotice(''); }} />)}
    {dirty && <div className="publish-line publish-feedback"><p>{t('Guarda o descarta los cambios antes de publicar.')}</p>
      <Button size="sm" variant="outline" onClick={() => setRetry(retry + 1)}>{t('Descartar cambios')}</Button></div>}
    {!dirty && group(t('Páginas y carpetas'), <div className="publish-block">
      {selected ? <>
        {!documentId && <button className="publish-line" onClick={() => { setSelected(undefined); setNotice(''); }}><ArrowLeft size={15} />{t('Volver')}</button>}
        <Review key={selected + target.key + site.revision} site={site} id={selected} busy={busy} save={save} />
      </> : <>
        <p>{t('{{count}} publicados · {{pending}} con cambios pendientes', { count: published.length, pending: published.filter(i => i.pending).length })}</p>
        <input className="input" placeholder={t('Buscar una página o carpeta')} aria-label={t('Buscar una página o carpeta')} value={search} onChange={e => setSearch(e.target.value)} />
        <div className="publish-list">{matches.map(item => <button key={item.id} onClick={() => { setSelected(item.id); setNotice(''); }}>
          {item.kind === 'folder' ? <Folder size={16} /> : <FileText size={16} />}
          <span>{item.title}</span><small>{t(item.pending ? 'Cambios pendientes' : item.rootId ? 'Publicado' : 'Solo miembros del espacio')}</small>
        </button>)}</div>
      </>}
    </div>)}
    {settings && !dirty && !selected && (site.revision || site.otherSites > 0) && group(t('Retirar publicaciones'), <div className="publish-block">
      <p>{t('Retira las copias, los comentarios públicos y la configuración de todos los destinos, incluidas las conexiones anteriores. Se conservan los documentos originales.')}</p>
      {withdraw ? <div className="publish-line">
        <Button variant="danger" disabled={busy} onClick={() => void save({ action: 'withdraw' })}>{t('Confirmar retirada de todos los sitios')}</Button>
        <Button variant="ghost" onClick={() => setWithdraw(false)}>{t('Cancelar')}</Button>
      </div> : <Button variant="outline" onClick={() => setWithdraw(true)}>{t('Retirar todas las publicaciones')}</Button>}
    </div>)}
  </div>;
}

function Review({ id, site, busy, save }: { id: string; site: Site; busy: boolean; save: Change }) {
  const t = useT();
  const item = site.items.find(i => i.id === id);
  const [live, setLive] = useState(item?.version === 0);
  const [confirm, setConfirm] = useState(false);
  if (!item) return <p>{t('No se encontró la página.')}</p>;
  const { selected, excluded } = item.rootId && item.kind === 'page' ? { selected: [item], excluded: [] } : reviewGroup(site.items, id);
  return <>
    <strong>{item.title}</strong>
    {item.excerpt && <p className="publish-excerpt">{item.excerpt}</p>}
    {item.rootId && <p>{item.version ? t('Versión {{version}}', { version: item.version }) : t('Cambios automáticos')}
      {item.pending && ' · ' + t('Cambios pendientes')}</p>}
    {item.kind === 'page' && <label><input type="checkbox" checked={!live} onChange={e => { setLive(!e.target.checked); setConfirm(false); }} />{t('Publicar por versiones')}</label>}
    <p>{t(live ? 'Se verán el borrador actual y las próximas ediciones de esta página.' : 'Los cambios posteriores requieren una nueva publicación.')}</p>
    {selected.length > 1 && <><strong>{t('También se publicarán por versión')}</strong>
      <ul>{selected.slice(1).map(i => <li key={i.id}>{i.title}</li>)}</ul></>}
    {excluded.length > 0 && <details><summary>{t('Sin cambios por tener visibilidad propia')}</summary>
      <ul>{excluded.map(i => <li key={i.id}>{i.title}</li>)}</ul></details>}
    {confirm && <strong>{t('Confirma la publicación en {{origin}}', { origin: site.target.origin })}</strong>}
    <div className="publish-line">
      <Button disabled={busy || !site.enabled} onClick={() => confirm
        ? void save({ action: live ? 'live' : 'snapshot', id, review: selected.map(({ id, stamp }) => ({ id, stamp })) })
        : setConfirm(true)}>
        {t(confirm ? 'Confirmar publicación' : item.rootId ? 'Publicar cambios' : item.kind === 'folder' ? 'Publicar carpeta' : 'Publicar página')}
      </Button>
      {confirm ? <Button variant="ghost" onClick={() => setConfirm(false)}>{t('Cancelar')}</Button> :
        item.fixedPrivate && item.excluded ? null : <Button variant="ghost" disabled={busy} onClick={() => void save({ action: item.excluded ? 'reset' : 'hide', id })}>
          {t(item.rootId ? 'Retirar publicación' : item.excluded ? 'Permitir incluir al publicar la carpeta' : 'Mantener privado')}</Button>}
    </div>
  </>;
}

function SiteForm({ site, save, busy, changed }: { site: Site; save: Change; busy: boolean; changed: () => void }) {
  const t = useT();
  const [locked, setLocked] = useState(site.protected);
  const [logo, setLogo] = useState<string | null>();
  const [error, setError] = useState('');
  const [home, setHome] = useState(site.home ?? 'index');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void save({ action: 'settings', name: form.get('name'), description: form.get('description'), logo,
      enabled: form.has('enabled'), indexing: form.has('indexing'), comments: form.has('comments'),
      home: home === 'index' ? null : home, password: locked ? form.get('password') || undefined : null });
  }
  const icon = logo === undefined ? site.logo : logo;
  return <form className="publish-block" onSubmit={submit} onChange={changed}>
    <label><input name="enabled" type="checkbox" defaultChecked={site.enabled} />{t(site.target.internet ? 'Permitir publicación en Internet' : 'Habilitar sitio en este destino')}</label>
    <label>{t('Nombre del sitio')}<input className="input" name="name" required defaultValue={site.name} maxLength={100} /></label>
    <label>{t('Descripción')}<textarea className="input" name="description" defaultValue={site.description} maxLength={400} /></label>
    <div className="publish-line">
      {icon && <img src={icon} width={36} height={36} alt="" />}
      <label className="button button-outline button-sm">{t('Elegir logo')}<input type="file" className="sr-only" accept="image/png,image/jpeg,image/webp"
        onChange={event => {
          const file = event.target.files?.[0];
          if (!file) return;
          if (file.size > 262144) { setError(t('Elige un logo PNG, JPEG o WebP de hasta 256 KB.')); return; }
          setError('');
          const reader = new FileReader();
          reader.onload = () => setLogo(String(reader.result));
          reader.readAsDataURL(file);
        }} /></label>
      {icon && <Button size="sm" variant="ghost" onClick={() => { setLogo(null); changed(); }}>{t('Quitar logo')}</Button>}
    </div>
    {error && <p role="alert">{error}</p>}
    <label>{t('Página de inicio')}
      <Select value={home} onValueChange={value => { setHome(value); changed(); }}><SelectTrigger aria-label={t('Página de inicio')}><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="index">{t('Índice del sitio')}</SelectItem>
          {site.items.filter(i => i.rootId && i.kind === 'page').map(i => <SelectItem key={i.id} value={i.id}>{i.title}</SelectItem>)}
        </SelectContent></Select>
    </label>
    <label><input type="checkbox" checked={locked} onChange={e => setLocked(e.target.checked)} />{t('Proteger con contraseña')}</label>
    {locked && <label>{t('Contraseña del sitio')}<input type="password" className="input" name="password" autoComplete="new-password"
      minLength={12} maxLength={128} required={!site.protected} placeholder={t(site.protected ? 'Dejar en blanco para conservarla' : 'Al menos 12 caracteres')} /></label>}
    {!site.target.separate && <label><input type="checkbox" name="comments" defaultChecked={site.comments} />{t('Permitir comentarios de usuarios verificados')}</label>}
    {site.target.internet && !locked && <label><input type="checkbox" name="indexing" defaultChecked={site.indexing} />{t('Permitir indexación en buscadores')}</label>}
    {site.protected && !locked && <p role="alert">{t('Quitar la contraseña permitirá el acceso a todos los visitantes de este destino.')}</p>}
    <Button type="submit" disabled={busy}>{t('Guardar cambios')}</Button>
  </form>;
}

function DomainHelp({ site, workspaceId }: { site: Site; workspaceId: string }) {
  const t = useT();
  const [host, setHost] = useState(site.targets.find(d => d.separate)?.origin.slice(8) ?? '');
  const valid = validConnectOrigin('proxy', 'https://' + host) && new URL(site.targets[0].origin).hostname !== host;
  return <details>
    <summary>{t('Dominio de lectura independiente')}</summary>
    <div className="publish-block">
      <p>{t('Cada destino tiene sus propias publicaciones. El dominio de lectura solo sirve contenido aprobado para Internet, sin acceso al editor, las cuentas ni MCP.')}</p>
      <label>{t('Dominio')}<input className="input" value={host} placeholder="docs.example.org" onChange={e => setHost(e.target.value.trim().toLowerCase())} /></label>
      {host && !valid && <p role="alert">{t('Usa un dominio distinto al de Amate, sin protocolo, puerto ni ruta.')}</p>}
      {valid && <>
        <p>{t('Añade estas líneas a .local/server.env y repite el comando de inicio o de conexión actual.')}</p>
        <code>AMATE_PUBLISH_HOST={host}<br />AMATE_PUBLISH_WORKSPACE={workspaceId}<br />PUBLISH_PORT=3182</code>
        <p>{t('Configura un proxy HTTPS hacia 127.0.0.1:3182. Conserva Host y establece X-Forwarded-Proto en https. Selecciona el nuevo destino aquí para habilitarlo.')}</p>
      </>}
    </div>
  </details>;
}
