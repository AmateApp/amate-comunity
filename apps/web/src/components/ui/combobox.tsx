'use client';

import { Combobox as Primitive } from '@base-ui/react/combobox';
import { Check } from 'lucide-react';

export const Combobox = Primitive.Root;

export function ComboboxInput(props: Primitive.Input.Props) {
  return <Primitive.Input data-slot="combobox-input" className="input" {...props} />;
}

export function ComboboxContent(props: Primitive.Popup.Props) {
  return (
    <Primitive.Portal>
      <Primitive.Positioner sideOffset={4} className="z-[110]">
        <Primitive.Popup
          data-slot="combobox-content"
          className="select-content w-(--anchor-width) max-w-(--available-width) overflow-hidden rounded-md border shadow-md"
          {...props}
        />
      </Primitive.Positioner>
    </Primitive.Portal>
  );
}

export function ComboboxList(props: Primitive.List.Props) {
  return (
    <Primitive.List
      data-slot="combobox-list"
      className="max-h-[min(15rem,var(--available-height))] overflow-y-auto p-1 data-empty:p-0"
      {...props}
    />
  );
}

export function ComboboxItem({ children, ...props }: Primitive.Item.Props) {
  return (
    <Primitive.Item
      data-slot="combobox-item"
      className="select-item flex items-center gap-2 rounded-sm px-2 py-1.5 text-sm"
      {...props}
    >
      {children}
      <Primitive.ItemIndicator className="ml-auto"><Check size={15} /></Primitive.ItemIndicator>
    </Primitive.Item>
  );
}

export function ComboboxEmpty(props: Primitive.Empty.Props) {
  return <Primitive.Empty data-slot="combobox-empty" className="px-2 text-sm not-empty:py-2" {...props} />;
}
