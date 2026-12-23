'use client';

import { useRef, useState, type RefObject } from 'react';
import { ArrowLeft, Bell, Bot, CalendarDays, CircleUserRound, Database, Gauge, Globe, HardDrive, Users, ListTodo, Mail, Monitor, Network, Palette, Search, SlidersHorizontal, TriangleAlert, X } from 'lucide-react';
import { CompanionMark } from '../brand-mark';
import { useT } from '@/i18n/client';
import { ariaShortcut } from '@/lib/shortcuts';
import { ShortcutKbd } from './shortcut-kbd';

import type { Workspace } from './types';

const sections = [
  { id: 'preferences', group: 'Personal', label: 'Preferencias', icon: SlidersHorizontal, terms: ['Idioma', 'Barra lateral'] },
  { id: 'appearance', group: 'Personal', label: 'Apariencia', icon: Monitor, terms: ['Tema', 'Tema claro', 'Tema oscuro', 'Tema del sistema'] },
  { id: 'profile', group: 'Personal', label: 'Perfil', icon: CircleUserRound, terms: ['Tu nombre', 'Correo electrónico', 'Cambiar contraseña', 'Verificación en dos pasos'] },
  { id: 'notifications', group: 'Personal', label: 'Notificaciones', icon: Bell, terms: ['Menciones', 'Sonidos en este dispositivo', 'Recordatorios de tareas por correo', 'Mensajes y respuestas de agentes'] },
  { id: 'scriba', group: 'Personal', label: 'Ambar', icon: CompanionMark, terms: ['Nombre del compañero', 'Motor de IA', 'Modelo', 'Proveedor', 'Mi clave de API', 'Ollama', 'ChatGPT', 'OpenAI', 'Claude', 'Gemini'] },
  { id: 'agents', group: 'Espacio de trabajo', label: 'Agentes', icon: Bot, terms: ['URL del servidor MCP', 'Configurar Ambar'] },
  { id: 'publish', group: 'Espacio de trabajo', label: 'Publicación', icon: Globe, terms: ['Publicar', 'Red privada', 'Internet', 'Contraseña del sitio', 'Dominio'] },
  { id: 'invitations', group: 'Espacio de trabajo', label: 'Miembros e invitaciones', icon: Users, terms: ['Invitar por correo', 'Red local (LAN)', 'Invitar por enlace o QR'] },
  { id: 'formats', group: 'Espacio de trabajo', label: 'Calendario y formatos', icon: CalendarDays, terms: ['Idioma de fechas y números', 'Zona horaria', 'Inicio de semana', 'Moneda del espacio'] },
  { id: 'tasks', group: 'Espacio de trabajo', label: 'Tareas', icon: ListTodo, terms: ['Estados', 'Etiquetas'] },
  { id: 'branding', group: 'Espacio de trabajo', label: 'Identidad del espacio', icon: Palette, terms: ['Logo del espacio', 'Paleta de colores', 'Imagen de fondo'] },
  { id: 'storage', group: 'Espacio de trabajo', label: 'Almacenamiento', icon: HardDrive, terms: ['Almacenamiento de documentos', 'Local', 'En mi computadora', 'Amazon S3', 'Nombre del bucket'] },
  { id: 'plan', group: 'Espacio de trabajo', label: 'Consumo', icon: Gauge, terms: ['Almacenamiento', 'Páginas'] },
  { id: 'database', group: 'Amate Server', label: 'Base de datos', icon: Database, terms: ['PGlite', 'PostgreSQL', 'Supabase', 'Migrar la instalación'] },
  { id: 'connect', group: 'Amate Server', label: 'Amate Connect', icon: Network, terms: ['Red local (LAN)', 'Tailscale', 'Cloudflare Tunnel', 'Proxy HTTPS propio', 'Acceso remoto', 'MCP'] },
  { id: 'mail', group: 'Amate Server', label: 'Servidor de correo', icon: Mail, terms: ['SMTP', 'Resend', 'Mailpit', 'Correo del remitente'] },
  { id: 'danger', group: 'Avanzado', label: 'Zona de peligro', icon: TriangleAlert, terms: ['Abandonar espacio', 'Eliminar espacio', 'Eliminar cuenta'] },
] as const;
const usage = { id: 'plan', group: 'Espacio de trabajo', label: 'Consumo', icon: Gauge, terms: ['Almacenamiento', 'Páginas', 'Miembros del espacio', 'Papelera'] } as const;
export type SettingsSection = typeof sections[number] | typeof usage;
export type SettingsTab = SettingsSection['id'];

