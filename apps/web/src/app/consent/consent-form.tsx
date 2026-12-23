'use client';

import { useT } from "@/i18n/client";
import { useEffect, useRef, useState } from 'react';
import { BrandWordmark } from '@/components/brand-mark';

type ConsentWorkspace = { id: string; name: string };
export function ConsentForm({oauthQuery,clientId,scopes,requestedClaims,workspaces}:{oauthQuery:string;clientId:string;scopes:string[];requestedClaims:string[];workspaces:ConsentWorkspace[]}) {
  const t = useT();
  const [handoff,setHandoff] = useState<{url:string;code:string}|null>(null);
  const [connection,setConnection] = useState<'waiting'|'connected'|'unconfirmed'>('waiting');
  const [needsDelivery,setNeedsDelivery] = useState(false);
  const callbackWindow = useRef<Window|null>(null);
  const [selected,setSelected] = useState<string[]>([]);
  const canAuthorize = selected.length > 0;
  // Keep the server-rendered controls inert until React owns their selection state.
  const [hydrated,setHydrated] = useState(false);
  const [error,setError] = useState(''); const [busy,setBusy] = useState(false);
  useEffect(()=>setHydrated(true),[]);
  useEffect(() => {
    if (!handoff) return;
    const controller = new AbortController();
    const deadline = Date.now() + 60000;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const response = await fetch('/api/oauth/connection', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ oauthQuery, code: handoff!.code }), signal: controller.signal });
        const result = await response.json();
        if (controller.signal.aborted) return;
        if (response.ok && result.connected) { setConnection('connected'); return; }
      } catch { if (controller.signal.aborted) return; }
      if (Date.now() >= deadline) { setConnection('unconfirmed'); return; }
      timer = setTimeout(() => void check(), 2000);
    }
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [handoff, oauthQuery]);
  async function respond(accept:boolean) {
    if (!hydrated || busy || (accept && !canAuthorize)) return;
    setBusy(true); setError('');
    // Open during the click, before awaiting the server, to avoid popup blockers.
    // Only native loopback callbacks need a separate tab; web clients keep redirects.
    const redirect = new URLSearchParams(oauthQuery).get('redirect_uri');
    const native = accept && redirect && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(redirect).hostname);
    if (native) {
      callbackWindow.current = window.open('about:blank', '_blank');
      if (callbackWindow.current) callbackWindow.current.opener = null;
    }
    try {
      const response = await fetch('/api/oauth/consent',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({oauthQuery,accept,workspaceIds:selected})});
      const result = await response.json();
      if (!response.ok || !result.url) throw new Error(result.error || t("No se pudo autorizar."));
      if (native) {
        const code = new URL(result.url).searchParams.get('code');
        if (!code) throw new Error(t("No se recibió el código de autorización."));
        setNeedsDelivery(!callbackWindow.current);
        setHandoff({ url: result.url, code });
        if (callbackWindow.current) callbackWindow.current.location.replace(result.url);
      } else window.location.assign(result.url);
    } catch(error) {callbackWindow.current?.close();setError(error instanceof Error?error.message:t("No se pudo conectar."));setBusy(false);}
  }
  const labels:Record<string,string> = {'documents:read':t("Buscar y leer documentos"),'documents:write':t("Crear, editar y mover documentos"),'documents:delete':t("Eliminar documentos"),openid:t("Identificar tu cuenta"),profile:t("Leer tu nombre"),email:t("Leer tu correo"),offline_access:t("Conservar el acceso hasta que lo revoques")};
  if (handoff) return <main className="consent-result">
    <p className="consent-brand"><BrandWordmark /></p>
    <div className={`consent-status-icon ${connection === 'connected' ? 'is-connected' : ''}`} aria-hidden="true">{connection === 'connected' ? '✓' : '↗'}</div>
    <div role="status" aria-live="polite">
      <h1>{connection === 'connected' ? t("Tu asistente ya está conectado") : connection === 'unconfirmed' ? t("Aún no pudimos confirmar la conexión") : t("Comprobando la conexión…")}</h1>
      <p>{connection === 'connected' ? t("La autorización se completó. Ya puedes cerrar esta página y volver a tu asistente.") : connection === 'unconfirmed' ? t("El asistente todavía no ha completado la autorización. Vuelve a su terminal y comprueba que el proceso de conexión siga abierto. Si terminó, inicia la conexión de nuevo.") : t("Has autorizado el acceso. Estamos esperando que tu asistente lo confirme. Mantén abierto el proceso de conexión en la terminal.")}</p>
    </div>
    {connection !== 'connected' && <>
      <p className="consent-help">{t("La pestaña con dirección local (127.0.0.1 o localhost) entrega la autorización a tu asistente en este equipo. Si muestra un error, el proceso local puede haber terminado o estar en otro dispositivo.")}</p>
      <p>{t("Si el proceso terminó, vuelve a ejecutar la conexión desde tu asistente para obtener una autorización nueva.")}</p>
      {needsDelivery && <a className="button button-outline" href={handoff.url} target="_blank" rel="noreferrer" onClick={() => setNeedsDelivery(false)}>{t("Continuar en el asistente")}</a>}
    </>}
    <a className="consent-return" href="/app">{t("Volver a Amate")}</a>
  </main>;
  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-6 py-12">
      <p className="mb-8"><BrandWordmark /></p>
        <h1 className="text-2xl font-semibold">{t("Autorizar acceso")}</h1>
        <p className="mt-3 break-all text-sm text-muted-foreground">{t("La aplicación")} <strong>{clientId}</strong> {t("solicita:")}</p>
        {scopes.length > 0 && <ul className="my-5 list-inside list-disc text-sm">
          {scopes.map(scope => <li key={scope}>{labels[scope] || scope}</li>)}
        </ul>}
        {requestedClaims.length > 0 && <p className="mb-4 text-sm text-muted-foreground">{t("Atributos solicitados:")} {requestedClaims.join(', ')}</p>}
        <fieldset disabled={!hydrated || busy} className="space-y-3 rounded-lg border p-4">
          <legend className="px-1 text-sm font-medium">{t("Espacios permitidos")}</legend>
          {workspaces.length ? workspaces.map(workspace => <div key={workspace.id}>
            <label className="flex items-center gap-3 text-sm">
              <input type="checkbox" checked={selected.includes(workspace.id)} onChange={event => {
                  const checked = event.currentTarget.checked;
                  setSelected(current => checked ? [...current, workspace.id] : current.filter(id => id !== workspace.id));
                }} />
              {workspace.name}
            </label>
          </div>) : <p className="text-sm text-muted-foreground">{t("Necesitas acceso a un espacio de Amate para conectar este asistente.")}</p>}
        </fieldset>
        <p className="my-4 text-xs text-muted-foreground">{t("El agente tendrá tus permisos actuales únicamente en los espacios seleccionados.")}</p>
      {error && <p role="alert" className="mb-4 text-sm text-error">{error}</p>}
      <div className="flex gap-3">
        <button disabled={!hydrated || busy} onClick={() => respond(false)} className="rounded-md border px-5 py-2">{t("Denegar")}</button>
        <button disabled={!hydrated || busy || !canAuthorize} onClick={() => respond(true)} className="rounded-md bg-primary px-5 py-2 font-medium text-primary-foreground disabled:opacity-50">{busy ? t("Un momento…") : t("Autorizar")}</button>
      </div>
    </main>
  );
}
