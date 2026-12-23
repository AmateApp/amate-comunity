export const appUrl = process.env.BETTER_AUTH_URL || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';

export function appLink(path: string) {
  return new URL(path, new URL(appUrl).origin).toString();
}
