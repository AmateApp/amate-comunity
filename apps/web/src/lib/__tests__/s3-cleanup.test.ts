import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DeleteObjectsCommand, GetBucketVersioningCommand, ListObjectsV2Command, ListObjectVersionsCommand } from '@aws-sdk/client-s3';
import { deleteCleanupAsset, listCleanupAssets } from '../image-storage';

type Command = GetBucketVersioningCommand | ListObjectVersionsCommand | ListObjectsV2Command | DeleteObjectsCommand;
const send = vi.hoisted(() => vi.fn<(command: Command, options?: { abortSignal?: AbortSignal }) => Promise<unknown>>());
vi.mock('@aws-sdk/client-s3', async importActual => ({
  ...await importActual<typeof import('@aws-sdk/client-s3')>(),
  S3Client: class { send = send; },
}));

const prefix = 'images/workspace/doc/';
const signal = AbortSignal.timeout(30_000);
beforeEach(() => { vi.stubEnv('S3_BUCKET', 'test-bucket'); vi.stubEnv('AMATE_IMAGE_STORAGE', 's3'); });
afterEach(() => { send.mockReset(); vi.unstubAllEnvs(); });

it('inventories sizes and delete markers across version pages and permanently deletes the exact version', async () => {
  const key = prefix + 'image.png';
  send.mockResolvedValueOnce({ Status: 'Enabled' }).mockResolvedValueOnce({ Versions: [{ Key: key, VersionId: 'v1', Size: 27 }],
    IsTruncated: true, NextKeyMarker: key, NextVersionIdMarker: 'v1' });
  const first = await listCleanupAssets(prefix, undefined, 1, signal);
  expect(first.blobs).toEqual([{ pathname: key, size: 27, versionId: 'v1' }]);
  send.mockResolvedValueOnce({ Status: 'Suspended' }).mockResolvedValueOnce({ DeleteMarkers: [{ Key: key, VersionId: 'marker' }] });
  const second = await listCleanupAssets(prefix, first.cursor, 1, signal);
  expect(second.blobs).toEqual([{ pathname: key, size: 0, versionId: 'marker' }]);
  expect(send.mock.calls[3][0]).toBeInstanceOf(ListObjectVersionsCommand);
  expect(send.mock.calls[3][0].input).toMatchObject({ Prefix: prefix, KeyMarker: key, VersionIdMarker: 'v1', MaxKeys: 1 });
  send.mockResolvedValueOnce({});
  await deleteCleanupAsset(key, 'v1', signal);
  expect(send.mock.calls[4][0]).toBeInstanceOf(DeleteObjectsCommand);
  expect(send.mock.calls[4][0].input).toMatchObject({ Delete: { Objects: [{ Key: key, VersionId: 'v1' }] } });
  send.mockResolvedValueOnce({ Errors: [{ Key: key, Code: 'NoSuchVersion' }] });
  await expect(deleteCleanupAsset(key, 'v1', signal)).resolves.toBeUndefined();
  send.mockResolvedValueOnce({ Errors: [{ Key: key, Code: 'AccessDenied' }] });
  await expect(deleteCleanupAsset(key, 'marker', signal)).rejects.toThrow('Incomplete S3 deletion');
});

it('uses ordinary listing for an unversioned bucket and propagates incomplete pages and provider errors', async () => {
  send.mockResolvedValueOnce({}).mockResolvedValueOnce({ IsTruncated: true });
  await expect(listCleanupAssets(prefix, undefined, 5, signal)).rejects.toThrow('Incomplete S3 listing');
  expect(send.mock.calls[0][0]).toBeInstanceOf(GetBucketVersioningCommand);
  expect(send.mock.calls[1][0]).toBeInstanceOf(ListObjectsV2Command);
  send.mockRejectedValueOnce(new Error('timeout'));
  await expect(listCleanupAssets(prefix, undefined, 5, signal)).rejects.toThrow('timeout');
});
