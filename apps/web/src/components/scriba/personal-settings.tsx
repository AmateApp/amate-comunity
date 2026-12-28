'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { KeyRound, Laptop, Unplug, WalletCards } from 'lucide-react';
import { useT } from '@/i18n/client';
import type { PersonalSettings } from '@/lib/scriba/personal-settings';
import type { ModelOption } from '@/lib/scriba/personal-models';
import type { Provider } from '@/lib/scriba/preferences';
import { Button } from '../ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { SettingsGroup, SettingsRow } from '../workspace/settings-fields';
import { request } from '../workspace/types';
import { ScribaSettings } from './settings';
import { CompanionNameField } from './companion-name-field';
import { checkLocalModel, installedModels } from './local-inference';
import './scriba.css';

const sources = [
  { id: 'ollama', title: 'Ollama', detail: 'Modelos locales en tu computadora o en Amate Server', icon: Laptop },
  { id: 'key', title: 'Mi clave de API', detail: 'OpenAI, Claude o Gemini', icon: KeyRound },
  { id: 'subscription', title: 'Mi suscripción', detail: 'ChatGPT, Claude o Gemini', icon: WalletCards },
] as const;
type Source = (typeof sources)[number]['id'] | 'workspace';
const brands = { openai: 'OpenAI', anthropic: 'Anthropic (Claude)', google: 'Google (Gemini)' };
const plans = { openai: 'ChatGPT', anthropic: 'Claude', google: 'Gemini' };
const keyLinks = {
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://platform.claude.com/settings/keys',
  google: 'https://aistudio.google.com/apikey',
};
const benefitLinks = {
  openai: 'https://developers.openai.com/api/docs/guides/chatgpt-api-credits',
  anthropic: 'https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan',
  google: 'https://developers.google.com/profile/help/benefits',
};
type Props = { workspace: string; notify: (s: string) => void; onComplete?: () => void };
type Active = PersonalSettings['active'];

