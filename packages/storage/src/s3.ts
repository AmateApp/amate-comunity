import {
  DeleteObjectsCommand,
  GetBucketVersioningCommand,
  GetObjectCommand,
  ListObjectVersionsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';

let client: S3Client | undefined;
function storage() {
  const Bucket = process.env.S3_BUCKET;
  if (!Bucket) throw new Error('S3_BUCKET is required');
  client ??= new S3Client({
    region: process.env.AWS_REGION || 'us-east-1',
    endpoint: process.env.S3_ENDPOINT || undefined,
    forcePathStyle: !!process.env.S3_ENDPOINT,
    // Compatible stores may not implement optional AWS streaming checksum trailers.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return { client, Bucket };
}
export async function putObject(Key: string, Body: Uint8Array, ContentType: string) {
  const { client, Bucket } = storage();
  await client.send(
    new PutObjectCommand({ Bucket, Key, Body, ContentType, IfNoneMatch: '*', ContentLength: Body.length }),
  );
}
export async function getObject(Key: string) {
  const { client, Bucket } = storage();
  try {
    const asset = await client.send(new GetObjectCommand({ Bucket, Key }));
    if (!asset.Body) throw new Error('Empty S3 response');
    return {
      statusCode: 200,
      stream: asset.Body.transformToWebStream(),
      blob: { contentType: asset.ContentType ?? 'application/octet-stream' },
    };
  } catch (error) {
    if (error instanceof S3ServiceException) {
      if (error.$metadata.httpStatusCode === 404) return null;
      // With prefix-scoped ListBucket, S3 can return AccessDenied for an absent key.
      if (
        error.$metadata.httpStatusCode === 403 &&
        !(await listObjects(Key)).blobs.some((item) => item.pathname === Key)
      )
        return null;
    }
    throw error;
  }
}
export async function listObjects(prefix: string, cursor?: string, limit = 1000, abortSignal?: AbortSignal) {
  const { client, Bucket } = storage();
  const page = await client.send(
    new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: cursor, MaxKeys: limit }), { abortSignal },
  );
  if (page.IsTruncated && !page.NextContinuationToken) throw new Error('Incomplete S3 listing');
  return {
    blobs: (page.Contents ?? []).map((item) => ({ pathname: item.Key!, size: item.Size! })),
    hasMore: !!page.IsTruncated,
    cursor: page.NextContinuationToken,
  };
}
/** Immutable keys in versioned (including suspended) buckets must be erased by version ID. */
export async function listCleanupObjects(prefix: string, cursor: string | undefined, limit: number, abortSignal: AbortSignal) {
  const { client, Bucket } = storage();
  const { Status } = await client.send(new GetBucketVersioningCommand({ Bucket }), { abortSignal });
  if (!Status) return listObjects(prefix, cursor, limit, abortSignal);
  const marker: { key: string; version?: string } | undefined = cursor ? JSON.parse(cursor) : undefined;
  const page = await client.send(new ListObjectVersionsCommand({
    Bucket, Prefix: prefix, KeyMarker: marker?.key, VersionIdMarker: marker?.version, MaxKeys: limit,
  }), { abortSignal });
  if (page.IsTruncated && !page.NextKeyMarker) throw new Error('Incomplete S3 version listing');
  const blobs = [
    ...(page.Versions ?? []).map(version => ({ pathname: version.Key!, size: version.Size!, versionId: version.VersionId })),
    ...(page.DeleteMarkers ?? []).map(marker => ({ pathname: marker.Key!, size: 0, versionId: marker.VersionId })),
  ];
  if (blobs.some(blob => !blob.versionId)) throw new Error('Missing S3 object version');
  return { blobs, hasMore: !!page.IsTruncated, cursor: page.IsTruncated ? JSON.stringify({ key: page.NextKeyMarker, version: page.NextVersionIdMarker }) : undefined };
}

export async function deleteObjects(paths: string[], abortSignal?: AbortSignal, versionId?: string) {
  const { client, Bucket } = storage();
  for (let offset = 0; offset < paths.length; offset += 1000) {
    const page = await client.send(
      new DeleteObjectsCommand({
        Bucket,
        Delete: {
          Objects: paths.slice(offset, offset + 1000).map((Key) => ({ Key, VersionId: versionId })),
          Quiet: true,
        },
      }), { abortSignal },
    );
    if (page.Errors?.some(error => error.Code !== 'NoSuchKey' && error.Code !== 'NoSuchVersion')) throw new Error('Incomplete S3 deletion');
  }
}
