# Amate brand assets

Use the [master wordmark](SVG/amate_horizontal_carbon.svg) for headers, the symbol for compact controls and [the square app icon](PNG/amate_icono_app.png) for launchers and avatars. The companion uses the [agent ring](SVG/amate-agent-carbon.svg). Use the [visual guide](Amate_guia_visual.pdf), [agent guide](Amate_agente_guia.pdf) and [motion preview](Amate_animaciones.html) as references.

## Geometry and color

The symbol places the solid circle below and to the left of the ring on a 45° axis. Both have a diameter of 54 units. The ring is 8 units thick and the gap between shapes is 8.23 units. Leave half a diameter of clear space around the mark. Use 24 px or larger for normal controls. Use the dedicated 16 px favicon at that size.

Use [the brand tokens](amate_tokens.css) for foreground, surface, selection, focus and status colors. In light mode use Charcoal (`#20211F`) on Paper (`#F2F0E9`) with white document surfaces. Reverse Charcoal and Paper for dark mode. See [the sRGB palette](Amate_paleta_colores.png) and the licenses for [Manrope](LICENCIAS/manrope_OFL.txt) and [JetBrains Mono](LICENCIAS/jetbrains-mono_OFL.txt).

## Motion

Use the existing [React components](../../apps/web/src/components/brand-motion/) with the original SVG geometry. Keep normal navigation static. Play the entrance once, show the loading motion only while the workspace loads, and drive the agent's phase from the actual turn. A completed turn may play an acknowledgement. Preserve reduced motion preferences and accessible status text.

## Regenerate assets

Run `pnpm brand:icons` from the repository root after changing the master artwork or tokens. Review the resulting SVG and PNG variants, install icons, favicons and offline reader. Compare small icons and both color themes before committing.
