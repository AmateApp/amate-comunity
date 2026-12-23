'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, CheckCircle2, Mail, Server } from 'lucide-react';
import { LanguageToggle, useT } from '@/i18n/client';
import type { ServerMailStatus } from '@/lib/server-mail';
import { BrandEntrance } from '../brand-motion/brand-entrance';
import { useCommunity } from '../community';
import { Button } from '../ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { request } from '../workspace/types';
import { SettingsGroup, SettingsRow } from '../workspace/settings-fields';
import './companion-welcome.css';
import './setup-options.css';

type MailState = ServerMailStatus['state'];

// This installation-wide step precedes account activation, including on a fresh server.
export function MailSetup({ state = 'missing', standalone = false, firstAccount = false }: {
  state?: MailState; standalone?: boolean; firstAccount?: boolean;
}) {
  const t = useT();
  const community = useCommunity();
  const [saved, setSaved] = useState(false);
  const development = state === 'development';
  const editable = state === 'missing' || state === 'configured';

  function proceed() {
    if (!standalone && !firstAccount) { window.location.reload(); return; }
    if ((firstAccount || state === 'missing') && !community?.inviteOnly) {
      window.location.assign('/sign-up' + window.location.search);
    } else window.location.assign('/sign-in');
  }

  return <div className="companion-welcome">
    <header><BrandEntrance size={48} /><LanguageToggle /></header>
    <main aria-labelledby="mail-heading">
      {saved || !editable ? <>
        <CheckCircle2 size={36} aria-hidden="true" />
        <h1 id="mail-heading">{development ? t('Correo de desarrollo') : t('Correo configurado')}</h1>
        <p role="status" className="companion-intro">{saved
          ? t('El servicio aceptó el mensaje de prueba. Revisa tu bandeja de entrada y la carpeta de spam.')
          : development ? t('Mailpit captura los correos de esta instalación en un buzón local.')
            : t('El servidor ya gestiona el correo mediante su configuración.')}</p>
        {development && community?.mailbox && <p className="mb-5"><a className="underline" href={community.mailbox} target="_blank" rel="noreferrer">{t('Abrir Mailpit')}</a></p>}
        <Button onClick={proceed}>{t('Continuar')}</Button>
      </> : <MailForm configured={state === 'configured'} onSaved={() => setSaved(true)} />}
    </main>
  </div>;
}

export function MailSettings({ workspace, recipient }: { workspace: string; recipient: string }) {
  const t = useT();
  const community = useCommunity();
  const [status, setStatus] = useState<ServerMailStatus>();
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const [reload, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void request<ServerMailStatus>('/api/workspaces/' + workspace + '/server-mail', {
      signal: controller.signal, cache: 'no-store',
    }).then(value => {
      if (!controller.signal.aborted) setStatus(value);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message);
    });
    return () => controller.abort();
  }, [workspace, reload]);

  if (error) return <p role="alert" className="form-error">{error}{' '}
    <button className="text-link" onClick={() => { setError(''); refresh(n => n + 1); }}>{t('Reintentar')}</button>
  </p>;
  if (!status) return <p role="status">{t('Cargando…')}</p>;
  const configured = status.state === 'configured';
  const editable = configured || status.state === 'missing';
  const provider = status.provider === 'smtp' ? 'SMTP' : status.provider === 'resend' ? 'Resend' : t('Pendiente de configurar');

  return <>
    <p className="settings-section-description">{t('Este servicio envía activaciones, invitaciones, enlaces de recuperación y notificaciones de todos los espacios.')}</p>
    <SettingsGroup title={t('Servicio de correo')}>
      {status.state === 'development' ? (
        <SettingsRow label="Mailpit" description={t('Mailpit captura los correos de esta instalación en un buzón local.')}>
          {community?.mailbox && <a className="button button-outline button-sm" href={community.mailbox} target="_blank" rel="noreferrer">{t('Abrir Mailpit')}</a>}
        </SettingsRow>
      ) : (
        <SettingsRow label={provider} description={status.from ?? undefined}>
          {editable && !editing && <Button variant="outline" size="sm" onClick={() => { setEditing(true); setSaved(false); }}>
            {t(configured ? 'Cambiar servicio' : 'Configurar correo')}
          </Button>}
        </SettingsRow>
      )}
      {status.state === 'environment' && <p className="settings-note">{t('El servidor utiliza las variables de entorno. Para cambiar el proveedor, actualiza .local/server.env y ejecuta make start.')}</p>}
      {status.state === 'development' && <p className="settings-note">{t('Para usar Resend o SMTP, inicia Amate Server con AMATE_MODE=production.')}</p>}
    </SettingsGroup>
    {saved && <p className="setup-feedback" role="status">{t('El servicio aceptó el mensaje de prueba. Revisa tu bandeja de entrada y la carpeta de spam.')}</p>}
    {editing && editable && <MailForm configured={configured} initialSmtp={status.provider === 'smtp'}
      sender={status.from ?? ''} recipient={recipient} onCancel={() => setEditing(false)}
      onSaved={() => {
        setEditing(false);
        setSaved(true);
        setStatus(undefined);
        refresh(n => n + 1);
      }} />}
  </>;
}

