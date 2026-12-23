'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DeliveryError, drain, exchangeApi, openDevice, type ExchangeDevice, type pendingMessages } from '@/lib/scriba/exchanges/client';
import { useSounds } from '../workspace/notification-sounds';
import type { MailSummary } from '@/lib/scriba/exchanges/protocol';

export function useExchangeMailbox(workspace: string, userId: string) {
  const url = '/api/workspaces/' + workspace + '/scriba/exchanges';
  const [device, setDevice] = useState<ExchangeDevice>(), [unread, setUnread] = useState(0), [last, setLast] = useState(0);
  const [pending, setPending] = useState<Awaited<ReturnType<typeof pendingMessages>>>([]), [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0), [pulse, setPulse] = useState(false);
  const [from, setFrom] = useState<string>();
  const [pendingReviewId, setPendingReviewId] = useState<string | null>();
  const { enabled, setEnabled, notify } = useSounds();
  const sound = enabled('message');
  const latest = useRef<number | null>(null);
  const revision = useRef(0);
  const onRead = useCallback((info: MailSummary) => {
    revision.current++; setUnread(info.unread); setLast(info.last); setFrom(info.from); setPendingReviewId(info.pendingReviewId);
  }, []);
  const reload = useCallback(() => setRefresh(n => n + 1), []);
  useEffect(() => {
    let alive = true, running = false, readyAt = 0, lastPoll = 0, own: ExchangeDevice | undefined;
    async function poll() {
      if (!alive || running || (document.visibilityState === 'hidden' && Date.now() - lastPoll < 25000)) return;
      lastPoll = Date.now();
      running = true;
      try {
        if (!own || Date.now() - readyAt > 60000) { own = await openDevice(workspace, userId); readyAt = Date.now(); }
        const queued = await drain(own);
        const beforeRead = revision.current;
        const info = await exchangeApi<MailSummary>(url, '?summary&forDevice=' + own.device.id);
        if (!alive) return;
        setDevice(own); setPending(queued); setError('');
        if (revision.current !== beforeRead) return;
        setUnread(info.unread); setLast(info.last); setFrom(info.from); setPendingReviewId(info.pendingReviewId);
        if (latest.current !== null && info.incoming > latest.current) {
          setPulse(true);
          notify('message', workspace + ':' + info.incoming);
        }
        latest.current = Math.max(latest.current ?? 0, info.last);
      } catch (e) {
        if (alive) {
          setError((e as Error).message);
          if (e instanceof DeliveryError && ['forbidden', 'not_found', 'device_revoked'].includes(e.code)) { setDevice(undefined); setPending([]); setUnread(0); setFrom(undefined); setPendingReviewId(null); }
        }
      }
      finally { running = false; }
    }
    void poll();
    const timer = setInterval(() => void poll(), 5000);
    const visible = () => { void poll(); };
    window.addEventListener('online', visible); document.addEventListener('visibilitychange', visible);
    return () => { alive = false; clearInterval(timer); window.removeEventListener('online', visible); document.removeEventListener('visibilitychange', visible); };
  }, [url, workspace, userId, refresh, notify]);
  useEffect(() => { if (pulse) { const timer = setTimeout(() => setPulse(false), 1800); return () => clearTimeout(timer); } }, [pulse]);
  return { url, device, unread, last, from, pendingReviewId, pending, error, pulse, sound, reload, onRead,
    toggleSound: () => setEnabled('message', !sound) };
}
export type Mailbox = ReturnType<typeof useExchangeMailbox>;
