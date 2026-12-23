'use client';

import { useRef, useState, useSyncExternalStore } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ArrowLeft, Check, ChevronRight, Download, Ellipsis, FileDown, FilePlus2, FolderInput, FolderPlus,
  House, Info, Languages, Palette, LayoutTemplate, MessageCircle, Pencil, Plus, Square, Star, Tag, Trash2, Users, type LucideIcon } from 'lucide-react';
import { useThemeChoices } from '../theme-toggle';
import { appLanguages, useAppLanguage, useT } from '@/i18n/client';
import { Dialog } from '@/components/ui/dialog';

type Action = { label: string; icon: LucideIcon; run?: () => void; disabled?: boolean; checked?: boolean };
type Group = { label: string; icon: LucideIcon; actions: Action[] };
type MenuProps = {
  preferencesOnly?: boolean; folder: boolean; favorite?: boolean; favoriteBusy?: boolean; editors?: boolean; home?: boolean; downloaded?: boolean;
  onInfo?: (trigger: HTMLButtonElement | null) => void; onFavorite?: () => void; onEditors?: () => void; onComments?: () => void;
  onRename?: () => void; onMove?: () => void; onLabel?: () => void; onHome?: () => void;
  onPage?: () => void; onFolder?: () => void; onExport?: () => void; onDownload?: () => void;
  skill?: boolean; onSkill?: () => void;
  onTemplate?: () => void; onDelete?: () => void;
};

const phone = '(max-width: 760px)';
function subscribe(listener: () => void) {
  const media = matchMedia(phone);
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}

