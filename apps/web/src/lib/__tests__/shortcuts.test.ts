import { describe, expect, it } from 'vitest';
import { ariaShortcut, isMacPlatform, matchShortcut, shortcutLabel } from '../shortcuts';
const key = (code: string, key: string, extra: Partial<KeyboardEvent> = {}) => ({ code, key, ctrlKey: false, altKey: true, shiftKey: false, metaKey: false, ...extra });
describe('Atajos de dos teclas del espacio', () => {
  it('reconoce búsqueda, página, carpeta e importar con una sola tecla modificadora', () => {
    expect(matchShortcut(key('KeyK', 'k', { altKey: false, metaKey: true }), true)).toBe('search');
    expect(matchShortcut(key('KeyK', 'k', { altKey: false, ctrlKey: true }), false)).toBe('search');
    expect(matchShortcut(key('KeyK', 'k'), false)).toBe('search');
    expect(matchShortcut(key('KeyN', 'n'), false)).toBe('newPage');
    expect(matchShortcut(key('KeyC', 'c'), false)).toBe('newFolder');
    expect(matchShortcut(key('KeyI', 'i'), false)).toBe('importMarkdown');
    expect(matchShortcut(key('KeyN', 'Dead'), true)).toBe('newPage');
    expect(matchShortcut(key('KeyC', 'ç'), true)).toBe('newFolder');
  });
  it('respeta comandos del navegador, AltGr y composición de texto', () => {
    expect(matchShortcut(key('KeyN', 'n', { ctrlKey: true, altKey: false }), false)).toBeNull();
    expect(matchShortcut(key('KeyN', 'n', { metaKey: true, altKey: false }), true)).toBeNull();
    expect(matchShortcut(key('KeyN', 'n', { shiftKey: true }), true)).toBeNull();
    expect(matchShortcut(key('KeyN', 'ń', { ctrlKey: true }), false)).toBeNull();
    expect(matchShortcut(key('KeyN', 'n', { isComposing: true }), true)).toBeNull();
    expect(matchShortcut({ ...key('KeyN', 'n'), getModifierState: name => name === 'AltGraph' }, false)).toBeNull();
  });
  it('muestra símbolos de Mac o etiquetas de Windows/Linux consistentes con ARIA', () => {
    expect(shortcutLabel('newPage', true)).toBe('⌥N');
    expect(shortcutLabel('newFolder', true)).toBe('⌥C');
    expect(shortcutLabel('importMarkdown', false)).toBe('Alt+I');
    expect(ariaShortcut('newFolder')).toBe('Alt+C');
    expect(isMacPlatform('macOS')).toBe(true);
    expect(isMacPlatform('Win32')).toBe(false);
  });
});
