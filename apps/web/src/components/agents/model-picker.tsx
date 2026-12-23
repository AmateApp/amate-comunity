'use client';

import { useT, clientLocale } from '@/i18n/client';
import { SelectField, SelectItem } from '../ui/select';
import type { ModelRate } from '../usage/settings-types';

export function AgentModelPicker({
  model,
  rates,
  currency,
  modelError,
  onModels,
  onChange,
}: {
  model: string;
  rates: ModelRate[];
  currency: string;
  modelError: string;
  onModels: () => void;
  onChange: (model: string) => void;
}) {
  const t = useT();
  const provider = model.split('/')[0];
  const brands = [...new Set([provider, ...rates.map((r) => r.id.split('/')[0])])].filter(Boolean).sort();
  const rate = rates.find((r) => r.id === model);
  const money = (amount: number) =>
    new Intl.NumberFormat(clientLocale(), { style: 'currency', currency, maximumFractionDigits: 5 }).format(
      amount,
    );
  return (
    <>
      <label>
        {t('Proveedor')}
        <SelectField
          value={provider}
          disabled={!rates.length}
          onValueChange={(value) => {
            const next = rates.find((r) => r.id.split('/')[0] === value);
            if (next) onChange(next.id);
          }}
        >
          {brands.map((p) => (
            <SelectItem key={p} value={p}>
              {p}
            </SelectItem>
          ))}
        </SelectField>
      </label>
      <label>
        {t('Modelo')}
        <SelectField value={model} disabled={!rates.length} onValueChange={(value) => onChange(value)}>
          {!rate && model && <SelectItem value={model}>{model}</SelectItem>}
          {rates
            .filter((r) => r.id.split('/')[0] === provider)
            .map((r) => (
              <SelectItem key={r.id} value={r.id}>
                {r.name}
              </SelectItem>
            ))}
        </SelectField>
      </label>
      {rate ? (
        <section className="node-prices">
          <strong>
            {t('Precio por millón de tokens')} · {currency}
          </strong>
          <div>
            {t('Entrada')}
            <b>{money(rate.inputPerMillion)}</b>
          </div>
          <div>
            {t('Salida')}
            <b>{money(rate.outputPerMillion)}</b>
          </div>
        </section>
      ) : (
        <p role="status">
          {modelError || t('Cargando modelos…')}{' '}
          {modelError && (
            <button type="button" className="text-link" onClick={onModels}>
              {t('Reintentar')}
            </button>
          )}
        </p>
      )}
    </>
  );
}