export function PersonalScribaSettings({ workspace, notify, onComplete }: Props) {
  const t = useT();
  const [settings, setSettings] = useState<PersonalSettings>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [showDefault, setShowDefault] = useState(false);
  const [returnProvider] = useState<Provider | undefined>(() => {
    const value = onComplete && typeof window !== 'undefined' && new URL(window.location.href).searchParams.get('setupProvider');
    return value === 'openai' ? value : undefined;
  });
  useEffect(() => {
    if (!onComplete) return;
    const refresh = () => setReload(value => value + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [onComplete]);
  const url = '/api/workspaces/' + workspace + '/scriba';
  const settingsUrl = url + (onComplete ? '?personal&welcome' : '?personal');
  useEffect(() => {
    const ac = new AbortController();
    setError('');
    void request<PersonalSettings>(settingsUrl, { signal: ac.signal, cache: 'no-store' })
      .then((row) => {
        if (!ac.signal.aborted) setSettings(row);
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(e.message);
      });
    return () => ac.abort();
  }, [settingsUrl, reload]);
  useEffect(() => {
    const location = new URL(window.location.href);
    const result = location.searchParams.get('connection');
    if (!result) return;
    const messages: Record<string, string> = {
      connected: 'Conexión de Ambar guardada.',
      connected_revoke_pending: 'Configuración guardada. Revisa la conexión anterior en ChatGPT.',
      cancelled: 'Se canceló la conexión.',
      scriba_consent: 'La cuenta no autorizó el uso del modelo.',
      scriba_changed: 'Cambió la configuración de Ambar. Vuelve a cargarla.',
      scriba_catalog:
        'El proveedor rechazó la consulta de modelos. Revisa la credencial, el proyecto y sus permisos.',
    };
    notify(t(messages[result] ?? 'No se pudo conectar la cuenta con Ambar.'));
    location.searchParams.delete('connection');
    location.searchParams.delete('setupProvider');
    window.history.replaceState(window.history.state, '', location);
  }, [notify, t]);
  return (
    <div className="scriba-personal">
      {!onComplete && <CompanionNameField />}
      {!onComplete && <p className="settings-section-description">
        {t('Elige cómo se procesan tus conversaciones de Ambar en este espacio.')}
      </p>}
      {error && (
        <p className="form-error" role="alert">
          {error}{' '}
          <button className="text-link" onClick={() => setReload((v) => v + 1)}>
            {t('Reintentar')}
          </button>
        </p>
      )}
      {settings ? (
        <ConnectionForm
          key={`${settings.active.revision}-${settings.subscriptionsEnabled}`}
          workspace={workspace}
          notify={notify}
          url={url}
          settings={settings}
          onComplete={onComplete}
          returnProvider={settings.subscriptionsEnabled ? returnProvider : undefined}
          onSaved={(active) => setSettings({ ...settings, active })}
        />
      ) : (
        !error && <p role="status">{t('Cargando…')}</p>
      )}
      {!onComplete && settings?.admin && settings.native && (
        <details className="scriba-workspace-default" onToggle={(e) => setShowDefault(e.currentTarget.open)}>
          <summary>{t('Modelo predeterminado del espacio')}</summary>
          {showDefault && (
            <ScribaSettings
              workspace={workspace}
              notify={notify}
              onSaved={(workspaceModel) => setSettings({ ...settings, workspaceModel })}
            />
          )}
        </details>
      )}
    </div>
  );
}

function ConnectionForm({
  workspace,
  notify,
  url,
  settings,
  onSaved,
  onComplete,
  returnProvider,
}: Props & {
  url: string;
  settings: PersonalSettings;
  onSaved: (value: Active) => void;
  returnProvider?: Provider;
}) {
  const t = useT();
  const { active } = settings;
  const availableSources = sources.filter(({ id }) => id !== 'subscription' || settings.subscriptionsEnabled);
  const activeSource = availableSources.find(source => source.id === active.mode &&
    !(onComplete && source.id === 'subscription' && active.provider !== 'openai'));
  const localMode = settings.serverOllama && active.mode !== 'ollama' ? 'workspace' : 'ollama';
  const [mode, setMode] = useState<Source>(
    onComplete && returnProvider ? 'subscription' : activeSource?.id ?? localMode,
  );
  const [provider, setProvider] = useState<Provider>(returnProvider ?? active.provider ?? 'openai');
  const [model, setModel] = useState(activeSource ? active.model : '');
  const [key, setKey] = useState('');
  const [project, setProject] = useState(active.project ?? '');
  const [choices, setChoices] = useState<ModelOption[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [hostModel, setHostModel] = useState('');
  const [modelMessage, setModelMessage] = useState('');
  const pendingHostModel = mode === 'workspace' && settings.hostModels.includes(hostModel) &&
    (!settings.usingHostOllama || settings.workspaceModel !== 'ollama/' + hostModel);
  const same = mode === active.mode && provider === active.provider;
  const needsKey = mode === 'key' || (mode === 'subscription' && provider === 'anthropic');
  const needsOAuth = mode === 'subscription' && provider !== 'anthropic';
  const hasKey = same && active.hasCredential;
  const canSave = needsKey
    ? Boolean(key.trim() || hasKey)
    : !needsOAuth || (same && active.hasCredential && (provider !== 'google' || project === active.project));

  function choose(nextMode: Source, nextProvider: Provider) {
    setMode(nextMode);
    setProvider(nextProvider);
    setKey('');
    setChoices([]);
    setError('');
    setModelMessage('');
    setModel(nextMode === active.mode && (nextMode === 'ollama' || nextProvider === active.provider) ? active.model : '');
  }

  // Load the account-specific OAuth catalog after connecting. New API keys are sent only on explicit submit or lookup.
  useEffect(() => {
    if (!needsOAuth || !hasKey) return;
    const ac = new AbortController();
    void request<ModelOption[]>(url + '?models', {
      method: 'POST',
      body: JSON.stringify({ mode, provider }),
      signal: ac.signal,
    })
      .then((items) => {
        if (!ac.signal.aborted) setChoices(items);
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(e.message);
      });
    return () => ac.abort();
  }, [needsOAuth, hasKey, url, mode, provider]);

  async function listModels() {
    setLoading(true);
    setError('');
    setModelMessage('');
    try {
      const values =
        mode === 'ollama'
          ? await installedModels(AbortSignal.timeout(6000))
          : await request<ModelOption[]>(url + '?models', {
              method: 'POST',
              body: JSON.stringify({ mode, provider, key: key.trim() || undefined }),
            });
      setChoices(values);
      if (values.length && !values.some((m) => m.id === model)) setModel(values[0].id);
      if (!values.length) setModelMessage(t('No se encontraron modelos en esta conexión.'));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  async function connect() {
    setBusy(true);
    setError('');
    try {
      const data = await request<{ url: string }>('/api/scriba/oauth/' + provider, {
        method: 'POST',
        body: JSON.stringify({
          workspaceId: workspace,
          revision: active.revision,
          project: provider === 'google' ? project.trim() : undefined,
          ...(onComplete && { returnTo: window.location.pathname + window.location.search + window.location.hash }),
        }),
      });
      window.location.assign(data.url);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  async function persist(input: Record<string, unknown>) {
    setBusy(true);
    setError('');
    try {
      if (input.mode === 'ollama') await checkLocalModel(String(input.model), AbortSignal.timeout(10000));
      const saved = await request<Active & { revocationPending: boolean }>(url + (onComplete ? '?personal&welcome' : '?personal'), {
        method: 'PATCH',
        body: JSON.stringify({ ...input, revision: active.revision }),
      });
      setKey('');
      onSaved(saved);
      notify(
        t(
          saved.revocationPending
            ? 'Configuración guardada. Revisa la conexión anterior en ChatGPT.'
            : 'Configuración de Ambar guardada.',
        ),
      );
      onComplete?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (mode === 'workspace') return void persist({ mode });
    if (canSave && model.trim())
      void persist({
        mode,
        model: model.trim(),
        ...(needsKey || needsOAuth ? { provider, key: key.trim() || undefined } : {}),
      });
  }
  const usingDefault = active.mode === 'workspace' && settings.native;
  const connection = activeSource
    ? [t(activeSource.title), active.mode === 'workspace' && settings.workspaceModel, active.provider && (active.mode === 'subscription' ? plans : brands)[active.provider], active.model].filter(Boolean).join(' · ')
    : usingDefault ? t('Modelo del espacio') + ' · ' + settings.workspaceModel : t('Sin conexión personal');
  const connectionDetail = active.mode === 'off' && active.hasCredential
    ? t('Esta instalación aún no admite esa conexión.')
    : active.accountLabel || undefined;
  return (
    <form className="scriba-connection-form" onSubmit={submit}>
      {!onComplete && <SettingsGroup title={t('Conexión actual')}>
        <SettingsRow label={connection} description={connectionDetail}>
          {(activeSource || usingDefault || active.hasCredential) && <Button variant="outline" size="sm" disabled={busy || loading} onClick={() => void persist({ mode: 'off' })}>
            <Unplug size={14} aria-hidden="true" />{t('Desconectar')}
          </Button>}
        </SettingsRow>
        {active.mode === 'subscription' && active.provider === 'openai' && (
          <a className="scriba-usage-link" href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">{t('Gestionar consumo en ChatGPT')}</a>
        )}
        {active.mode !== 'workspace' && settings.native && !settings.serverOllama && (
          <SettingsRow label={t('Modelo del espacio')} description={settings.workspaceModel}>
            <Button variant="outline" size="sm" disabled={busy || loading} onClick={() => void persist({ mode: 'workspace' })}>
              {t('Usar el modelo del espacio')}
            </Button>
          </SettingsRow>
        )}
      </SettingsGroup>}
      <fieldset disabled={busy || loading}>
        <legend>{t('Fuente del modelo')}</legend>
        <div className="settings-card">
          {availableSources.map((source) => (
            <label key={source.id} className="scriba-source">
              <source.icon size={18} aria-hidden="true" />
              <span>
                <strong>{t(source.id === 'subscription' && onComplete ? 'Mi suscripción de ChatGPT' : source.title)}</strong>
                <small>{t(source.id === 'subscription' && onComplete ? 'Autoriza el acceso con tu cuenta de OpenAI' :
                  source.id === 'ollama' && !settings.serverOllama ? 'Modelos de mi computadora' : source.detail)}</small>
              </span>
              <input
                type="radio"
                name="scriba-source"
                value={source.id}
                checked={mode === source.id || (source.id === 'ollama' && mode === 'workspace')}
                onChange={() => choose(source.id === 'ollama' ? localMode : source.id,
                  onComplete && source.id === 'subscription' ? 'openai' : provider)}
              />
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset disabled={busy || loading} className="settings-card scriba-provider-fields">
        <legend>{t('Configuración de la conexión')}</legend>
        {settings.serverOllama && (mode === 'workspace' || mode === 'ollama') && (
          <label className="scriba-field">{t('Dónde se ejecuta Ollama')}
            <Select value={mode} disabled={busy || loading} onValueChange={value => choose(value as Source, provider)}>
              <SelectTrigger className="input" aria-label={t('Dónde se ejecuta Ollama')}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="workspace">Amate Server · {settings.workspaceModel.replace(/^ollama\//, '')}</SelectItem>
                <SelectItem value="ollama">{t('En esta computadora')}</SelectItem>
              </SelectContent>
            </Select>
          </label>
        )}
        {mode === 'workspace' && onComplete && settings.hostModels.length > 0 && (
          <details>
            <summary>{t('Modelos de Ollama detectados en el servidor')}</summary>
            <label className="scriba-field">{t('Modelo para la configuración del servidor')}
              <select className="input" value={hostModel} onChange={event => setHostModel(event.target.value)}>
                <option value="">{t('Elige un modelo')}</option>
                {settings.hostModels.map(name => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            {pendingHostModel && <>
              <p>{t('Actualiza estas líneas en .local/server.env y repite el comando de inicio o conexión. Después vuelve para probar el modelo.')}</p>
              <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{`OLLAMA_BASE_URL=http://host.docker.internal:11434/v1\nOLLAMA_MODEL=${hostModel}`}</pre>
            </>}
          </details>
        )}
        {mode === 'workspace' && onComplete && !pendingHostModel && <p>{t('Al continuar, Amate probará el modelo activo del servidor con un mensaje de prueba.')}</p>}
        {mode === 'workspace' && !pendingHostModel && !settings.usingHostOllama && <p>{t('Si el servidor aún no tiene el modelo, ejecuta make ai para instalarlo.')}</p>}
        {(mode === 'key' || (!onComplete && (needsKey || needsOAuth))) && (
          <SettingsRow label={t('Proveedor')} htmlFor="scriba-provider">
            <Select value={provider} disabled={busy || loading} onValueChange={value => choose(mode, value as Provider)}>
              <SelectTrigger className="input" id="scriba-provider"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.keys(brands) as Provider[]).map(p => (
                  <SelectItem key={p} value={p}>{(mode === 'subscription' ? plans : brands)[p]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRow>
        )}
        {mode === 'subscription' && provider === 'anthropic' && (
          <p>
            {t(
              'Claude Max, Ultra y Team incluyen créditos de API. Usa una clave de la organización de Claude Console vinculada a tu plan. Anthropic puede cobrar el excedente.',
            )}{' '}
            <a href={benefitLinks.anthropic} target="_blank" rel="noreferrer">
              {t('Ver condiciones de Claude')}
            </a>
          </p>
        )}
        {needsKey && (
          <div className="scriba-field">
            <label htmlFor="scriba-api-key">{t('Clave de API')}</label>
            <input
              id="scriba-api-key"
              type="password"
              className="input"
              value={key}
              autoComplete="new-password"
              spellCheck={false}
              maxLength={2048}
              placeholder={hasKey ? t('Clave guardada. Escribe otra para reemplazarla.') : ''}
              required={!hasKey}
              onChange={(e) => {
                setKey(e.target.value);
                setChoices([]);
              }}
            />
            <small>
              <a href={keyLinks[provider]} target="_blank" rel="noreferrer">
                {t('Obtener una clave del proveedor')}
              </a>
            </small>
          </div>
        )}
        {needsOAuth && provider === 'openai' && (
          <p>
            {settings.oauth.openai
              ? t('Autoriza a Ambar a usar tu plan. Puedes gestionar su límite desde ChatGPT.')
              : t(
                  'La conexión con ChatGPT requiere una instalación local o la habilitación de OpenAI para esta instancia alojada.',
                )}
          </p>
        )}
        {!onComplete && settings.subscriptionsEnabled && provider === 'openai' && (needsKey || (needsOAuth && !settings.oauth.openai)) && (
          <p>
            {t(
              'Si tienes ChatGPT Pro o Business y ya activaste los créditos de API de tu plan, usa una clave de la organización vinculada. OpenAI consume esos créditos primero.',
            )}{' '}
            <a href={benefitLinks.openai} target="_blank" rel="noreferrer">
              {t('Cómo activar los créditos de ChatGPT')}
            </a>
          </p>
        )}
        {needsOAuth && provider === 'google' && (
          <>
            <p>
              {t(
                'Gemini usa la API de tu proyecto de Google Cloud. Activa los créditos de tu plan Google AI si eres elegible. Google puede cobrar el excedente.',
              )}{' '}
              <a href={benefitLinks.google} target="_blank" rel="noreferrer">
                {t('Ver condiciones de Google')}
              </a>
            </p>
            {settings.oauth.google ? (
              <label className="scriba-field">
                {t('ID del proyecto de Google Cloud')}
                <input
                  className="input"
                  value={project}
                  onChange={(e) => setProject(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            ) : (
              <p>{t('El acceso con Google aún no está configurado en esta instalación.')}</p>
            )}
          </>
        )}
        {needsOAuth && (
          <div className="scriba-actions">
            {settings.oauth[provider] && (
              <Button
                variant="outline"
                disabled={provider === 'google' && !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)}
                onClick={() => void connect()}
              >
                {provider === 'openai' ? t('Continuar con ChatGPT') : t('Continuar con Google')}
              </Button>
            )}
            {!settings.oauth[provider] && (
              <Button variant="outline" onClick={() => choose('key', provider)}>
                {t('Usar una clave de API')}
              </Button>
            )}
          </div>
        )}
        {mode === 'ollama' && (
          <p>
            {t(
              'Abre Ollama en esta computadora e instala un modelo con herramientas. Permite el acceso desde este navegador con',
            )}{' '}
            <code>OLLAMA_ORIGINS={typeof window === 'undefined' ? '' : window.location.origin}</code>.{' '}
            <a
              href="https://docs.ollama.com/faq#how-can-i-allow-additional-web-origins-to-access-ollama"
              target="_blank"
              rel="noreferrer"
            >
              {t('Configurar Ollama')}
            </a>
          </p>
        )}
        {(needsKey || mode === 'ollama' || (needsOAuth && hasKey)) && (
          <div className="scriba-model-field">
            <label className="scriba-field">
              {t('Modelo')}
              {choices.length ? (
                <Select value={model} disabled={busy || loading} onValueChange={setModel}>
                  <SelectTrigger className="input" aria-label={t('Modelo')}><SelectValue placeholder={t('Elige un modelo')} /></SelectTrigger>
                  <SelectContent>
                    {model && !choices.some(m => m.id === model) && <SelectItem value={model}>{model}</SelectItem>}
                    {choices.map(m => <SelectItem value={m.id} key={m.id}>{m.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              ) : (
                <input
                  className="input"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder={t('Identificador del modelo')}
                  spellCheck={false}
                  maxLength={180}
                  required
                />
              )}
            </label>
            <Button
              variant="outline"
              disabled={needsKey && !key.trim() && !hasKey}
              onClick={() => void listModels()}
            >
              {loading ? t('Cargando modelos…') : t('Consultar modelos')}
            </Button>
          </div>
        )}
        {modelMessage && <p role="status">{modelMessage}</p>}
      </fieldset>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {(!needsOAuth || hasKey) && (
        <Button type="submit" disabled={busy || loading || pendingHostModel || (mode !== 'workspace' && !model.trim()) || !canSave}>
          {t(busy ? 'Guardando…' : onComplete ? 'Continuar' : 'Guardar configuración')}
        </Button>
      )}
      {onComplete && !active.hasCredential && <Button variant="ghost" className="setup-skip" disabled={busy || loading}
        onClick={() => void persist({ mode: 'off' })}>{t('Continuar sin IA por ahora')}</Button>}
    </form>
  );
}
