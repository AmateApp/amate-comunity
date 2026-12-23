"use client";

import { appLanguages, useAppLanguage, useT } from "@/i18n/client";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { AlertTriangle } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import dynamic from "next/dynamic";
import { request, type Workspace } from "./types";
import { FormatSettings } from './format-settings';
import { BrandingSettings } from "./branding-settings";
import type { WorkspaceBranding } from "@/lib/workspace-branding";
import { WorkspaceTaskSettings } from '../tasks/task-settings';
import { NotificationSettings } from './notification-center';
import { AccountMfaSettings } from './account-mfa-settings';
import { PixelAvatarSetting } from './pixel-avatar';
import { ThemeChoices } from '../theme-toggle';
import { SettingsGroup, SettingsRow } from './settings-fields';
import type { SettingsSection } from './settings-navigation';
import { useCommunity } from '../community';
import { isLocalIdentity } from '@/lib/local-identity';
import { InvitationSettings } from './share-access';
import { CommunityUsage, useAccountImpact } from './community-usage';
import './settings.css';

const CommunityPublish = dynamic(() => import('../publication/community-publish').then(module => module.CommunityPublish));
const Agents = dynamic(() => import("../agents/agents").then(module => module.Agents));
const StorageSettings = dynamic(() => import("../scriba/storage-setup").then(module => module.StorageSettings));
const DatabaseSetup = dynamic(() => import('../scriba/database-setup').then(module => module.DatabaseSetup));
const ConnectSettings = dynamic(() => import("../scriba/connect-setup").then(module => module.ConnectSettings));
const MailSettings = dynamic(() => import("../scriba/mail-setup").then(module => module.MailSettings));
const PersonalScribaSettings = dynamic(() => import("../scriba/personal-settings").then(module => module.PersonalScribaSettings));
type DangerAction = "leave" | "workspace" | "account";
type MutationResult = { success: true; warning?: string };
type Notify = (message: string, error?: boolean) => void;

function AppLanguageSetting() {
  const t = useT();
  const { locale, select } = useAppLanguage();
  return <SettingsRow label={t('Idioma de la aplicación')} htmlFor="app-language" description={t('Elige el idioma de los menús y los controles de Amate.')}>
    <Select value={locale} onValueChange={select}>
      <SelectTrigger id="app-language" aria-describedby="app-language-help">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {appLanguages.map(([value, label]) => <SelectItem key={value} value={value} lang={value}>{label}</SelectItem>)}
      </SelectContent>
    </Select>
  </SettingsRow>;
}

