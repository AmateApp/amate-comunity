import { describe, expect, it } from 'vitest';
import { prunableSnapshotIds, type SnapshotRetentionRow } from './snapshot-retention';

const now = new Date('2026-11-11T12:00:00Z');
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
const row = (id: string, hours: number, reason = 'automatic'): SnapshotRetentionRow => ({ id, reason, createdAt: hoursAgo(hours) });

describe('Retención de snapshots', () => {
  it('conserva todos los snapshots automáticos de las últimas 24 horas', () => {
    expect(prunableSnapshotIds([row('a', 0.1), row('b', 1), row('c', 23.9)], now)).toEqual([]);
  });

  it('conserva solo el más reciente de cada día UTC entre 1 y 30 días', () => {
    // 2026-11-09: 10:00, 08:00 and 01:00 UTC; 2026-11-08: 20:00 UTC.
    const rows = [row('keep-day', 50), row('drop-1', 52), row('drop-2', 59), row('other-day', 64)];
    expect(prunableSnapshotIds([row('latest', 0), ...rows], now).sort()).toEqual(['drop-1', 'drop-2']);
  });

  it('conserva solo uno por semana a partir de 30 días', () => {
    const day = 24;
    // 2026-09-30 (Wed) and 2026-09-28 (Mon) share a week; 2026-09-27 (Sun) belongs to the previous one.
    const rows = [row('week-a', 42 * day), row('week-a-old', 44 * day), row('week-b', 45 * day)];
    expect(prunableSnapshotIds([row('latest', 0), ...rows], now)).toEqual(['week-a-old']);
  });

  it('nunca elimina versiones protegidas ni el snapshot más reciente', () => {
    const rows = [
      row('latest', 500), row('same-day', 501),
      row('created', 900, 'created'), row('manual', 900.5, 'manual'),
      row('before-delete', 901, 'before-delete'), row('before-restore', 901.5, 'before-restore'),
    ];
    expect(prunableSnapshotIds(rows, now)).toEqual(['same-day']);
  });

  it('trata igual los snapshots de desconexión', () => {
    expect(prunableSnapshotIds([row('latest', 0), row('a', 50, 'disconnect'), row('b', 51, 'automatic')], now)).toEqual(['b']);
  });
});
