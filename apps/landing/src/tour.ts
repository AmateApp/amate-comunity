/// <reference types="vite/client" />

import { t } from './locale';
import { animate } from 'motion';
import { reducedMotion } from './motion';

const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.tour-tabs [role="tab"]'));
const sceneContent = document.querySelectorAll<HTMLElement>('[data-for-scene]');
const panel = document.querySelector<HTMLElement>('#tour-panel')!;
const picture = panel.querySelector('picture')!;
const project = panel.querySelector<HTMLElement>('.project-preview')!;
const caption = document.querySelector<HTMLElement>('#scene-caption')!;
const links = panel.querySelector<HTMLElement>('.screen-links')!;
const amberReview = panel.querySelector<HTMLElement>('#amber-review')!;
const amberBack = amberReview.querySelector<HTMLButtonElement>('[data-back-to-amber]')!;
const amberReviewLink = document.querySelector<HTMLButtonElement>('[data-review-amber]')!;
const scenes = {
  proyectos: { title: t('Portal de clientes', 'Client portal'), caption: caption.textContent },
  agentes: {
    title: t('Agentes en los comentarios', 'Agents in the comments'),
    caption: t(
      'Sofía y Omar preparan el piloto en el mismo hilo. Claude y Codex ayudan a definir la prueba, y Muse le dice a Omar qué observar.',
      'Sofía and Omar plan the pilot in the same thread. Claude and Codex help define the test, and Muse tells Omar what to watch for.',
    ),
  },
  amber: {
    title: t('De Amber a Amber', 'Amber to Amber'),
    caption: t(
      'Amber de Sofía y Amber de Omar intercambian mensajes sobre el piloto. Cuando Omar da el visto bueno, el plan se actualiza en la página.',
      'Sofía’s Amber and Omar’s Amber exchange messages about the pilot. Once Omar approves, the plan is updated on the page.',
    ),
    alt: t(
      'Omar abre su chat de Amber y escribe en el campo de mensaje para preguntar qué propone Sofía para el piloto.',
      'Omar opens his Amber chat and uses the message field to ask what Sofía proposes for the pilot.',
    ),
  },
  miniapps: {
    title: t('Calculadora de comisiones', 'Commission calculator'),
    caption: t(
      'En equipo o por tu cuenta, pídele a Amber o a tus propios agentes que creen mini apps dentro de tus documentos. Puedes crear juegos o herramientas de trabajo, como esta calculadora de comisiones de ventas.',
      'Work as a team or on your own. Ask Amber or your own agents to build mini apps right inside your documents, from games to work tools like this sales commission calculator.',
    ),
    alt: t(
      'La calculadora estima que el equipo de ventas de Senda Digital ganará $19,200 MXN de comisión este mes. Vendió $480,000 MXN con una tasa del 4 % y alcanzó el 96 % de su meta.',
      'The calculator estimates MX$19,200 in commission for the Senda Digital sales team. They sold MX$480,000 at a 4% rate and reached 96% of their target.',
    ),
  },
};
const previews = {
  ...scenes,
  edicion: { title: t('Lo que escribió Codex', 'What Codex wrote') },
  intercambio: {
    title: t('El intercambio con Sofía', 'The exchange with Sofía'),
    alt: t(
      'En Amber, Omar ve la propuesta de Sofía, pregunta quién atenderá los fallos de pago y aprueba el piloto con cinco empresas después de que Sofía confirma quién dará soporte.',
      'In Amber, Omar reads Sofía’s proposal, asks who will handle failed payments, and approves the five-company pilot after Sofía confirms who will provide support.',
    ),
  },
  tareas: {
    title: t('Las tareas de Lucía', 'Lucía’s tasks'),
    alt: t(
      'Lucía consulta sus tareas y recordatorios para inscribirse a una carrera, hacer las compras y reservar hospedaje en París.',
      'Lucía checks her reminders to sign up for a race, buy groceries and book accommodation in Paris.',
    ),
  },
};
type SceneId = keyof typeof scenes;
type PreviewId = keyof typeof previews;
type DocumentPreviewId = 'proyectos' | 'agentes' | 'edicion';
type ScreenshotId = Exclude<PreviewId, DocumentPreviewId>;
let current: SceneId = 'proyectos';

function isDocumentPreview(id: PreviewId): id is DocumentPreviewId {
  return id === 'proyectos' || id === 'agentes' || id === 'edicion';
}

// Only the screenshot scenes need image URLs.
const screenshots = import.meta.glob<string>('./screens/{comisiones,tareas,amber}-*.webp',
  { eager: true, query: '?url', import: 'default' });
