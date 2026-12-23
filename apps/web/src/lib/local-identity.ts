// Internal account identifier only. Never send mail to this reserved namespace.
export const localSuffix = '@local.amate.invalid';
export const isLocalIdentity = (value: string) => value.trim().toLowerCase().endsWith(localSuffix);
