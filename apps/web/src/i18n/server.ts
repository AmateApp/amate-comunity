import { headers } from 'next/headers';
import { cache } from 'react';
import { requestLocale } from './locale';
import { format, type Values } from './messages';
export const getLocale = cache(async () => requestLocale(await headers()));
export async function getT() { const locale = await getLocale(); return (message: string, values?: Values) => format(locale, message, values); }