export function DocumentMenu(props: MenuProps) {
  const t = useT();
  const mobile = useSyncExternalStore(subscribe, () => matchMedia(phone).matches, () => false);
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const sheetAction = useRef<(() => void) | null>(null);
  const themes = useThemeChoices();
  const { locale, select } = useAppLanguage();
  const label = t(props.preferencesOnly ? 'Opciones de visualización' : props.folder ? 'Opciones de la carpeta' : 'Opciones del documento');
  const more = <Ellipsis size={21} aria-hidden="true" />;
  const main: Action[] = [
    { label: props.favorite ? 'Quitar de favoritos' : 'Añadir a favoritos', icon: Star, run: props.onFavorite, disabled: props.favoriteBusy },
    { label: props.skill ? 'Propiedades de la habilidad' : 'Usar como habilidad', icon: FolderInput, run: props.onSkill },
    { label: 'Información del documento', icon: Info, run: props.onInfo && (() => props.onInfo?.(trigger.current)) },
    { label: 'Comentarios', icon: MessageCircle, run: mobile ? props.onComments : undefined },
    { label: 'Visualizar editores', icon: Users, run: props.onEditors, checked: props.editors },
  ];
  const groups: Group[] = [
    { label: 'Organizar', icon: FolderInput, actions: [
      { label: 'Renombrar', icon: Pencil, run: props.onRename },
      { label: props.folder ? 'Mover carpeta' : 'Mover página', icon: FolderInput, run: props.onMove },
      { label: 'Etiqueta de navegación', icon: Tag, run: props.onLabel },
      { label: props.home ? 'Quitar como página de inicio' : 'Establecer como página de inicio', icon: House, run: props.onHome },
    ] },
    { label: 'Crear dentro', icon: Plus, actions: [
      { label: props.folder ? 'Crear página' : 'Crear subpágina', icon: FilePlus2, run: props.onPage },
      { label: 'Crear subcarpeta', icon: FolderPlus, run: props.onFolder },
    ] },
    { label: 'Exportar y reutilizar', icon: FileDown, actions: [
      { label: 'Exportar Markdown', icon: FileDown, run: props.onExport },
      { label: props.downloaded ? 'Actualizar descarga' : 'Descargar sin conexión', icon: Download, run: props.onDownload },
      { label: 'Guardar como plantilla', icon: LayoutTemplate, run: props.onTemplate },
    ] },
    { label: 'Idioma', icon: Languages, actions: appLanguages.map(([value, label]) => ({
      label, icon: Languages, checked: locale === value, run: () => select(value),
    })) },
    { label: 'Tema', icon: Palette, actions: themes },
  ].filter(group => group.actions.some(action => action.run));
  const remove = { label: props.folder ? 'Eliminar carpeta' : 'Eliminar página', icon: Trash2, run: props.onDelete };
  const selected = groups.find(item => item.label === group);

  function changeOpen(value: boolean) {
    setOpen(value);
    if (value) setGroup(null);
  }
  function changeGroup(value: string | null) {
    setGroup(value);
    requestAnimationFrame(() => {
      const buttons = rows.current?.querySelectorAll<HTMLElement>('button, [role^="menuitem"]');
      const target = !value && Array.from(buttons ?? []).find(button => button.dataset.group === group);
      (target || buttons?.[0])?.focus();
    });
  }
  function item({ label, icon: Icon, run, disabled, checked }: Action, destructive = false) {
    if (!run) return null;
    const className = 'dropdown-item' + (destructive ? ' destructive' : '');
    const Indicator = checked ? Check : Square;
    const body = <><Icon size={16} aria-hidden="true" /><span>{t(label)}</span>
      {checked !== undefined && <Indicator size={14} className="ml-auto" aria-hidden="true" />}</>;
    if (mobile) return <button type="button" className={className} key={label} disabled={disabled} aria-pressed={checked}
      onClick={() => { sheetAction.current = run; changeOpen(false); }}>{body}</button>;
    if (checked !== undefined) return <DropdownMenu.CheckboxItem key={label} className={className} checked={checked} onSelect={run}>{body}</DropdownMenu.CheckboxItem>;
    return <DropdownMenu.Item key={label} className={className} disabled={disabled} onSelect={run}>{body}</DropdownMenu.Item>;
  }

  function groupRow(label: string, Icon: LucideIcon, target: string | null) {
    const body = <><Icon size={16} aria-hidden="true" />{t(label)}{target && <ChevronRight size={15} className="ml-auto" aria-hidden="true" />}</>;
    if (mobile) return <button type="button" key={label} className="dropdown-item" data-group={target} onClick={() => changeGroup(target)}>{body}</button>;
    return <DropdownMenu.Item key={label} className="dropdown-item" data-group={target}
      onSelect={event => { event.preventDefault(); changeGroup(target); }}
      onKeyDown={event => { if (target && event.key === 'ArrowRight') { event.preventDefault(); changeGroup(target); } }}>{body}</DropdownMenu.Item>;
  }

  const separator = mobile ? <hr className="dropdown-separator" /> : <DropdownMenu.Separator className="dropdown-separator" />;
  const contents = selected ? <>
    {groupRow('Volver', ArrowLeft, null)}
    {separator}
    {selected.actions.map(action => item(action))}
  </> : <>
    {main.map(action => item(action))}
    {!props.preferencesOnly && separator}
    {groups.map(group => groupRow(group.label, group.icon, group.label))}
    {remove.run && <>{separator}{item(remove, true)}</>}
  </>;

  if (mobile) return <>
    <button type="button" ref={trigger} className="icon-button" aria-label={label} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => changeOpen(true)}>{more}</button>
    <Dialog open={open} onOpenChange={changeOpen} title={selected ? t(selected.label) : label} className="document-menu-sheet"
      onCloseAutoFocus={event => {
        event.preventDefault();
        trigger.current?.focus({ preventScroll: true });
        const action = sheetAction.current;
        sheetAction.current = null;
        action?.();
      }}>
      <div className="document-sheet-rows" ref={rows}>{contents}</div>
    </Dialog>
  </>;

  return <DropdownMenu.Root open={open} onOpenChange={changeOpen}>
    <DropdownMenu.Trigger ref={trigger} className="icon-button" aria-label={label} title={label}>{more}</DropdownMenu.Trigger>
    <DropdownMenu.Portal><DropdownMenu.Content ref={rows} className="dropdown-content document-menu" align="end" sideOffset={6} collisionPadding={8}
      aria-label={selected ? t(selected.label) : label} onKeyDown={event => {
        if (selected && event.key === 'ArrowLeft') { event.preventDefault(); changeGroup(null); }
      }}>
      {contents}
    </DropdownMenu.Content></DropdownMenu.Portal>
  </DropdownMenu.Root>;
}
