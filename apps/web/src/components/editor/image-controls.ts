import { clientT } from '@/i18n/client';
import { DocumentImage } from '@amate/editor';

const alignments = [
  { value: 'left', label: 'Alinear imagen a la izquierda' },
  { value: 'center', label: 'Centrar imagen' },
  { value: 'right', label: 'Alinear imagen a la derecha' },
] as const;

export const ClientImage = DocumentImage.extend({
  addNodeView() {
    const createView = this.parent?.();
    if (!createView) return null;

    return props => {
      const view = createView(props);
      if (!props.editor.isEditable || !(view.dom instanceof HTMLElement)) return view;
      const wrapper = view.dom.querySelector('[data-resize-wrapper]');
      if (!wrapper) return view;

      const toolbar = document.createElement('div');
      toolbar.className = 'image-controls';
      toolbar.contentEditable = 'false';
      toolbar.setAttribute('role', 'group');
      toolbar.setAttribute('aria-label', clientT('Alineación de la imagen'));

      let alignment = props.node.attrs.align;
      const buttons = alignments.map(({ value, label }) => {
        const button = document.createElement('button');
        const icon = document.createElement('span');
        button.type = 'button';
        button.dataset.imagePosition = value;
        button.title = clientT(label);
        button.setAttribute('aria-label', button.title);
        icon.setAttribute('aria-hidden', 'true');
        button.append(icon);
        button.addEventListener('mousedown', event => event.preventDefault());
        button.addEventListener('click', () => {
          const position = props.getPos();
          if (position === undefined || !props.editor.isEditable) return;
          props.editor.chain().setNodeSelection(position).updateAttributes('image', { align: value }).run();
        });
        toolbar.append(button);
        return button;
      });

      const updateButtons = () => {
        for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.imagePosition === (alignment ?? 'left')));
      };
      updateButtons();
      wrapper.append(toolbar);

      const update = view.update?.bind(view);
      if (update) view.update = (node, ...rest) => {
        if (!update(node, ...rest)) return false;
        alignment = node.attrs.align;
        updateButtons();
        return true;
      };

      const stopEvent = view.stopEvent?.bind(view);
      view.stopEvent = event => (event.target instanceof Node && toolbar.contains(event.target)) || Boolean(stopEvent?.(event));
      return view;
    };
  },
});
