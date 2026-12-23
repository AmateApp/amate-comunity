'use client';

import { useId } from 'react';
import { useT } from '@/i18n/client';
import { cn } from '@/lib/utils';
import { authInputClass } from './auth-frame';
import { PasswordInput } from './ui/password-input';

const labels = {
  password: {
    field: 'Contraseña',
    show: 'Mostrar contraseña',
    hide: 'Ocultar contraseña',
  },
  confirmPassword: {
    field: 'Confirmar contraseña',
    show: 'Mostrar confirmación de contraseña',
    hide: 'Ocultar confirmación de contraseña',
  },
};

type PasswordFieldProps = {
  name: keyof typeof labels;
  autoComplete: 'current-password' | 'new-password';
  minLength?: number;
  'aria-describedby'?: string;
};

export function AuthPasswordField({ name, ...inputProps }: PasswordFieldProps) {
  const t = useT();
  const id = useId();
  const label = labels[name];

  return (
    <div className="text-base">
      <label htmlFor={id} className="mb-1 block">{t(label.field)}</label>
      <PasswordInput
        {...inputProps}
        id={id}
        name={name}
        required
        maxLength={128}
        className={cn(authInputClass, 'mt-0')}
        showLabel={t(label.show)}
        hideLabel={t(label.hide)}
      />
    </div>
  );
}