const screenshotNames = { amber: 'amber-chat', intercambio: 'amber', miniapps: 'comisiones', tareas: 'tareas' } satisfies Record<ScreenshotId, string>;

function isAmberScreenshot(id: ScreenshotId) {
  return id === 'amber' || id === 'intercambio';
}

function setImage(target: HTMLPictureElement, id: ScreenshotId) {
  const amber = isAmberScreenshot(id);
  const scale = amber ? 2 : 1;
  const scene = screenshotNames[id];
  const asset = id !== 'tareas' && document.documentElement.lang === 'en' ? scene + '-en' : scene;
  for (const source of target.querySelectorAll('source')) {
    const variant = source.dataset.variant!;
    const mobileSource = variant.startsWith('mobile');
    source.width = (mobileSource ? 390 : 1240) * scale;
    source.height = (mobileSource ? (amber ? 844 : 702) : 740) * scale;
    source.srcset = screenshots[`./screens/${asset}-${variant}.webp`];
  }
  const image = target.querySelector('img')!;
  image.width = 1240 * scale;
  image.height = 740 * scale;
  image.alt = previews[id].alt;
  image.src = screenshots[`./screens/${asset}-desktop-light.webp`];
}

const mobile = window.matchMedia(picture.querySelector<HTMLSourceElement>('[data-variant="mobile-light"]')!.media);
function updateLinks() {
  links.replaceChildren();
  if (current !== 'amber' || !amberReview.hidden) return;
  const [width, height] = mobile.matches ? [390, 844] : [1240, 740];
  function link(id: 'proyectos' | 'review', label: string, x: number, y: number, w: number, h: number) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', label);
    if (id === 'review') {
      button.setAttribute('aria-controls', amberReview.id);
      button.setAttribute('aria-expanded', 'false');
    }
    button.title = label;
    Object.assign(button.style, {
      left: 100 * x / width + '%', top: 100 * y / height + '%',
      width: 100 * w / width + '%', height: 100 * h / height + '%',
    });
    button.addEventListener('click', () => {
      if (id === 'review') return openAmberReview();
      const tab = document.querySelector<HTMLButtonElement>('#tab-' + id)!;
      select(tab);
      tab.focus({ preventScroll: true });
    });
    links.append(button);
  }
  link('proyectos', t('Cerrar la conversación', 'Close conversation'), mobile.matches ? 333 : 1165, mobile.matches ? 16 : 80, 42, 42);
  if (mobile.matches) link('review', t('Revisar propuesta', 'Review proposal'), 10, 106, 165, 39);
  else link('review', t('Revisar propuesta', 'Review proposal'), 1088, 145, 130, 39);
}

function setAmberReview(open: boolean) {
  amberReview.hidden = !open;
  if (open) picture.setAttribute('aria-hidden', 'true');
  else picture.removeAttribute('aria-hidden');
  amberReviewLink.setAttribute('aria-expanded', String(open));
  updateLinks();
}

function openAmberReview() {
  setAmberReview(true);
  amberBack.focus({ preventScroll: true });
}

amberReviewLink.addEventListener('click', openAmberReview);
amberBack.addEventListener('click', () => {
  setAmberReview(false);
  links.querySelector<HTMLButtonElement>('[aria-controls="amber-review"]')?.focus({ preventScroll: true });
});

const replyForm = amberReview.querySelector<HTMLFormElement>('form')!;
const reply = replyForm.querySelector('textarea')!;
const sendReply = replyForm.querySelector<HTMLButtonElement>('[data-reply]')!;
const reviewActions = replyForm.querySelector<HTMLElement>('.amber-review-actions')!;
const reviewStatus = amberReview.querySelector<HTMLElement>('[role="status"]')!;
const reviewPrompt = amberReview.querySelector<HTMLElement>('.amber-review-prompt')!;
const messages = amberReview.querySelector<HTMLElement>('.amber-review-messages')!;
reply.addEventListener('input', () => { sendReply.disabled = !reply.value.trim(); });
replyForm.addEventListener('submit', event => {
  event.preventDefault();
  const text = reply.value.trim();
  const decision = (event.submitter as HTMLButtonElement | null)?.dataset;
  if (!text && !decision?.status) return;
  const message = document.createElement('article');
  message.className = 'amber-review-message mine';
  const name = document.createElement('small');
  name.textContent = t('Tú', 'You') + ' · ' + (decision?.event ?? t('Respuesta', 'Reply'));
  message.append(name);
  if (text) {
    const body = document.createElement('p');
    body.textContent = text;
    message.append(body);
  }
  messages.append(message);
  if (decision?.status) {
    reviewStatus.textContent = decision.status;
    reviewActions.hidden = true;
    reviewPrompt.hidden = true;
  }
  replyForm.reset();
  sendReply.disabled = true;
  reply.focus();
});

