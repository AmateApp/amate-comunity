"use client";


import { useT } from "@/i18n/client";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ComponentPropsWithoutRef, ReactElement, ReactNode } from "react";

export function Dialog({ open, onOpenChange, title, description, children, className = "", closeButton, onCloseAutoFocus, onEscapeKeyDown }: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
  closeButton?: ReactElement;
  onCloseAutoFocus?: ComponentPropsWithoutRef<typeof DialogPrimitive.Content>["onCloseAutoFocus"];
  onEscapeKeyDown?: ComponentPropsWithoutRef<typeof DialogPrimitive.Content>["onEscapeKeyDown"];
}) {
  const t = useT();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="dialog-overlay" />
        <DialogPrimitive.Content className={`dialog-content ${className}`} onCloseAutoFocus={onCloseAutoFocus} onEscapeKeyDown={onEscapeKeyDown}>
          <div className="dialog-heading">
            <div><DialogPrimitive.Title className="dialog-title">{title}</DialogPrimitive.Title>
              <DialogPrimitive.Description className={description ? "dialog-description" : "sr-only"}>{description || title}</DialogPrimitive.Description>
            </div>
            <DialogPrimitive.Close asChild={Boolean(closeButton)} className="icon-button" aria-label={t("Cerrar")}>{closeButton ?? <X size={18} />}</DialogPrimitive.Close>
          </div>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
