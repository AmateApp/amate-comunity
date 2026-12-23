'use client';

import { Eye, EyeOff } from 'lucide-react';
import { useState, type ComponentProps } from 'react';
import { cn } from '@/lib/utils';

type PasswordInputProps = Omit<ComponentProps<'input'>, 'id' | 'type'> & {
  id: string;
  showLabel: string;
  hideLabel: string;
};

export function PasswordInput({ id, showLabel, hideLabel, className, ...inputProps }: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  const action = visible ? hideLabel : showLabel;
  const Icon = visible ? EyeOff : Eye;

  return (
    <div className="relative grid">
      <input
        {...inputProps}
        id={id}
        type={visible ? 'text' : 'password'}
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        className={cn(className, 'pr-12! [&::-ms-reveal]:hidden')}
      />
      <button
        type="button"
        disabled={inputProps.disabled}
        aria-controls={id}
        aria-label={action}
        title={action}
        onClick={() => setVisible(value => !value)}
        className="absolute inset-y-px right-px flex w-11 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:text-foreground"
      >
        <Icon size={18} aria-hidden="true" />
      </button>
    </div>
  );
}
