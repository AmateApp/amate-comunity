'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { LanguageToggle, useT } from '@/i18n/client';
import { useCommunity } from '../community';
import { BrandSymbol, CompanionMark } from '../brand-mark';
import { BrandEntrance } from '../brand-motion/brand-entrance';
import { useCompanionProfile } from './companion-entry';
import { CompanionNameField } from './companion-name-field';
import { PersonalScribaSettings } from './personal-settings';
import { DatabaseSetup } from './database-setup';
import { StorageSetup } from './storage-setup';
import { ConnectSetup } from './connect-setup';
import { InstallApp, useInstalledApp } from './install-app';
import './companion-welcome.css';

export function CompanionWelcome({ workspace, onComplete }: { workspace: string; onComplete: () => void }) {
  const t = useT();
  const community = useCommunity();
  const { profile, saveSetup } = useCompanionProfile();
  const [step, setStep] = useState(!profile.name ? 1 : !profile.setup?.storage ? 2 : !profile.setup.connect ? 4 : 5);
  const installed = useInstalledApp();
  const titles = [t('¿Cómo se llama tu compañero?'), t('Elige la base de datos'), t('¿Dónde guardarás tus documentos?'), t('Configura Amate Connect'), t('Elige un motor de IA'), t('Instala Amate en tu dispositivo')];
  const total = installed && step < 6 ? 5 : titles.length;
  const intros = [
    t('En Amate, personas y agentes leen y escriben juntos. Tu compañero puede buscar en tus páginas y preparar un borrador contigo.'),
    t('Esta elección afecta a todo el servidor. Puedes conservar la configuración actual y migrar después desde Configuración.'),
    t('Elige dónde guardar las páginas de tu espacio personal. Puedes cambiarlo después en Configuración → Almacenamiento.'),
    t('Decide cómo se conectarán Dots, Duet, Muse y otros agentes a tu espacio.'),
    t('Elige cómo se procesarán tus conversaciones en tu espacio personal. Puedes cambiarlo después en Configuración.'),
    t('Abre Amate desde su propio icono y trabaja en una ventana independiente. Tus documentos seguirán en el mismo servidor.'),
  ];
  const [notice, setNotice] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [step]);
  useEffect(() => {
    if (step === 6 && installed) onComplete();
  }, [step, installed, onComplete]);
  return <div className="companion-welcome">
    <header><BrandEntrance size={48} /><LanguageToggle /></header>
    <main aria-labelledby="companion-welcome-heading">
      <div className="companion-progress">
        <span>{t('Paso {{step}} de {{total}}', { step, total })}</span>
        <span aria-hidden="true">{titles.slice(0, total).map((title, i) => <i key={title} className={i < step ? 'current' : ''} />)}</span>
      </div>
      {step === 6 ? <div className="install-app-icon"><BrandSymbol size={52} /></div> : step === 1 ? <CompanionMark size={80} /> : <div className="companion-signature"><CompanionMark size={24} /><strong>{profile.name}</strong></div>}
      <h1 ref={heading} tabIndex={-1} id="companion-welcome-heading">
        {titles[step - 1]}
      </h1>
      <p className="companion-intro">{intros[step - 1]}</p>
      {step === 1 && <CompanionNameField onContinue={() => setStep(2)} />}
      {step === 1 && community && <p className="setup-note mt-4">{community.mailbox
        ? <a className="underline" href={community.mailbox} target="_blank" rel="noreferrer">{t('Correo de desarrollo · Abrir Mailpit')}</a>
        : t('El correo de Amate Server está configurado.')}</p>}
      {step === 2 && <DatabaseSetup onContinue={() => setStep(3)} />}
      {step === 3 && <StorageSetup workspace={workspace} welcome current={profile.setup?.storage}
        onSaved={setup => { saveSetup(setup); setStep(4); }} />}
      {step === 4 && <ConnectSetup workspace={workspace} current={profile.setup?.connect}
        onSaved={setup => { saveSetup(setup); setStep(5); }} />}
      {step === 5 && <>
        {notice && <p className="companion-notice" role="status">{notice}</p>}
        <PersonalScribaSettings workspace={workspace} notify={setNotice} onComplete={() => installed ? onComplete() : setStep(6)} />
      </>}
      {step === 6 && <InstallApp onComplete={onComplete} />}
      {step > 1 && step < 6 && <button className="companion-back" onClick={() => { setNotice(''); setStep(step - 1); }}>
        <ArrowLeft size={15} aria-hidden="true" />{t('Volver')}
      </button>}
    </main>
  </div>;
}
