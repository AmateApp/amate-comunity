'use client';

import dynamic from 'next/dynamic';
import type { CompanionSetup } from '@amate/db';
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { CompanionNameContext } from '@/i18n/client';
import type { CompanionProfile } from '@/lib/scriba/companion-profile';
import { request } from '../workspace/types';

const CompanionWelcome = dynamic(() => import('./companion-welcome').then(module => module.CompanionWelcome));
const ProfileContext = createContext<{
  profile: CompanionProfile;
  saveSetup: (setup: CompanionSetup) => void;
  saveName: (name: string) => Promise<void>;
} | null>(null);

export function useCompanionProfile() {
  const context = useContext(ProfileContext);
  if (!context) throw new Error('Companion profile is unavailable.');
  return context;
}

export function CompanionEntry({ initial, children }: { initial: CompanionProfile; children: ReactNode }) {
  const [profile, setProfile] = useState(initial);
  const saveName = useCallback(async (name: string) => {
    const saved = await request<CompanionProfile>('/api/companion', { method: 'PATCH', body: JSON.stringify({ name }) });
    setProfile(saved);
  }, []);
  const saveSetup = useCallback((setup: CompanionSetup) => setProfile(current => ({ ...current, setup })), []);
  return <ProfileContext.Provider value={{ profile, saveName, saveSetup }}>
    <CompanionNameContext.Provider value={profile.name}>
      <div id="companion-scope" data-companion-name={profile.name ?? undefined} style={{ display: 'contents' }}>
        {profile.setupWorkspaceId
          ? <CompanionWelcome workspace={profile.setupWorkspaceId} onComplete={() => setProfile(current => ({ ...current, setupWorkspaceId: null }))} />
          : children}
      </div>
    </CompanionNameContext.Provider>
  </ProfileContext.Provider>;
}