export function SettingsPage({ selected, loadingSelection, account, workspace, workspaceLoading, admin, onCustomize, notify, onWorkspaceRemoved, onAccountDeleted, onBrandingSaved }: {
  selected: SettingsSection;
  loadingSelection: boolean;
  account: { id: string; name: string; email: string; image?: string | null; pixelAvatar?: string | null };
  admin: boolean;
  onCustomize?: (trigger: HTMLButtonElement) => void;
  workspace?: Workspace;
  workspaceLoading: boolean;
  onBrandingSaved: (value: { branding: WorkspaceBranding | null; brandingRevision: number }) => void;
  notify: Notify;
  onWorkspaceRemoved: (workspaceId: string, action: "leave" | "workspace", warning?: string) => void;
  onAccountDeleted: (warning?: string) => Promise<void>;
}) {
  const t = useT();
  const tab = selected.id;
  const community = useCommunity();
  const { data: impact, error: impactError, reload } = useAccountImpact(!!community && tab === 'danger');
  const membership = impact?.spaces.find(space => space.id === workspace?.id);
  const lastAdmin = admin && membership?.otherAdmins === 0;
  const blocked = impact?.spaces.filter(space => space.others > 0 && !space.otherAdmins) ?? [];
  const removed = impact?.spaces.filter(space => !space.others) ?? [];
  const accountWarning = impact?.lastRemoteAccount
    ? t('Activa otra cuenta antes de eliminar la última cuenta de un servidor con acceso por invitación.')
    : blocked.length ? t('Antes de eliminar tu cuenta, designa otro administrador en {{spaces}}.', { spaces: blocked.map(s => s.name).join(', ') })
      : '';
  const accountSummary = community ? t('Se eliminarán tu cuenta de este servidor, sus sesiones y sus autorizaciones. La instalación y los espacios con otros miembros se conservan.')
    + (removed.length ? ' ' + t('También se eliminarán estos espacios y su contenido, incluidas las páginas que hayas compartido por enlace o invitación.') : '') : '';
  useLayoutEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' }); }, [tab]);
  useEffect(() => {
    document.title = loadingSelection ? t("Configuración · Amate") : t(selected.label) + " · " + t("Configuración · Amate");
  }, [selected.label, loadingSelection, t]);
  const { name, email } = account;
  const [accountName, setAccountName] = useState(name);
  const [newName, setNewName] = useState(name);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [action, setAction] = useState<DangerAction | null>(null);
  const actionTrigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { setAccountName(name); setNewName(name); }, [name]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !newName.trim()) return;
    setBusy(true); setError("");
    try {
      const savedName = newName.trim();
      const result = await authClient.updateUser({ name: savedName });
      if (result.error) throw new Error(result.error.message || t("No se pudo actualizar tu nombre."));
      setAccountName(savedName); setNewName(savedName);
      if (newPassword) {
        const changed = await authClient.changePassword({ currentPassword, newPassword, revokeOtherSessions: true });
        if (changed.error) throw new Error(changed.error.message || t("No se pudo cambiar la contraseña."));
      }
      setCurrentPassword(""); setNewPassword("");
      notify(t("Tu cuenta se ha actualizado."));
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }

  function ask(action: DangerAction, trigger: HTMLButtonElement) {
    actionTrigger.current = trigger;
    setAction(action);
  }

  return <div className="settings-page">
    {loadingSelection ? <p className="settings-content" role="status">{t('Cargando espacio de trabajo…')}</p> :
      <section key={tab} id="settings-panel" className="settings-content" data-section={tab === 'plan' && community ? 'usage' : tab} role="tabpanel" aria-labelledby="settings-title" tabIndex={0}>
        <h1 id="settings-title">{t(selected.label)}</h1>
        {tab === 'preferences' && <>
          <SettingsGroup title={t('General')}>
            <AppLanguageSetting />
            {workspace && <SettingsRow label={t('Barra lateral')} description={t('Elige los accesos que aparecen en la navegación de este espacio.')}>
              <Button size="sm" variant="outline" disabled={!onCustomize} onClick={event => onCustomize?.(event.currentTarget)}>{t('Personalizar')}</Button>
            </SettingsRow>}
          </SettingsGroup>
        </>}
        {tab === 'appearance' && <ThemeChoices />}
        {tab === 'profile' && <>
          <form onSubmit={save}>
            <SettingsGroup title={t('Datos de la cuenta')}>
              <PixelAvatarSetting account={account} notify={notify} />
              <SettingsRow label={t('Tu nombre')} htmlFor="account-name" description={t('Así te ven las personas con las que colaboras.')}>
                <input id="account-name" className="input" aria-describedby="account-name-help" value={newName} onChange={event => setNewName(event.target.value)}
                  maxLength={100} required autoComplete="name" />
              </SettingsRow>
              <SettingsRow label={t(isLocalIdentity(email) ? 'Usuario local' : 'Correo electrónico')}><span className="settings-value">{isLocalIdentity(email) ? email.split('@')[0] : email}</span></SettingsRow>
            </SettingsGroup>
            <SettingsGroup title={t('Cambiar contraseña')}>
              <SettingsRow label={t('Contraseña actual')} htmlFor="current-password">
                <input id="current-password" className="input" type="password" autoComplete="current-password" value={currentPassword}
                  onChange={event => setCurrentPassword(event.target.value)} required={Boolean(newPassword)} />
              </SettingsRow>
              <SettingsRow label={t('Nueva contraseña')} htmlFor="new-password" description={t('Mínimo 12 caracteres. Al cambiarla, se cerrarán tus otras sesiones.')}>
                <input id="new-password" className="input" type="password" autoComplete="new-password" value={newPassword}
                  aria-describedby="new-password-help" onChange={event => setNewPassword(event.target.value)} minLength={12} maxLength={128} />
              </SettingsRow>
            </SettingsGroup>
            {error && <p className="form-error" role="alert">{t(error)}</p>}
            <div className="settings-save"><Button size="sm" type="submit" disabled={busy || !newName.trim() || (newName.trim() === accountName && !newPassword)}>
              {t(busy ? 'Guardando…' : 'Guardar cambios')}
            </Button></div>
          </form>
          <AccountMfaSettings />
        </>}
        {tab === 'notifications' && <NotificationSettings />}
        {tab === 'agents' && workspace && <Agents key={workspace.id} workspace={workspace.id} member={workspace.access !== 'shared'} notify={notify} />}
        {tab === 'scriba' && workspace && <PersonalScribaSettings key={workspace.id} workspace={workspace.id} notify={notify} />}
        {tab === 'tasks' && workspace && <WorkspaceTaskSettings key={workspace.id} workspaceId={workspace.id} />}
        {tab === 'formats' && workspace && <FormatSettings editable={admin} />}
        {tab === 'branding' && (workspaceLoading ? <p role="status">{t('Cargando espacio de trabajo…')}</p> :
          !workspace?.brandingAvailable ? null :
          workspace ? <BrandingSettings key={workspace.id} workspace={workspace} onSaved={onBrandingSaved} notify={notify} /> :
          <p>{t('No formas parte de ningún espacio de trabajo.')}</p>)}
        {tab === 'plan' && workspace && community && <CommunityUsage key={workspace.id} workspace={workspace.id} />}
        {tab === 'storage' && workspace && <StorageSettings key={workspace.id} workspace={workspace.id} name={workspace.name} />}
        {tab === 'publish' && community && admin && workspace && <CommunityPublish settings key={workspace.id} workspaceId={workspace.id} />}
        {tab === 'invitations' && community && admin && workspace && <SettingsGroup title={workspace.name}>
          <InvitationSettings key={workspace.id} workspace={workspace} user={account} notify={notify} />
        </SettingsGroup>}
        {tab === 'database' && admin && <SettingsGroup title={t('Base de datos')}><DatabaseSetup /></SettingsGroup>}
        {tab === 'connect' && workspace && <ConnectSettings key={workspace.id} workspace={workspace.id} />}
        {tab === 'mail' && workspace && <MailSettings key={workspace.id} workspace={workspace.id} recipient={isLocalIdentity(account.email) ? '' : account.email} />}
        {tab === 'danger' && <>
          <p className="settings-section-description">{t('Estas acciones son irreversibles. Te pediremos una confirmación escrita antes de continuar.')}</p>
          {impactError && <p role="alert">{impactError} <button className="text-link" onClick={reload}>{t('Reintentar')}</button></p>}
          {workspaceLoading ? <p role="status">{t('Cargando espacio de trabajo…')}</p> : workspace ? <SettingsGroup title={workspace.name}>
            {!lastAdmin && (!community || !admin || impact) && <SettingsRow label={t('Abandonar espacio')} description={t(workspace.access === 'shared' ? 'Perderás el acceso a las páginas y carpetas que te han compartido.' : 'Perderás el acceso a sus documentos y dejarás de ser miembro.')}>
              <Button variant="outline" size="sm" className="settings-destructive" onClick={e => ask('leave', e.currentTarget)}>{t('Abandonar espacio')}</Button>
            </SettingsRow>}
            {admin && <>
              {(!community || lastAdmin) && <p className="settings-note pt-4">{t('Si eres el último administrador, asigna otro o elimina el espacio antes de salir.')}</p>}
              <SettingsRow label={t('Eliminar espacio')} description={t('Elimina el espacio y todos sus documentos e historial para todos los miembros.')}>
                <Button variant="outline" size="sm" className="settings-destructive" onClick={e => ask('workspace', e.currentTarget)}>{t('Eliminar espacio')}</Button>
              </SettingsRow>
            </>}
          </SettingsGroup> : <p>{t('No formas parte de ningún espacio de trabajo.')}</p>}
          <SettingsGroup title={t('Tu cuenta')}>
            <SettingsRow label={t('Eliminar cuenta')} description={accountSummary || t('Elimina tu cuenta y los espacios donde eres el único miembro. Los espacios compartidos se conservan.')}>
              <Button variant="outline" size="sm" className="settings-destructive" disabled={!!community && (!impact || !!accountWarning)} onClick={e => ask('account', e.currentTarget)}>{t('Eliminar cuenta')}</Button>
            </SettingsRow>
            {removed.length > 0 && <ul className="settings-note list-disc pl-5 break-words">{removed.map(space => <li key={space.id}>{space.name}</li>)}</ul>}
            {accountWarning && <p className="settings-note">{accountWarning}</p>}
            {!community && <p className="settings-note">{t('Antes de eliminar tu cuenta, los espacios compartidos que administras deben tener otro administrador.')}</p>}
            {community && <p className="settings-note">{t('Las copias de seguridad y los archivos ya sincronizados en S3 se conservan.')}</p>}
          </SettingsGroup>
        </>}
      </section>}
    {action && <DangerConfirmation key={`${action}:${workspace?.id || ""}`} action={action} accountSummary={accountSummary} removed={removed} workspace={workspace} accountName={accountName || email} onClose={() => setAction(null)} onRestoreFocus={() => { if (actionTrigger.current?.isConnected) actionTrigger.current.focus({ preventScroll: true }); }} onWorkspaceRemoved={onWorkspaceRemoved} onAccountDeleted={onAccountDeleted} />}
  </div>;
}

