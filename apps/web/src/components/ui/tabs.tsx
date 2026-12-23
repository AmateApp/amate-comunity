'use client';

import { Tabs as TabsPrimitive } from '@base-ui/react/tabs';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export function Tabs(props: ComponentProps<typeof TabsPrimitive.Root>) {
  return <TabsPrimitive.Root data-slot="tabs" {...props} />;
}

export function TabsList({ className, ...props }: ComponentProps<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List data-slot="tabs-list"
    className={cn('flex gap-2 border-b border-border bg-transparent', className)} {...props} />;
}

export function TabsTrigger({ className, ...props }: ComponentProps<typeof TabsPrimitive.Tab>) {
  return <TabsPrimitive.Tab data-slot="tabs-trigger"
    className={cn('shrink-0 border-b-2 border-transparent bg-transparent px-3 py-2 text-sm text-muted-foreground hover:text-foreground focus-visible:-outline-offset-2 data-active:border-primary data-active:text-foreground', className)}
    {...props} />;
}

export function TabsContent(props: ComponentProps<typeof TabsPrimitive.Panel>) {
  return <TabsPrimitive.Panel data-slot="tabs-content" {...props} />;
}
