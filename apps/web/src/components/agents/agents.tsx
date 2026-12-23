'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useT } from '@/i18n/client';
import { scribaPath } from '@/lib/workspace-links';
import { CompanionMark } from '../brand-mark';
import { McpSetup } from '../workspace/mcp-setup';
import { ConnectedAgents } from './connected-agents';
import './agents.css';

type Notify = (message: string, error?: boolean) => void;

/** Who writes alongside the people of a workspace: Amber and the agents connected through MCP. */
export function Agents({ workspace, member, notify }: { workspace: string; member: boolean; notify: Notify }) {
  const t = useT();
  const [connecting, setConnecting] = useState(false);
  const [connected, setConnected] = useState('');
  return <Tabs value={connecting ? 'connect' : 'mine'} className="agents-tabs" onValueChange={value => {
    setConnected('');
    setConnecting(value === 'connect');
  }}>
    <TabsList aria-label={t('Agentes')}>
      <TabsTrigger value="mine">{t('Tus agentes')}</TabsTrigger>
      <TabsTrigger value="connect">{t('Conectar nuevo')}</TabsTrigger>
    </TabsList>
    <TabsContent value="mine" keepMounted>
      {member && <section className="agents-card">
        <h2 className="agents-companion-name"><CompanionMark size={21} />{t('Ambar')}</h2>
        <p>{t('Elige el modelo y la cuenta que usas en tus conversaciones privadas.')}</p>
        <Link className="text-link" href={scribaPath(workspace)}>{t('Configurar Ambar')}</Link>
      </section>}
      <ConnectedAgents notify={notify} connecting={connecting} onConnected={setConnected} />
    </TabsContent>
    <TabsContent value="connect" className="agents-card">
      <McpSetup notify={notify} connected={connected} />
    </TabsContent>
  </Tabs>;
}
