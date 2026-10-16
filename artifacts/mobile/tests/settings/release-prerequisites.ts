import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Environment = Record<string, string | undefined>;
export type SettingsTargets = { appURL: string; apiURL: string };

function developmentURL(value: string | undefined, setting: string): string {
  if (!value) throw new Error(`Set ${setting} to the running development service URL.`);
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`${setting} must be a valid development HTTP(S) URL.`); }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (!['http:', 'https:'].includes(url.protocol) ||
      (!local && !url.hostname.endsWith('.replit.dev')) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error(`${setting} must use localhost or a .replit.dev preview without credentials, query, or fragment. Production targets are forbidden.`);
  }
  return url.href.replace(/\/$/, '');
}

export function settingsTargets(env: Environment = process.env): SettingsTargets {
  if (env.NODE_ENV === 'production') throw new Error('Settings mutation checks cannot run in NODE_ENV=production.');
  return {
    appURL: developmentURL(env.SETTINGS_TEST_APP_URL ??
      (env.REPLIT_EXPO_DEV_DOMAIN ? `https://${env.REPLIT_EXPO_DEV_DOMAIN}` : undefined), 'SETTINGS_TEST_APP_URL'),
    apiURL: developmentURL(env.SETTINGS_TEST_API_URL ??
      (env.REPLIT_DEV_DOMAIN ? `https://${env.REPLIT_DEV_DOMAIN}/api` : undefined), 'SETTINGS_TEST_API_URL'),
  };
}

export function settingsBrowserPath(env: Environment = process.env): string | undefined {
  return env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ??
    (existsSync('/repl/tools/bin/chromium') ? '/repl/tools/bin/chromium' : undefined);
}

export function retainPrerequisiteFailure(outputDir: string, message: string) {
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, 'preflight-failure.txt'), `${message}\n`, 'utf8');
}

export type Prerequisite = {
  name: string;
  remedy: string;
  check: () => Promise<void>;
};

export async function checkSettingsPrerequisites(checks: Prerequisite[], outputDir: string) {
  for (const stage of checks) {
    try { await stage.check(); }
    catch {
      // Do not dump connection errors, response bodies, credentials, or PII.
      const message = `[settings-release] ${stage.name} unavailable. ${stage.remedy}`;
      retainPrerequisiteFailure(outputDir, message);
      throw new Error(message);
    }
  }
}
