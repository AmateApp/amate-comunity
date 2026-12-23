# Workspace file storage

Setup configures the personal workspace. To change another workspace you own, select it and open **Settings → Storage → Change storage**. The [database](../../docs/database.md) is an installation-wide choice. File synchronization is a per-workspace choice.

- **On my computer** keeps uploads in Garage on the machine running Amate Server. The selected database holds collaborative state.
- **Amazon S3** adds a one-way copy of workspace content to your bucket. Editing bucket objects does not update Amate. For complete recovery use a [server backup](README.md#backup-and-recovery).

## Prepare a bucket

1. Create a private bucket. Enable all four [S3 Block Public Access settings](https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html). Review direct access. Anyone who can read objects through AWS can bypass Amate page permissions.
2. Select cloud storage and copy the suggested `amate/<workspace-id>/` prefix. Reserve it for this installation.
3. Give a dedicated identity [S3 permissions](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-with-s3-policy-actions.html) for that bucket and prefix. Replace `BUCKET` and `WORKSPACE_ID` in the example. Review KMS permissions if you manage your own key.
4. Enter the bucket, region, access key ID and secret. Amate tests writing, listing and deleting a temporary object before saving. Credentials are encrypted with a key derived from `BETTER_AUTH_SECRET`. Back up this secret separately. Keep S3 keys out of Git and shell history.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "s3:GetBucketPublicAccessBlock",
      "Resource": "arn:aws:s3:::BUCKET"
    },
    {
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::BUCKET",
      "Condition": { "StringLike": { "s3:prefix": "amate/WORKSPACE_ID/*" } }
    },
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::BUCKET/amate/WORKSPACE_ID/*"
    }
  ]
}
```

Your AWS account covers [storage and requests](https://aws.amazon.com/s3/pricing/). See [S3 monitoring](https://docs.aws.amazon.com/AmazonS3/latest/userguide/monitoring-overview.html) for CloudWatch, access logs and CloudTrail data events.

## What gets copied

Each page has a stable `amate/<workspace-id>/<document-id>/` prefix. It contains `document.md`, `document.yjs` and `metadata.json` with the title and parent. Referenced images and recordings go in `assets/`. Skill files include their `source`. Folders have metadata of their own. Private companion memory, conversations, accounts, keys and revision history stay with Server.

Enabling synchronization queues existing pages. The maintenance service checks every 15 seconds and combines edits to the same page. If a transfer fails, editing remains available. Check the region, prefix and [bucket permissions](https://docs.aws.amazon.com/AmazonS3/latest/userguide/troubleshoot-403-errors.html), replace credentials if necessary and choose **Sync now**.

Moving a page to Trash removes its managed objects on the next sync. Restoration recreates them. Review [older versions and delete markers](https://docs.aws.amazon.com/AmazonS3/latest/userguide/DeletingObjectVersions.html) if versioning is enabled. Switching buckets, returning to local storage or deleting a workspace disconnects the destination. Existing external copies remain until the bucket owner removes them.

## Other S3-compatible services

Set `AMATE_CLOUD_S3_ENDPOINT` in `.local/server.env` and repeat the installation's startup command. This endpoint applies across the installation. Use HTTPS outside isolated local networks. Verify that the bucket is private yourself. The AWS public access check runs only against the default endpoint. Reauthorize destinations after an endpoint change. Internal Garage settings are separate.