export function availableSettings(workspace: Workspace | undefined, community: boolean) {
  const member = Boolean(workspace && workspace.access !== 'shared');
  return sections.map(item => community && item.id === 'plan' ? usage : item).filter(({ id }) => {
    if (id === 'agents') return Boolean(workspace);
    if (id === 'branding') return member && workspace?.role === 'admin' && workspace.brandingAvailable === true;
    if (id === 'database' || id === 'publish' || id === 'invitations' || id === 'connect' || id === 'mail') return community && member && workspace?.role === 'admin';
    if (id === 'plan' || id === 'storage') return member && workspace?.role === 'admin';
    if (id === 'formats' || id === 'scriba' || id === 'tasks') return member;
    return true;
  });
}

function normalize(text: string) {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
}

export function SettingsNavigation({ items, active, search, onSelect, onNavigate, onBack }: {
  items: SettingsSection[]; active: SettingsTab; search: RefObject<HTMLInputElement | null>;
  onSelect: (id: SettingsTab) => void; onNavigate: () => void; onBack: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const tablist = useRef<HTMLDivElement>(null);
  const words = normalize(query).split(/\s+/);
  const matches = items.filter(item => {
    const text = normalize([item.group, item.label, ...item.terms].map(term => t(term)).join(' '));
    return words.every(word => text.includes(word));
  });
  const focusable = matches.find(item => item.id === active) ?? matches[0];

  function select(id: SettingsTab) {
    onSelect(id);
    setQuery('');
    document.getElementById('settings-' + id + '-tab')?.focus();
    onNavigate();
  }

  return <div className="sidebar-content sidebar-settings-nav"
    onKeyDown={event => {
      if (event.key === 'Escape' && query) {
        event.preventDefault(); setQuery(''); search.current?.focus();
      }
    }}>
    <div className="sidebar-utilities">
      <div className="sidebar-nav-button sidebar-search settings-search">
        <Search size={16} aria-hidden="true" />
        <input ref={search} type="search" value={query} onChange={event => setQuery(event.target.value)}
          aria-label={t('Buscar ajustes')} placeholder={t('Buscar ajustes…')} aria-keyshortcuts={ariaShortcut('search')}
          onKeyDown={event => {
            if (event.key === 'Enter' && matches[0]) {
              event.preventDefault(); select(matches[0].id);
            }
            if (event.key === 'ArrowDown' && matches[0]) {
              event.preventDefault(); onSelect(matches[0].id); tablist.current?.querySelector<HTMLButtonElement>('[role="tab"]')?.focus();
            }
          }} />
        {query ? <button type="button" aria-label={t('Borrar búsqueda')} onClick={() => { setQuery(''); search.current?.focus(); }}><X size={13} /></button> : <ShortcutKbd id="search" />}
      </div>
    </div>
    <div className="settings-nav-scroll">
      <div className="settings-navigation" ref={tablist} role="tablist" aria-orientation="vertical" aria-label={t('Secciones de configuración')}
        onKeyDown={event => {
          const index = matches.findIndex(item => 'settings-' + item.id + '-tab' === (event.target as HTMLElement).id);
          if (index < 0) return;
          let next = index;
          switch (event.key) {
            case 'ArrowDown': case 'ArrowRight': next = (index + 1) % matches.length; break;
            case 'ArrowUp': case 'ArrowLeft': next = (index + matches.length - 1) % matches.length; break;
            case 'Home': next = 0; break;
            case 'End': next = matches.length - 1; break;
            default: return;
          }
          event.preventDefault();
          onSelect(matches[next].id);
          tablist.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
        }}>
        {['Personal', 'Espacio de trabajo', 'Amate Server', 'Avanzado'].map(group => {
          const entries = matches.filter(item => item.group === group);
          return entries.length > 0 && <div className="settings-nav-group" key={group} role="group" aria-label={t(group)}>
            <span aria-hidden="true">{t(group)}</span>
            {entries.map(({ id, label, icon: Icon }) => <button key={id} type="button" role="tab"
              id={'settings-' + id + '-tab'} aria-selected={active === id} aria-controls="settings-panel"
              tabIndex={focusable?.id === id ? 0 : -1} onClick={() => select(id)}>
              <Icon size={16} aria-hidden="true" />{t(label)}
            </button>)}
          </div>;
        })}
      </div>
      {!matches.length && <p className="settings-no-results" role="status">{t('No se encontraron ajustes.')}</p>}
    </div>
    <div className="sidebar-more-row">
      <button type="button" className="sidebar-nav-button more-trigger" onClick={onBack}>
        <ArrowLeft size={16} aria-hidden="true" /><span>{t('Volver al espacio')}</span>
      </button>
    </div>
  </div>;
}
