import { t } from './locale';

const board = document.querySelector<HTMLElement>('.priority-app')!;
const reset = board.querySelector<HTMLButtonElement>('.priority-reset')!;
const next = board.querySelector<HTMLElement>('.priority-summary strong')!;
const status = board.querySelector<HTMLElement>('.priority-status')!;
const zones = [...board.querySelectorAll<HTMLElement>('[data-priority-zone]')].map(element => ({
  element,
  heading: element.querySelector('h4')!,
  target: element.querySelector<HTMLButtonElement>('h4 button')!,
  tasks: element.querySelector('ul')!,
}));
const cards = [...board.querySelectorAll<HTMLButtonElement>('.priority-card')].map(button => ({
  button, item: button.closest('li')!, home: button.closest('ul')!,
}));
let selected: HTMLButtonElement | undefined;
let dragged: HTMLButtonElement | undefined;

function select(button?: HTMLButtonElement) {
  selected?.setAttribute('aria-pressed', 'false');
  selected = button;
  selected?.setAttribute('aria-pressed', 'true');
  board.toggleAttribute('data-task-selected', !!button);
  for (const zone of zones) zone.target.disabled = !button;
}

function update() {
  for (const { heading, tasks } of zones) heading.dataset.count = String(tasks.children.length);
  next.textContent = board.querySelector('[data-priority-zone="now"] .priority-card')?.textContent ??
    t('Sin tareas para hacer ahora', 'No tasks to do now');
}

function move(button: HTMLButtonElement, zone: typeof zones[number]) {
  const task = cards.find(card => card.button === button)!;
  if (task.item.parentElement !== zone.tasks) {
    zone.tasks.append(task.item);
    reset.disabled = false;
  }
  select();
  update();
  status.textContent = t(
    `${button.textContent} está en «${zone.target.textContent}».`,
    `${button.textContent} is in “${zone.target.textContent}.”`,
  );
  button.focus({ preventScroll: true });
}

for (const { button } of cards) {
  button.disabled = false;
  button.draggable = true;
  button.addEventListener('click', () => select(selected === button ? undefined : button));
  button.addEventListener('dragstart', event => {
    if (!event.dataTransfer) return;
    dragged = button;
    select(button);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', button.textContent);
  });
  button.addEventListener('dragend', () => {
    dragged = undefined;
    for (const { element } of zones) element.removeAttribute('data-drag-over');
  });
}

for (const zone of zones) {
  zone.target.addEventListener('click', () => { if (selected) move(selected, zone); });
  zone.element.addEventListener('dragover', event => {
    if (!dragged) return;
    event.preventDefault();
    zone.element.setAttribute('data-drag-over', '');
  });
  zone.element.addEventListener('dragleave', event => {
    if (!(event.relatedTarget instanceof Node) || !zone.element.contains(event.relatedTarget)) {
      zone.element.removeAttribute('data-drag-over');
    }
  });
  zone.element.addEventListener('drop', event => {
    if (!dragged) return;
    event.preventDefault();
    zone.element.removeAttribute('data-drag-over');
    move(dragged, zone);
  });
}

reset.addEventListener('click', () => {
  for (const card of cards) card.home.append(card.item);
  select();
  update();
  reset.disabled = true;
  status.textContent = t('Se restablecieron las prioridades.', 'Priorities reset.');
  cards[0].button.focus({ preventScroll: true });
});

update();
