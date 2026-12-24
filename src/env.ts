import type { Bot } from './bot.ts';

/** Issues the deployment's OIDC tokens. https://arkor.dev/docs/projects/oidc-federation */
interface ArkorOidc {
  token(): Promise<
    { readonly ok: true; readonly token: string } | { readonly ok: false; readonly reason: string }
  >;
}

export interface Env {
  readonly BOT: DurableObjectNamespace<Bot>;
  readonly ARKOR_OIDC?: ArkorOidc;
  readonly DISCORD_BOT_TOKEN?: string;
  readonly DISCORD_GUILD_ID?: string;
  readonly GCP_PROJECT_ID?: string;
  readonly GCP_WIF_PROVIDER?: string;
  readonly MAX_USD_PER_DAY?: string;
  readonly KEEP_TERMS?: string;
}

export interface Settings {
  readonly token: string;
  readonly guild: string;
  readonly project: string;
  readonly provider: string;
  readonly usdPerDay: number;
  readonly keepTerms: readonly string[];
}

/** The settings, or an error that names every one missing or wrong. */
export function settingsOf(env: Omit<Env, 'BOT' | 'ARKOR_OIDC'>): Settings {
  const wrong: string[] = [];
  const required = (
    name: 'DISCORD_BOT_TOKEN' | 'DISCORD_GUILD_ID' | 'GCP_PROJECT_ID' | 'GCP_WIF_PROVIDER',
  ): string => {
    const value = env[name]?.trim() ?? '';
    if (value === '') wrong.push(name);
    return value;
  };
  const settings = {
    token: required('DISCORD_BOT_TOKEN'),
    guild: required('DISCORD_GUILD_ID'),
    project: required('GCP_PROJECT_ID'),
    provider: required('GCP_WIF_PROVIDER'),
    usdPerDay: Number(env.MAX_USD_PER_DAY ?? '1'),
    keepTerms: (env.KEEP_TERMS ?? '')
      .split(',')
      .map((term) => term.trim())
      .filter((term) => term !== ''),
  };
  // A limit that cannot be read must not become no limit.
  if (!Number.isFinite(settings.usdPerDay) || settings.usdPerDay <= 0)
    wrong.push('MAX_USD_PER_DAY');
  if (wrong.length > 0) throw new Error(`missing or invalid settings: ${wrong.join(', ')}`);
  return settings;
}
