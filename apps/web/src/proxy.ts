import { NextResponse, type NextRequest } from 'next/server';
import { isLocale, localeCookie } from './i18n/locale';

/** Carry an activation/reset email's language to a new browser, unless it already chose one. */
export function proxy(request: NextRequest) {
  const locale = request.nextUrl.searchParams.get('lang');
  if (!isLocale(locale) || isLocale(request.cookies.get(localeCookie)?.value)) return NextResponse.next();
  const headers = new Headers(request.headers);
  headers.set('cookie', `${localeCookie}=${locale}; ${headers.get('cookie') ?? ''}`);
  const response = NextResponse.next({ request: { headers } });
  response.cookies.set(localeCookie, locale, { path: '/', maxAge: 31536000, sameSite: 'lax', secure: request.nextUrl.protocol === 'https:' });
  return response;
}
export const config = { matcher: ['/activate', '/reset-password', '/sign-in'] };
