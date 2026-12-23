import { createServer } from 'node:net';
// All clients share one serialized engine. Only containers with the IPC volume
// can open this socket. There is deliberately no TCP listener.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { rm } from 'node:fs/promises';

const path = (process.env.IPC_DIR || '/ipc') + '/.s.PGSQL.5432';
const db = await PGlite.create(process.env.PGLITE_DATA || '/data/db');
await rm(path, { force: true });
const server = new PGLiteSocketServer({ db, path, maxConnections: 24 });
// PGlite multiplexes sessions through one backend, so a PostgreSQL advisory
// lock alone would be re-entrant across collaboration processes.

const leasePath = path + '.owner';
await rm(leasePath, { force: true });
let occupied = false;
const owner = createServer(socket => {
  socket.on('error', () => socket.destroy());
  if (occupied) return socket.end('busy');
  occupied = true;
  socket.once('close', () => { occupied = false; });
  socket.write('ok');
});
owner.listen(leasePath);
await server.start();
console.log('PGlite ready');
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, async () => {
  await server.stop();
  await db.close();
  process.exit(0);
});
