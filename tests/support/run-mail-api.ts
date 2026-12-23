import { createBlobApi } from './blob-api';
import { createMailApi } from './mail-api';
const server = await createMailApi();
console.log(`Disposable Resend HTTP service ready: ${server.url}`);
process.once('SIGTERM', () => { void server.close(); });
process.once('SIGINT', () => { void server.close(); });

const blob = await createBlobApi();
process.on("SIGTERM", () => void blob.close());
process.on("SIGINT", () => void blob.close());