function DangerConfirmation({ action, accountSummary, removed, workspace, accountName, onClose, onRestoreFocus, onWorkspaceRemoved, onAccountDeleted }: {
  accountSummary: string;
  removed: { id: string; name: string }[];
  action: DangerAction;
  workspace?: Workspace;
  accountName: string;
  onClose: () => void;
  onRestoreFocus: () => void;
  onWorkspaceRemoved: (workspaceId: string, action: "leave" | "workspace", warning?: string) => void;
  onAccountDeleted: (warning?: string) => Promise<void>;
}) {
  const t = useT();
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const expected = action === "account" ? accountName : workspace?.name || "";
  const title = action === "leave" ? t("Abandonar espacio") : action === "workspace" ? t("Eliminar espacio") : t("Eliminar cuenta");
  const description = action === "leave" ? t("Abandonarás «{{value0}}» y perderás el acceso a sus documentos. Esta acción no se puede deshacer; para volver necesitarás una nueva invitación.", { value0: expected })
    : action === "workspace" ? t("«{{value0}}» y todos sus documentos e historial se eliminarán permanentemente para todos los miembros. Esta acción no se puede deshacer ni recuperarse desde la papelera.", { value0: expected })
      : accountSummary || t("Tu cuenta, sus sesiones y autorizaciones se eliminarán permanentemente, junto con los espacios donde eres el único miembro. Los espacios compartidos se conservarán. Esta acción no se puede deshacer.");

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (busy || !expected || confirmation !== expected) return;
    if (action !== "account" && !workspace) return;
    setBusy(true); setError("");
    try {
      const result = await request<MutationResult>(action === "account" ? "/api/account" : `/api/workspaces/${encodeURIComponent(workspace!.id)}${action === "leave" ? "/leave" : ""}`, { method: action === "leave" ? "POST" : "DELETE", body: JSON.stringify({ confirmation, ...(action === "account" && accountSummary && { expectedSpaces: removed.map(space => space.id) }) }) });
      if (action === "account") { await onAccountDeleted(result.warning); return; }
      onWorkspaceRemoved(workspace!.id, action, result.warning);
      onClose();
    } catch (cause) { setError((cause as Error).message); setBusy(false); }
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }} onCloseAutoFocus={(event) => { event.preventDefault(); onRestoreFocus(); }} title={title} description={description} className="settings-danger-dialog">
    <form onSubmit={(event) => void confirm(event)}><div className="settings-danger-warning"><AlertTriangle size={19} aria-hidden="true" /><strong>{t("Esta acción es irreversible.")}</strong></div>
      {action === "account" && removed.length > 0 && <ul className="list-disc pl-5 break-words">{removed.map(space => <li key={space.id}>{space.name}</li>)}</ul>}
      <label className="field-label" htmlFor="danger-confirmation">{t("Escribe «")}{expected}{t("» para confirmar")}</label><input id="danger-confirmation" className="input" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy} required aria-describedby="danger-confirmation-help" /><p className="field-help" id="danger-confirmation-help">{t("Escribe el nombre completo, respetando mayúsculas y minúsculas.")}</p>
      {error && <p className="form-error" role="alert">{t(error)}</p>}<div className="dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={onClose}>{t("Cancelar")}</Button><Button type="submit" variant="danger" disabled={busy || !expected || confirmation !== expected}>{busy ? t("Procesando…") : action === "leave" ? t("Confirmar abandono") : action === "workspace" ? t("Eliminar espacio definitivamente") : t("Eliminar mi cuenta")}</Button></div>
    </form>
  </Dialog>;
}
