import { APP_UI_CATALOG, type AppSource } from '@amate/editor/application';
import { collaborativePatterns } from './collaborative-patterns';
import { format } from '../../i18n/messages';
import type { Locale } from '../../i18n/locale';

const patterns = {
  ...collaborativePatterns,
  calculator: {
    title: 'Simulador de ingresos',
    labels: { title: 'Tu escenario mensual', intro: 'Ajusta los valores y compara el resultado.', group: 'Supuestos',
      users: 'Usuarios de pago', price: 'Precio por usuario', costs: 'Costos mensuales', revenue: 'Ingresos mensuales',
      net: 'Resultado mensual', breakEven: 'Usuarios para cubrir costos', reset: 'Restablecer', unit: 'Pesos mexicanos · MXN', results: 'Resultados' },
    code: `import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Slider } from '@/components/ui/slider';
import { AppLayout, FieldGroup, ResultPanel, Metric, useAppLanguage } from '@/components/ui/composition';

export default function App() {
  const language = useAppLanguage(), t = labels[language];
  const [values, setValues] = useState({ users: 250, price: 99, costs: 2500 });
  const money = new Intl.NumberFormat(language === 'es' ? 'es-MX' : 'en-US', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 });
  const limits = { users: [0, 1000, 1], price: [1, 500, 1], costs: [0, 20000, 100] };
  const revenue = values.users * values.price;
  return <AppLayout title={t.title} description={t.intro} footer={<><Button variant="link" onClick={() => setValues({ users:250, price:99, costs:2500 })}>{t.reset}</Button><small>{t.unit}</small></>}>
    <FieldGroup title={t.group}>{Object.entries(limits).map(([key, [min, max, step]]) => <div key={key}>
      <div className="app-range-label"><Label id={key + "-label"}>{t[key]}</Label><output htmlFor={key}>{key === 'users' ? values[key] : money.format(values[key])}</output></div>
      <Slider id={key} aria-labelledby={key + "-label"} min={min} max={max} step={step} value={[values[key]]} onValueChange={([value]) => setValues({ ...values, [key]: value })}/>
    </div>)}</FieldGroup>
    <ResultPanel title={t.results}><Metric primary label={t.revenue} value={money.format(revenue)}/>
      <Metric label={t.net} value={money.format(revenue - values.costs)}/><Metric label={t.breakEven} value={Math.ceil(values.costs / values.price)}/></ResultPanel>
  </AppLayout>;
}`,
  },
  form: {
    title: 'Registro de asistentes',
    labels: { title: 'Registro de asistentes', intro: 'Añade participantes a la lista de esta sesión.', group: 'Datos de la persona',
      name: 'Nombre completo', email: 'Correo electrónico', hint: 'Usaremos el correo para distinguir a cada participante.', add: 'Añadir participante',
      total: 'Personas registradas', empty: 'La lista está vacía.', invalid: 'Escribe un nombre y un correo válido.', duplicate: 'Este correo ya está en la lista.',
      saved: 'Participante añadido.', results: 'Lista de participantes' },
    code: `import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { AppLayout, FieldGroup, ResultPanel, Metric, AppMessage, useAppLanguage } from '@/components/ui/composition';

export default function App() {
  const t = labels[useAppLanguage()];
  const fields = useRef(null);
  const [people, setPeople] = useState([]), [notice, setNotice] = useState('');
  function add() {
    const form = fields.current, name = form.elements.person.value.trim(), email = form.elements.email.value.trim().toLowerCase();
    if (!name || !form.elements.email.validity.valid) {
      setNotice('invalid'); (name ? form.elements.email : form.elements.person).focus(); return;
    }
    if (people.some(person => person.email === email)) { setNotice('duplicate'); form.elements.email.focus(); return; }
    setPeople([...people, { name, email }]); setNotice('saved'); form.reset();
  }
  return <AppLayout title={t.title} description={t.intro}>
    <form ref={fields} aria-label={t.group} onSubmit={event => event.preventDefault()} onKeyDown={event => {
      if (event.key === 'Enter' && event.target.tagName === 'INPUT' && !event.nativeEvent.isComposing) {
        event.preventDefault(); if (!event.repeat) add();
      }
    }} noValidate><FieldGroup title={t.group}>
      <div><Label htmlFor="person">{t.name}</Label><Input id="person" name="person" required maxLength={100}/></div>
      <div><Label htmlFor="email">{t.email}</Label><Input type="email" id="email" name="email" required aria-describedby="hint"/>
        <small id="hint">{t.hint}</small></div>
      <Button type="button" onClick={add}>{t.add}</Button>{notice && <AppMessage error={notice !== 'saved'}>{t[notice]}</AppMessage>}
    </FieldGroup></form>
    <ResultPanel title={t.results}><Metric primary label={t.total} value={people.length}/>
      {people.length ? <ul>{people.map(person => <li key={person.email}>{person.name} · {person.email}</li>)}</ul> : <AppMessage>{t.empty}</AppMessage>}
    </ResultPanel>
  </AppLayout>;
}`,
  },
  comparator: {
    title: 'Comparador de planes',
    labels: { title: 'Compara dos planes', intro: 'Calcula el costo anual de cada opción.', group: 'Cuota mensual por plan',
      a: 'Plan A', b: 'Plan B', annual: 'Costo anual', difference: 'Diferencia anual',
      invalid: 'Escribe dos importes positivos o cero.', results: 'Comparación de costos', unit: 'Pesos mexicanos · MXN' },
    code: `import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AppLayout, FieldGroup, Metric, ResultPanel, AppMessage, useAppLanguage } from '@/components/ui/composition';

export default function App() {
  const language = useAppLanguage(), t = labels[language];
  const [fees, setFees] = useState({ a:'89', b:'119' });
  const money = new Intl.NumberFormat(language === 'es' ? 'es-MX' : 'en-US', { style:'currency', currency:'MXN' });
  const valid = Object.values(fees).every(v => v.trim() !== '' && Number.isFinite(Number(v) * 12) && Number(v) >= 0);
  return <AppLayout title={t.title} description={t.intro} footer={<small>{t.unit}</small>}>
    <FieldGroup title={t.group}>{['a','b'].map(key => <div key={key}><Label htmlFor={key}>{t[key]}</Label>
      <Input id={key} type="number" min="0" step="0.01" value={fees[key]} onChange={e => setFees({ ...fees, [key]:e.target.value })}/></div>)}</FieldGroup>
    <ResultPanel title={t.results}>{valid ? <><Metric primary label={t.difference} value={money.format(Math.abs(fees.a - fees.b) * 12)}/>
      <table className="app-comparison"><caption>{t.annual}</caption><thead><tr><th scope="col">{t.a}</th><th scope="col">{t.b}</th></tr></thead>
      <tbody><tr><td>{money.format(fees.a * 12)}</td><td>{money.format(fees.b * 12)}</td></tr></tbody></table></> : <AppMessage error>{t.invalid}</AppMessage>}</ResultPanel>
  </AppLayout>;
}`,
  },
} as const;

export const applicationPatterns = ['calculator', 'form', 'comparator', 'poll', 'orbit'] as const;
export function applicationPattern(pattern: typeof applicationPatterns[number], locale: Locale): AppSource {
  const { title, labels, code } = patterns[pattern];
  const translations = Object.fromEntries((['es', 'en'] as const).map(language => [language,
    Object.fromEntries(Object.entries(labels).map(([key, value]) => [key, format(language, value)]))]));
  return { format: 1, title: format(locale, title), entry: 'App.tsx', dependencies: APP_UI_CATALOG, capabilities: Object.hasOwn(collaborativePatterns, pattern) ? ['shared-state'] : [],
    files: [{ path: 'App.tsx', content: code + '\n\nconst labels = ' + JSON.stringify(translations, null, 2) + ';\n' }] };
}
