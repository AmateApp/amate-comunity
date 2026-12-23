'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { communitySettings } from '@/lib/community';

type Settings = ReturnType<typeof communitySettings> | null;
const Community = createContext<Settings>(null);

export function CommunityProvider({ settings, children }: { settings: Settings; children: ReactNode }) {
  return <Community.Provider value={settings}>{children}</Community.Provider>;
}

export const useCommunity = () => useContext(Community);
