'use client';

import { useEffect, useState } from 'react';

const usageEvent = (workspace: string) => 'amate-usage-changed:' + workspace;

export function notifyUsageChanged(workspace: string) {
  window.dispatchEvent(new Event(usageEvent(workspace)));
}

// Only mounted usage panels fetch an update. An idle panel needs just one timer
// for the next server-defined reset, regardless of the viewer's time zone.
export function useUsageRevision(workspace: string, resetsAt?: string) {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    const event = usageEvent(workspace);
    const delay = resetsAt ? Date.parse(resetsAt) - Date.now() : 0;
    const timer = delay > 0 ? window.setTimeout(refresh, delay + 1000) : undefined;
    window.addEventListener(event, refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(event, refresh);
    };
  }, [workspace, resetsAt]);
  return revision;
}