function MailForm({ configured, initialSmtp = false, sender, recipient, onSaved, onCancel }: {
  configured: boolean;
  initialSmtp?: boolean;
  sender?: string;
  recipient?: string;
  onSaved: () => void;
  onCancel?: () => void;
}) {
  const t = useT();
  const [smtp, setSmtp] = useState(initialSmtp);
  const [details, setDetails] = useState(false);
  const [port, setPort] = useState('587');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    if (!details) { setDetails(true); return; }
    const data = new FormData(event.currentTarget);
    const from = String(data.get('from')).trim();
    const connection = smtp ? {
      provider: 'smtp', from, host: String(data.get('host')).trim(), port: Number(port),
      secure: data.get('tls') === 'tls', user: data.get('user'), password: data.get('password'),
    } : { provider: 'resend', from, key: data.get('key') };
    setBusy(true);
    try {
      await request('/api/setup/mail', {
        method: 'POST',
        body: JSON.stringify({ code: data.get('code'), recipient: data.get('recipient'), connection }),
      });
      onSaved();
    } catch (cause) {
      if ((cause as { status?: number }).status === 403) {
        setDetails(false);
        setPort('587');
      }
      setError(cause instanceof Error ? cause.message : t('No se pudo conectar. Intenta de nuevo.'));
    } finally { setBusy(false); }
  }

  return <>
    {!onCancel && <>
      <div className="companion-progress">
        <span>{t('Amate Server · Configuración del correo')}</span>
        <span aria-hidden="true"><i /><i className={details ? 'current' : ''} /></span>
      </div>
      <h1 id="mail-heading">{details ? t('Prueba el envío') : configured ? t('Cambiar el servicio de correo') : t('Configura el correo')}</h1>
      <p className="companion-intro">{details
        ? t('Envía una prueba a tu correo. Amate guardará los datos cifrados cuando el servicio acepte el mensaje.')
        : t('Elige cómo enviará Amate las activaciones de cuenta, invitaciones, recuperaciones de contraseña y notificaciones de este servidor.')}</p>
    </>}
    <form className="setup-options" method="post" autoComplete="off" onSubmit={submit}>
      <fieldset disabled={busy} style={details ? { display: 'none' } : undefined}>
        <legend className="sr-only">{t('Servicio de correo')}</legend>
        <div className="setup-options-list">
          <label className="setup-option"><Mail size={20} aria-hidden="true" />
            <span>Resend<small>{t('Usa tu clave de API y un remitente verificado.')}</small></span>
            <input type="radio" name="provider" checked={!smtp} onChange={() => setSmtp(false)} />
          </label>
          <label className="setup-option"><Server size={20} aria-hidden="true" />
            <span>SMTP<small>{t('Conecta tu propio servidor de correo con TLS.')}</small></span>
            <input type="radio" name="provider" checked={smtp} onChange={() => setSmtp(true)} />
          </label>
        </div>
        <div className="setup-details">
          <label>{t('Código de configuración')}
            <input className="input" type="password" autoComplete="one-time-code" name="code" required maxLength={36} minLength={36} aria-describedby="mail-code-help" />
          </label>
          <p id="mail-code-help">{t('En la terminal del servidor, desde el monorepo, ejecuta')} <code>make mail-code</code>. {t('El código dura 10 minutos y solo se usa una vez.')}</p>
        </div>
      </fieldset>
      {details && <fieldset disabled={busy}>
        <legend className="sr-only">{smtp ? 'SMTP' : 'Resend'}</legend>
        <div className="setup-details">
          {smtp ? <>
            <label>{t('Servidor SMTP')}<input className="input" name="host" required placeholder="smtp.example.org" autoCapitalize="none" /></label>
            <div className="setup-columns">
              <label>{t('Cifrado')}<Select name="tls" defaultValue="starttls" disabled={busy} onValueChange={value => setPort(value === 'tls' ? '465' : '587')}>
                <SelectTrigger className="input" aria-label={t('Cifrado')}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="starttls">STARTTLS</SelectItem>
                  <SelectItem value="tls">TLS</SelectItem>
                </SelectContent>
              </Select></label>
              <label>{t('Puerto')}<input className="input" name="port" required type="number" min={1} max={65535} value={port} onChange={event => setPort(event.target.value)} /></label>
            </div>
            <label>{t('Usuario SMTP')}<input className="input" name="user" autoCapitalize="none" /></label>
            <label>{t('Contraseña SMTP')}<input className="input" type="password" name="password" autoComplete="new-password" /></label>
            <p>{t('Deja ambos campos vacíos solo si tu servidor admite envíos sin autenticación.')}</p>
          </> : <label>{t('Clave de API de Resend')}<input className="input" name="key" type="password" autoComplete="new-password" required placeholder="re_…" /></label>}
          <label>{t('Correo del remitente')}<input className="input" name="from" type="email" defaultValue={sender} required placeholder="amate@example.org" /></label>
          <label>{t('Destinatario de la prueba')}<input className="input" name="recipient" type="email" defaultValue={recipient} required /></label>
        </div>
      </fieldset>}
      {onCancel && details && <p className="setup-note">{t('El cambio se aplicará cuando el servicio acepte el correo de prueba.')}</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="setup-actions">
        {onCancel && <Button variant="outline" disabled={busy} onClick={onCancel}>{t('Cancelar')}</Button>}
        <Button type="submit" disabled={busy}>{busy ? t('Enviando prueba…') : details ? t('Enviar prueba y guardar') : t('Continuar')}</Button>
      </div>
      {details && <button className="setup-back" type="button" disabled={busy}
        onClick={() => { setDetails(false); setError(''); setPort('587'); }}>
        <ArrowLeft size={15} aria-hidden="true" />{t('Volver')}
      </button>}
    </form>
  </>;
}
