import { afterEach, expect, it, vi } from 'vitest';
import { GetPublicAccessBlockCommand, S3Client } from '@aws-sdk/client-s3';
import { cloudFiles } from './cloud';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each(['BlockPublicAcls', 'IgnorePublicAcls', 'BlockPublicPolicy', 'RestrictPublicBuckets'])(
  'requires %s on the destination before writing even a probe object', async option => {
    vi.stubEnv('AMATE_CLOUD_S3_ENDPOINT', '');
    const block = { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true, [option]: false };
    const send = vi.spyOn(S3Client.prototype, 'send').mockImplementation(async () => ({ PublicAccessBlockConfiguration: block }));
    const cloud = cloudFiles({ bucket: 'private-bucket', region: 'us-east-1', workspaceId: 'test' },
      { accessKeyId: 'test-id', secretAccessKey: 'test-secret' });
    try {
      await expect(cloud.verify()).rejects.toThrow('Private bucket required');
      expect(send).toHaveBeenCalledOnce();
      expect(send.mock.calls[0][0]).toBeInstanceOf(GetPublicAccessBlockCommand);
    } finally { cloud.close(); }
  },
);
