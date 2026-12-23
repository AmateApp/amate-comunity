import { t } from './locale';
import { animate } from 'motion';
import { introducePage, reducedMotion } from './motion';
import './tour';
import './priorities';

const header = document.querySelector<HTMLElement>('.site-header')!;
const menu = header.querySelector<HTMLButtonElement>('.menu-toggle')!;
function setMenu(open: boolean) {
  menu.setAttribute('aria-expanded', String(open));
  menu.setAttribute('aria-label', open ? t('Cerrar menú', 'Close menu') : t('Abrir menú', 'Open menu'));
}
menu.addEventListener('click', () => {
  const open = menu.getAttribute('aria-expanded') !== 'true';
  setMenu(open);
  if (open) header.querySelector<HTMLAnchorElement>('nav a')!.focus();
});
header.querySelector('nav')!.addEventListener('click', () => setMenu(false));
document.addEventListener('click', event => {
  if (event.target instanceof Node && !header.contains(event.target)) setMenu(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
    setMenu(false);
    menu.focus();
  }
});
window.matchMedia('(max-width: 760px)').addEventListener('change', () => setMenu(false));

// An example exchange. Both the draft and the response stay on this page.
const exchangeLabel = document.querySelector<HTMLElement>('.exchange-label')!;
const exchangeText = document.querySelector<HTMLElement>('.exchange-text')!;
const exchangeNext = document.querySelector<HTMLButtonElement>('#exchange-next')!;
const route = document.querySelector<SVGPathElement>('.exchange-people path')!;
const signal = document.querySelector<SVGCircleElement>('.exchange-people circle')!;
const toOmar = { label: t('Amber de Sofía → Amber de Omar', 'Sofía’s Amber → Omar’s Amber'), forward: true };
const toSofia = { label: t('Amber de Omar → Amber de Sofía', 'Omar’s Amber → Sofía’s Amber'), forward: false };
const steps = [
  { label: exchangeLabel.textContent, text: exchangeText.textContent, action: exchangeNext.textContent, forward: false },
  {
    ...toOmar,
    text: t(
      '«Sofía propone empezar con cinco empresas y sumar las otras quince después de revisar los primeros pagos.»',
      '“Sofía suggests starting with five companies and bringing in the other fifteen once we’ve checked the first payments.”',
    ),
    action: t('Ver qué pregunta Omar', 'See what Omar asks'),
  },
  {
    ...toSofia,
    text: t(
      '«Omar quiere saber quién atenderá a los clientes si falla un pago el lunes.»',
      '“Omar wants to know who will help customers if a payment fails on Monday.”',
    ),
    action: t('Ver qué responde Sofía', 'See how Sofía replies'),
  },
  {
    ...toOmar,
    text: t(
      '«Sofía y Lucía se encargarán del soporte. El viernes le contarán a Omar cómo les fue.»',
      '“Sofía and Lucía will handle support. They’ll let Omar know how it went on Friday.”',
    ),
    action: t('Ver la respuesta de Omar', 'See Omar’s reply'),
  },
  {
    ...toSofia,
    text: t(
      '«Omar aprobó el cambio. El plan ya está actualizado. El lunes arrancamos con cinco empresas.»',
      '“Omar approved the change. The plan is up to date. We’ll start with five companies on Monday.”',
    ),
    action: t('Volver a empezar', 'Start over'),
  },
];
let step = 0;
let journey: ReturnType<typeof animate> | undefined;
exchangeNext.addEventListener('click', () => {
  step = (step + 1) % steps.length;
  const { label, text, action, forward } = steps[step];
  exchangeLabel.textContent = label;
  exchangeText.textContent = text;
  exchangeNext.textContent = action;
  journey?.stop();
  const end = forward ? route.getTotalLength() : 0;
  function place(distance: number) {
    const point = route.getPointAtLength(distance);
    signal.setAttribute('cx', String(point.x));
    signal.setAttribute('cy', String(point.y));
  }
  if (reducedMotion.matches || step === 0) return place(end);
  journey = animate(forward ? 0 : route.getTotalLength(), end, { duration: .6, onUpdate: place });
  animate(exchangeText, { x: [forward ? -12 : 12, 0], opacity: [.4, 1] }, { duration: .3 });
});

document.documentElement.classList.add('enhanced');
introducePage();

const fileRows = document.querySelectorAll<HTMLButtonElement>('.file-row');
for (const row of fileRows) {
  row.addEventListener('click', () => {
    for (const item of fileRows) {
      item.setAttribute('aria-pressed', String(item === row));
      document.getElementById(item.getAttribute('aria-controls')!)!.hidden = item !== row;
    }
  });
}

const copyInstall = document.querySelector<HTMLButtonElement>('#copy-install')!;
const copyText = copyInstall.textContent;
copyInstall.addEventListener('click', async () => {
  const commands = document.querySelector('#commands')!;
  try {
    await navigator.clipboard.writeText(commands.textContent ?? '');
    copyInstall.textContent = copyInstall.dataset.done ?? '';
    setTimeout(() => { copyInstall.textContent = copyText; }, 1800);
  } catch {
    window.getSelection()?.selectAllChildren(commands);
  }
});
