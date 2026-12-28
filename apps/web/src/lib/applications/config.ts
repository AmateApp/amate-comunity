import { privateRuntimeBase, runtimeHosts } from '@amate/app-runtime/origins';
import { appLimits } from '@amate/editor/application';

export function applicationRuntime(host: string, env: Record<string, string | undefined> = process.env) {
  const gateway = privateRuntimeBase(env);
  const origin = gateway ?? env.AMATE_APP_ORIGIN;
  if (!origin || (gateway ? host !== env.AMATE_APP_HOSTS : !runtimeHosts(origin, env.AMATE_APP_HOSTS, env.AMATE_APP_LOCAL).includes(host))) return null;
  try { return { origin, limits: appLimits(env.AMATE_APP_LIMITS) }; }
  catch { return null; }
}
export type ApplicationRuntime = NonNullable<ReturnType<typeof applicationRuntime>>;
