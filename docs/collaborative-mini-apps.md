# Collaborative mini apps

A saved app version has one shared space. Participants use their own Amate sessions on the same page. The page can be shared read-only. Readers can take part without permission to edit the page or app source.

## Try it

1. Insert an application block. Choose **Star duel** or **Live poll**, or ask Amber to create a collaborative app.
2. Have two different signed-in users open the same document. Select **Join** on each device. In the game, take a seat on each device. A third person can watch. In the poll, page editors see totals and can start a new round. A reader sees their own answer.
3. Expand the app to project it. **More options → Stop application** closes the connection for that view. Reloading and joining the same version recovers the participant's existing data.

A source edit starts a separate space. Restoring a previous version restores access to its latest saved data. History and Markdown contain the app reference, never a copy of activity data. Preview and anonymous publication cannot use the shared channel.

## Authoring

Declare `"capabilities": ["shared-state"]` in a format 1 manifest. Use `read_application_pattern` with `orbit` for alternating turns or `poll` for private submissions. The same API works for a group checklist, a backlog vote, a shared planning board or individual feedback.

`window.amate.shared` is null outside a joined document app. Always render a local explanation in that case. The channel provides three methods.

- `read()` resolves to a snapshot filtered for the current participant.
- `subscribe(receive, onError)` requests an initial snapshot, refreshes on changes, focus and reconnect, and returns an unsubscribe function. Closely spaced changes may produce a single refresh. This is a current view, not an event log.
- `write({scope, value, expectedRevision, managedRevision?, recipient?})` resolves to true after commit or false if a revision changed. Both results refresh subscribers. A rejected promise means that the operation could not be confirmed. Re-read before retrying.

A snapshot includes `me`, a random participant ID specific to this app version, and `canManage`, true for page editors and administrators. The channel does not supply names, email addresses or workspace account IDs. Each cell has a JSON `value` and integer `revision`. An untouched global cell is `{value: null, revision: 0}`. Individual cells are absent until first written. Use revision 0 for a missing cell.

| Write scope | Snapshot cell | Who can write | Who can read |
| --- | --- | --- | --- |
| `shared` | `shared` | Any participant | Everyone with page access |
| `managed` | `managed` | Editors | Everyone with page access |
| `entry` | `entries[me]` | The participant | Everyone with page access |
| `submission` | `submissions[me]` | The participant | That participant and all editors |
| `delivery` | `deliveries[recipient]` | Editors | That participant and all editors |

For feedback, use an existing participant ID from a submission or entry as the delivery recipient. A reader sees only their own keys in submissions and deliveries. Each write replaces one cell. A `null` value clears its contents and advances the revision. Use `managedRevision` to bind an action to a particular round or phase.

```tsx
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';

export default function CheckIn() {
  const room = window.amate.shared;
  const [view, setView] = useState(null);
  const [message, setMessage] = useState('');
  useEffect(() => room?.subscribe(setView, () => setMessage('Could not sync.')), []);
  if (!room) return <p>Open the document and select Join.</p>;
  if (!view) return <p>{message || 'Connecting…'}</p>;
  const mine = view.entries[view.me];
  const count = Object.values(view.entries).filter(cell => cell.value === true).length;
  async function toggle() {
    try {
      const applied = await room.write({
        scope: 'entry', expectedRevision: mine?.revision ?? 0, value: mine?.value !== true,
      });
      setMessage(applied ? '' : 'Your response changed on another device. Check it again.');
    } catch { setMessage('Could not confirm your response.'); }
  }
  return <div>
    <Button onClick={toggle}>{mine?.value === true ? 'Withdraw' : 'Ready'}</Button>
    <p role="status">{count} ready. {message}</p>
  </div>;
}
```

## Trust and limits

The server checks page access, the active block and source version, the declared capability, write ownership and revisions on each operation. Participant updates use the live document mutex and PostgreSQL. The WebSocket carries a change notice after commit. Each frame reads its own authorized snapshot through the host. Agents can generate source but cannot read or write these runtime cells.

Treat app source as visible to readers and participant values as untrusted input. Joining allows the app to use the participant's privileges, including editor privileges. Review the source before handling sensitive information. Code can reshare data it receives. UI rules such as turn order and one vote per round are for cooperative use. Do not rely on client code for exam integrity, authentication, payouts or access to confidential records. Never put credentials or a private database in source, personal storage or shared cells. There is no direct access to other pages, network services or private database rows.

The default value limit is 16 KiB for each global cell and 1 KiB per individual cell. The configured `stateBytes` can lower these limits. The entire editor snapshot must fit within `messageBytes` (64 KiB by default), including JSON escaping and framing. Oversized writes roll back. Prefer small records and discrete actions over high-frequency updates.
