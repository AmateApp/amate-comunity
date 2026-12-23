import { computeReleaseFingerprint, releaseRoot } from './release-fingerprint';

let fingerprint: string | undefined;
function releaseFingerprint(): string | undefined {
  // Computed once per process: the image's sources never change while it runs.
  if (fingerprint === undefined) {
    try { fingerprint = computeReleaseFingerprint(releaseRoot); }
    catch { fingerprint = ''; }
  }
  return fingerprint || undefined;
}

export function deploymentIdentity() {
  const commit = process.env.RENDER_GIT_COMMIT;
  const release = releaseFingerprint();
  return {
    ...(commit && /^[a-f0-9]{40}$/.test(commit) ? { deploymentCommit: commit } : {}),
    ...(release ? { releaseFingerprint: release } : {}),
  };
}