mobile.addEventListener('change', updateLinks);
updateLinks();

function select(tab: HTMLButtonElement) {
  const id = tab.dataset.scene as SceneId;
  if (current === id) return;
  current = id;
  if (!amberReview.hidden) setAmberReview(false);
  for (const button of tabs) {
    button.setAttribute('aria-selected', String(button === tab));
    button.tabIndex = button === tab ? 0 : -1;
  }
  panel.setAttribute('aria-labelledby', tab.id);
  const documentPreview = isDocumentPreview(id);
  project.hidden = !documentPreview;
  picture.hidden = documentPreview;
  if (documentPreview) project.dataset.scene = id;
  else setImage(picture, id);
  updateLinks();
  caption.textContent = scenes[id].caption;
  for (const element of sceneContent) element.hidden = element.dataset.forScene !== id;
  if (!reducedMotion.matches) animate(documentPreview ? project : picture, { opacity: [.55, 1], scale: [1.01, 1] }, { duration: .3 });
}

for (const button of project.querySelectorAll<HTMLButtonElement>('[data-project-scene]')) {
  button.addEventListener('click', () => {
    const tab = tabs.find(tab => tab.dataset.scene === button.dataset.projectScene)!;
    select(tab);
    tab.focus({ preventScroll: true });
  });
}

for (const [index, tab] of tabs.entries()) {
  tab.addEventListener('click', () => select(tab));
  tab.addEventListener('keydown', event => {
    let next;
    switch (event.key) {
      case 'ArrowRight': next = (index + 1) % tabs.length; break;
      case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
      case 'Home': next = 0; break;
      case 'End': next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    tabs[next].focus();
    select(tabs[next]);
  });
}

const lightbox = document.querySelector<HTMLDialogElement>('.lightbox')!;
const enlarged = lightbox.querySelector<HTMLElement>('.lightbox-screen')!;
const zoom = lightbox.querySelector<HTMLButtonElement>('#zoom')!;
function preview(id: PreviewId) {
  let full: HTMLElement;
  if (isDocumentPreview(id)) {
    full = project.cloneNode(true) as HTMLElement;
    full.hidden = false;
    full.dataset.scene = id;
    full.querySelectorAll('button').forEach(button => button.replaceWith(button.textContent));
    full.querySelectorAll<HTMLElement>('[id]').forEach(author => {
      full.querySelector(`[aria-describedby="${author.id}"]`)?.setAttribute('aria-describedby', author.id + '-preview');
      author.id += '-preview';
    });
  } else {
    // Cloning an <img> with a src starts an extra desktop download in WebKit.
    const fullPicture = document.createElement('picture');
    for (const source of picture.querySelectorAll('source')) fullPicture.append(source.cloneNode());
    fullPicture.append(new Image());
    setImage(fullPicture, id);
    full = fullPicture;
  }
  lightbox.querySelector('h2')!.textContent = previews[id].title;
  enlarged.replaceChildren(full);
  lightbox.showModal();
  enlarged.scrollTo(0, 0);
  if (!reducedMotion.matches) animate(lightbox, { opacity: [0, 1], scale: [.98, 1] }, { duration: .2 });
}
panel.querySelector('.expand-screen')!.addEventListener('click', () => preview(current));
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-preview]')) {
  button.addEventListener('click', () => preview(button.dataset.preview as PreviewId));
}
lightbox.addEventListener('click', event => {
  if (event.target === lightbox) lightbox.close();
});
lightbox.addEventListener('close', () => {
  enlarged.replaceChildren();
  enlarged.classList.remove('zoomed');
  zoom.setAttribute('aria-pressed', 'false');
});
function toggleZoom(x = .5, y = .5) {
  const active = enlarged.classList.toggle('zoomed');
  zoom.setAttribute('aria-pressed', String(active));
  enlarged.scrollTo(x * enlarged.scrollWidth - enlarged.clientWidth / 2, y * enlarged.scrollHeight - enlarged.clientHeight / 2);
}
zoom.addEventListener('click', () => toggleZoom());
enlarged.addEventListener('click', event => {
  const bounds = enlarged.querySelector('img, .project-preview')!.getBoundingClientRect();
  toggleZoom((event.clientX - bounds.left) / bounds.width, (event.clientY - bounds.top) / bounds.height);
});
