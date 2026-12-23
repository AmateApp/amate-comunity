import type { WorkspaceBranding, WorkspaceBrandTheme } from '@amate/db';
export type { WorkspaceBranding, WorkspaceBrandTheme };
export type BrandMode = 'light' | 'dark';
export const brandColors = ['primary', 'secondary', 'accent', 'background', 'surface'] as const;
export type BrandColor = typeof brandColors[number];
export const brandModes: BrandMode[] = ['light', 'dark'];
function luminance(hex: string) {
  return hex.slice(1).match(/../g)!.map(value => parseInt(value, 16) / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
}
export function colorContrast(first: string, second: string) {
  const a = luminance(first), b = luminance(second);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}
export function readableText(background: string) { return colorContrast(background, '#ffffff') >= colorContrast(background, '#000000') ? '#ffffff' : '#000000'; }
/** Keep an accent recognizable as text, including when the chosen color is pale. */
export function readableAccent(accent: string, background: string) { return colorContrast(accent, background) >= 4.5 ? accent : readableText(background); }
export function hasBranding(_value?: WorkspaceBranding | null) { return false; }
export const hasBrandColors = hasBranding;
export function brandPalette(_theme: WorkspaceBrandTheme, _mode: BrandMode): Record<string,string> { return {}; }
