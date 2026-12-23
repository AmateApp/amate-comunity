"use client";


import { useT } from "@/i18n/client";
import { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, Plug, ShieldCheck } from "lucide-react";
import { ConnectCommand } from '../scriba/connect-setup';
import { useCompanionProfile } from '../scriba/companion-entry';
import { useCommunity } from '../community';
import { Button } from "@/components/ui/button";

const clients = [
  { id: "claude", name: "Claude Code", docs: "https://code.claude.com/docs/en/mcp" },
  { id: "codex", name: "Codex", docs: "https://developers.openai.com/codex/mcp/" },
  { id: "opencode", name: "OpenCode", docs: "https://opencode.ai/docs/mcp-servers/" },
] as const;

type ClientId = (typeof clients)[number]["id"];
type Notify = (message: string, error?: boolean) => void;

function CopyBlock({ label, value, notify }: { label: string; value: string; notify: Notify }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      notify(t("No se pudo copiar. Selecciona y copia el texto manualmente."), true);
    }
  }

  return <div className="mcp-copy-block">
    <div className="mcp-copy-heading"><span>{label}</span><Button size="sm" variant="ghost" disabled={!value} onClick={() => void copy()} aria-label={t("Copiar {{value0}}", { value0: label })}>
      {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}<span aria-live="polite">{copied ? t("Copiado") : t("Copiar")}</span>
    </Button></div>
    <pre tabIndex={0} aria-label={label}><code>{value || t("Cargando…")}</code></pre>
  </div>;
}

export function McpSetup({ notify, connected }: { notify: Notify; connected: string }) {
  const t = useT();
  const community = useCommunity();
  const choice = useCompanionProfile().profile.setup?.connect;
  const [clientId, setClientId] = useState<ClientId>("claude");
  const [mcpUrl, setMcpUrl] = useState("");
  useEffect(() => { setMcpUrl(new URL("/mcp", window.location.origin).toString()); }, []);
  const instructions = mcpUrl && t("Conecta Amate como servidor MCP remoto en {{url}}. Reutiliza la conexión si ya existe. Configura tu cliente y abre la autorización OAuth en mi navegador para que yo elija los espacios. Si necesitas que haga algún paso, guíame. Actualiza tools/list y comprueba con whoami qué espacios puedes leer. Dime si recibes avisos automáticos y cómo activarlos si faltan.", { url: mcpUrl });
  const client = clients.find((item) => item.id === clientId)!;
  const configuration = mcpUrl ? clientId === "opencode"
    ? JSON.stringify({ $schema: "https://opencode.ai/config.json", mcp: { amate: { type: "remote", url: mcpUrl, enabled: true } } }, null, 2)
    : clientId === "codex"
      ? `codex mcp add amate --url ${mcpUrl}\ncodex mcp login amate`
      : `claude mcp add --transport http --scope user amate ${mcpUrl}`
    : "";

  return <section className="mcp-setup" aria-labelledby="mcp-title">
    <div className="mcp-intro"><span className="mcp-symbol"><Plug size={20} aria-hidden="true" /></span><div>
      <h3 id="mcp-title">{community ? t("Amate Connect") : t("Conecta tus propios agentes")}</h3>
      <p>{community
        ? t("En Dots, Duet, Muse u otro cliente compatible, elige MCP por HTTP y autorización OAuth.")
        : t("Copia este mensaje en tu agente. Te guiará para autorizar el acceso desde el navegador.")}</p>
    </div></div>
    {community && <>
      <p>{community.provider === 'local'
        ? t("Usa esta URL en la computadora de Amate Server. Para conectar desde otro equipo, activa Amate Connect en el servidor.")
        : community.provider === 'tailscale'
          ? t("El agente y el navegador deben tener acceso a la red privada de Tailscale.")
          : t("Comparte esta URL HTTPS con tu agente. Inicia sesión en Amate y autoriza solo los espacios que necesita.")}</p>
      {community.provider === 'local' && choice && choice.provider !== 'local' && <>
        <p>{t("Para activar el acceso remoto, ejecuta este comando en Amate Server.")}</p>
        <ConnectCommand choice={choice} />
      </>}
      <CopyBlock label={t("URL del servidor MCP")} value={mcpUrl} notify={notify} />
    </>}
    <CopyBlock label={t("Instrucciones para tu agente")} value={instructions} notify={notify} />
    <p role="status" className="mcp-return">{connected
      ? t("Conexión con {{name}} confirmada. Revisa sus permisos en Tus agentes.", { name: connected })
      : t("Al terminar, abre Tus agentes para comprobar la conexión.")}</p>
    <details className="mcp-manual">
      <summary>{t("Configurar MCP manualmente")}</summary>
      {!community && <CopyBlock label={t("URL del servidor MCP")} value={mcpUrl} notify={notify} />}
    <fieldset className="mcp-clients">
      <legend>{t("Elige tu asistente")}</legend>
      <div className="mcp-client-options">{clients.map((item) => <label className="mcp-client-option" key={item.id}>
        <input className="sr-only" type="radio" name="mcp-client" value={item.id} checked={clientId === item.id} onChange={() => setClientId(item.id)} />
        <span>{item.name}</span>
      </label>)}</div>
    </fieldset>
    <ol className="mcp-steps">
      <li><h4>{clientId === "opencode" ? t("Añade la configuración") : t("Agrega Amate desde la terminal")}</h4>
        <p>{clientId === "opencode" ? <>{t("Crea")} <code>{t("opencode.json")}</code> {t("en tu proyecto con este contenido. Si ya existe, añade")} <code>amate</code> {t("a su sección")} <code>{t("mcp")}</code> {t("conservando las demás opciones.")}</>
          : clientId === "codex" ? t("Con Codex instalado, ejecuta estos comandos. El segundo inicia la autorización en el navegador.")
            : t("Con Claude Code instalado, ejecuta este comando. Amate quedará disponible en todos tus proyectos.")}</p>
        <CopyBlock key={clientId} label={clientId === "opencode" ? "opencode.json" : t("Comandos de instalación")} value={configuration} notify={notify} />
      </li>
      <li><h4>{t("Autoriza tu cuenta de Amate")}</h4>
        {clientId === "claude" && <p>{t("Abre Claude Code, escribe")} <code>{t("/mcp")}</code>{t(", selecciona")} <code>amate</code> {t("y elige la opción para autenticarte.")}</p>}
        {clientId === "opencode" && <><p>{t("Desde la carpeta del proyecto, ejecuta:")}</p><CopyBlock label={t("Comando de autorización")} value="opencode mcp auth amate" notify={notify} /></>}
        <p>{t("En el navegador, inicia sesión en Amate si hace falta, elige los espacios que quieres compartir y pulsa")} <strong>{t("Autorizar")}</strong>{t(". Necesitas al menos un espacio para conectar.")}</p>
      </li>
      <li><h4>{t("Prueba la conexión")}</h4><p>{t("Vuelve a tu asistente y pídele:")}</p>
        <CopyBlock label={t("Mensaje de prueba")} value={t("Usa el MCP de Amate para mostrar mis espacios y listar sus documentos.")} notify={notify} />
      </li>
    </ol>
    <a className="mcp-docs-link" href={client.docs} target="_blank" rel="noopener noreferrer">{t("Guía oficial de")} {client.name}<ExternalLink size={12} aria-hidden="true" /></a>
    </details>
    <div className="mcp-permissions"><ShieldCheck size={17} aria-hidden="true" /><p>{t("Tú eliges los espacios y los permisos. Las credenciales se introducen en el navegador.")}</p></div>
  </section>;
}
