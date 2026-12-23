# Offline reading

Choose **Download for offline reading** from a page or folder menu. Downloading a page saves only that page. A folder includes its subfolders and descendant pages. The tree marks downloaded items. Use **Update download** while connected to replace a copy with the latest content.

Open **Downloads** to search by title, read a dated copy or free local space. Removing a download leaves workspace documents untouched. These read-only copies stay separate from Yjs and IndexedDB edits in an already open document. Amate never submits them as document edits.

## Starting offline

Without a network, the service worker routes `/` and `/app` to `/offline.html`, preserving the requested document. Missing pages show an unavailable state with access to the rest of the library. The reader works without a WebSocket or the Next.js editor.

The cached reader includes public HTML, CSS, JavaScript, both logo variants, the favicon and local fonts. Before committing a download the app checks and restores that shell if the browser evicted it.

## Content and storage limits

- Amate renders HTML from the shared editor schema and uses native gzip when available. Browsers without compression store plain HTML.
- Pages and images are deduplicated across downloads. Removing the last reference releases the corresponding data.
- Images are optional. Compatible files are resized to a maximum dimension of 1,600 px and encoded as WebP at quality 0.78. Photographs can fall back to JPEG. Amate preserves transparency, small images, GIFs and originals that are already smaller.
- The 4 MiB per-image limit also applies to streamed responses without a content length. External images need CORS. Missing images are marked without blocking the text.
- Mermaid diagrams become isolated SVG images during download. Formulas use MathML. Hidden agent metadata stays out of the visual copy.
- The library displays current usage and caps reading data at **50 MiB**. A failed, canceled or oversized update retains the previous copy. The reader requests persistent storage where available. Browser eviction or clearing site data can remove copies.

## Access and revocation

Offline download requires advanced reader, editor or administrator access, as for export. Existing APIs check effective roles and filter shared subtrees on each content request.

Each copy belongs to an account and a session generation. Signing out, deleting the account or switching users removes previous copies. Late downloads cannot put them back. Open tabs receive the cleanup through `BroadcastChannel`.

While connected, the reader validates the session and current permissions before showing content and again on reconnect. Tree refresh and leaving a workspace also remove copies when access no longer allows downloads. **A disconnected device can still read the last authorized copy until it reconnects.**

## Development and verification

The [reader modules](../apps/web/src/lib/offline/) compile into `apps/web/public/offline/`. The [build script](../apps/web/scripts/build-offline.ts) generates `public/sw.js` with a version derived from the shell content. Development and production builds run this step automatically. Keep generated output out of Git. To regenerate it from the repository root, run the following command.

```sh
node --import tsx apps/web/scripts/build-offline.ts
```

Binary data uses `ArrayBuffer` in IndexedDB and becomes a `Blob` on read to avoid [WebKit issue 188438](https://bugs.webkit.org/show_bug.cgi?id=188438). Tree indicators and permission checks read only metadata.

The [browser tests](../tests/e2e/offline-reading.spec.ts) exercise recursive downloads, deduplication, formats, cancellation, storage limits, shell repair, cold startup offline, account separation and revocation on reconnect.
