"use client";


import { useT } from "@/i18n/client";
import { useSyncExternalStore, type CSSProperties } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Monitor, Moon, Sun } from "lucide-react";
import palette from "@/lib/amate-colors.json";
import { THEME_STORAGE_KEY } from "@/lib/theme";

export type ThemePreference = "system" | "light" | "dark";

const options: { value: ThemePreference; label: string; icon: typeof Monitor }[] = [
  { value: "system", label: "Tema del sistema", icon: Monitor },
  { value: "light", label: "Tema claro", icon: Sun },
  { value: "dark", label: "Tema oscuro", icon: Moon },
];

const listeners = new Set<() => void>();

function readTheme(): ThemePreference {
  const value = document.documentElement.getAttribute("data-theme");
  return value === "light" || value === "dark" ? value : "system";
}

function setTheme(theme: ThemePreference) {
  if (theme === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", theme);
  try {
    if (theme === "system") localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage can be unavailable (private mode); the choice still applies to this tab.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function readActiveTheme(): 'light' | 'dark' {
  const preference = readTheme();
  return preference === 'system' ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : preference;
}

function subscribeActiveTheme(listener: () => void) {
  const unsubscribe = subscribe(listener);
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', listener);
  return () => { unsubscribe(); media.removeEventListener('change', listener); };
}

/** The theme actually being displayed, including the system preference. */
export function useActiveTheme() {
  return useSyncExternalStore(subscribeActiveTheme, readActiveTheme, () => 'light' as const);
}

export function useThemeChoices() {
  const theme = useThemePreference();
  return options.map(option => ({ ...option, checked: theme === option.value, run: () => setTheme(option.value) }));
}

function useThemePreference() {
  return useSyncExternalStore(subscribe, readTheme, () => "system" as const);
}

function ThemeSample({ mode }: { mode: 'light' | 'dark' }) {
  const colors = palette[mode];
  return <span className="settings-theme-sample" data-mode={mode} style={{
    '--sample-paper': colors.surface, '--sample-rail': colors.background, '--sample-line': colors['border-subtle'],
    '--sample-ink': colors.muted, '--sample-selected': colors.selected,
  } as CSSProperties}>
    <span className="sample-rail"><i /><i /><i /></span>
    <span className="sample-document"><b /><i /><i /><i /></span>
  </span>;
}

export function ThemeChoices() {
  const t = useT();
  const theme = useThemePreference();
  return <fieldset className="settings-theme-choices">
    <legend>{t("Tema de la interfaz")}</legend>
    <p>{t("El tema del sistema sigue la apariencia de tu dispositivo.")}</p>
    <div className="settings-theme-options">
      {options.map(({ value, label }) => <label key={value} className="settings-theme-choice">
        <input type="radio" name="interface-theme" value={value} checked={theme === value} onChange={() => setTheme(value)} />
        <span className="settings-theme-picture" aria-hidden="true">
          <ThemeSample mode={value === "dark" ? "dark" : "light"} />
          {value === "system" && <ThemeSample mode="dark" />}
        </span>
        <span className="settings-theme-caption">{t(label)}<span className="settings-radio-dot" aria-hidden="true" /></span>
      </label>)}
    </div>
  </fieldset>;
}

export function ThemeToggle() {
  const t = useT();
  const theme = useThemePreference();
  const current = options.find(option => option.value === theme) ?? options[0];
  const Icon = current.icon;
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger className="theme-toggle" aria-label={t("Cambiar tema")} title={t(current.label)}>
      <Icon size={15} aria-hidden="true" /><ChevronDown size={12} aria-hidden="true" />
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="dropdown-content" aria-label={t("Tema")} align="end" sideOffset={6} collisionPadding={10}>
        <DropdownMenu.RadioGroup value={theme} onValueChange={value => setTheme(value as ThemePreference)}>
          {options.map(({ value, label, icon: OptionIcon }) => <DropdownMenu.RadioItem key={value} className="dropdown-item" value={value}>
            <OptionIcon size={15} aria-hidden="true" />{t(label)}<DropdownMenu.ItemIndicator className="ml-auto"><Check size={14} aria-hidden="true" /></DropdownMenu.ItemIndicator>
          </DropdownMenu.RadioItem>)}
        </DropdownMenu.RadioGroup>
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>;
}
