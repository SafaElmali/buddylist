// More than one Codex login. Codex keeps its login in its home folder (CODEX_HOME, ~/.codex unless it is told
// otherwise): auth.json, or a keychain entry of the folder's. So each account the app adds gets a folder of its own,
// signed in through Codex's own sign-in (the app server's account/login), and sharing with the user's own home
// everything else they set up: config.toml (settings, MCP servers, hooks), AGENTS.md, skills, rules, plugins and the
// conversations, whose databases stay the user's too (CODEX_SQLITE_HOME).
//
// A conversation can't move to another Codex account: Codex sends its encrypted reasoning back with every turn, and
// OpenAI takes it only from the organization it was made in. So a Codex conversation stays in the login it started
// in, and putting another in use is for new ones (see accountPerConversation in the descriptor).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { linkShared } from '../linked-folder.js';
import { NOT_SIGNED_IN } from '../setup.js';
import { CLIENT_INFO, QUIET, askAppServer, connectAppServer } from './rpc.js';
import { extraOf, mergeLimits, planOf, toLimits } from './usage.js';

/** How long Codex gets to say who is signed in, how much is used, or to sign out. */
const PATIENCE_MS = 15000;

/** What an account's home shares with the user's own, by name. The rest of a home is the login's. */
export const SHARED = [
  'config.toml',
  'AGENTS.md',
  'AGENTS.override.md',
  'hooks.json',
  'agents',
  'memories',
  'plugins',
  'prompts',
  'rules',
  'skills',
  // The conversations, so that each is found by its id from any login.
  'sessions',
  'archived_sessions',
  'session_index.jsonl',
  'history.jsonl',
];

/**
 * Kept when an account is removed: Codex notes a conversation started in it by the path of this home's `sessions`,
 * which leads to the user's. Without it, that conversation couldn't be picked up again.
 */
export const KEPT = ['sessions', 'archived_sessions'];

/**
 * The user's own Codex home, as a terminal's Codex finds it.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function ownHome(env = process.env) {
  return env.CODEX_HOME || path.join(env.HOME || env.USERPROFILE || os.homedir(), '.codex');
}

/**
 * What Codex is started with on top of the rest to answer in an account: its home. The databases of the conversations
 * stay the user's own (a `sqlite_home` in the shared config.toml still goes first). The user's own account ('') is
 * whatever Codex would use anyway.
 * @param {string} dir
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Record<string, string>}
 */
export const accountEnv = (dir, env = process.env) =>
  dir ? { CODEX_HOME: dir, CODEX_SQLITE_HOME: env.CODEX_SQLITE_HOME || ownHome(env) } : {};

/**
 * Makes an account's home share what the user set up in their own (see SHARED). Done again whenever the account is
 * put in use, and as the app starts, for what the user set up since. The user's conversations folder is made where
 * they have a Codex home but none yet, so that every account's conversations go there from the start.
 * @param {string} dir
 * @param {{ own?: string, platform?: string }} [opts]  stand-ins for tests
 */
export function shareHome(dir, { own = ownHome(), platform = process.platform } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(own)) fs.mkdirSync(path.join(own, 'sessions'), { recursive: true });
  linkShared(dir, own, SHARED, platform);
}

/**
 * Removes an account's home but for KEPT. Links go, and never what they lead to.
 * @param {string} dir
 */
export function forgetHome(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) if (!KEPT.includes(name)) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
}

/**
 * What `account/read` says, in the app's words. An API key is signed in, with no address and no plan.
 * @param {{ account?: { type?: string, email?: string | null, planType?: string | null, workspaceName?: string | null } | null }} read
 * @returns {import('../contract.js').AccountStatus}
 */
export function toStatus({ account } = {}) {
  if (!account) return { signedIn: false, email: '', plan: null };
  return {
    signedIn: true,
    email: account.type === 'chatgpt' ? String(account.email || '') : '',
    plan: (account.type === 'chatgpt' && account.planType) || null,
    ...(account.workspaceName && { orgName: account.workspaceName }),
  };
}

/**
 * What `account/rateLimits/read` says, by the id Codex keeps each limit under.
 * @param {{ rateLimits?: object, rateLimitsByLimitId?: Record<string, object> } | null} read
 */
export function snapshotsOf(read) {
  const byId = read?.rateLimitsByLimitId;
  const heard = byId ? Object.entries(byId).map(([limitId, one]) => ({ ...one, limitId })) : [read?.rateLimits];
  return mergeLimits(new Map(), /** @type {any[]} */ (heard.filter(Boolean)));
}

/** Who is signed in, without asking OpenAI for a fresher login. @param {import('../json-rpc.js').RpcConnection} rpc */
export const readAccount = (rpc) => rpc.request('account/read', { refreshToken: false });

/**
 * How much of the plan is used. Null from a Codex too old to say, or a login without a plan (an API key).
 * @param {import('../json-rpc.js').RpcConnection} rpc
 */
export const readLimits = (rpc) =>
  rpc.request('account/rateLimits/read', { excludeResetCreditDetails: true }).catch(() => null);

/** Why a sign-in didn't go through, in the app's words. @param {string} said  what Codex said */
export function signInFailure(said = '') {
  // Codex signs in through one page on this computer (127.0.0.1:1455): a sign-in started anywhere else, also with
  // `codex login` in a terminal, stops the one that was waiting there.
  if (/cancel/i.test(said)) return 'Another Codex sign-in started on this computer, which stopped this one.';
  return `The sign-in didn’t go through${said ? `: ${said}` : '.'} Try again.`;
}

/**
 * What the app can do with the accounts of a Codex CLI. Each is known by its home, '' for the user's own.
 * @param {object} opts
 * @param {() => string} opts.command  the Codex CLI to run, asked each time
 * @param {() => NodeJS.ProcessEnv} [opts.env]  what it is run with, before an account's home is added
 * @param {typeof connectAppServer} [opts.connect]  replaceable in tests
 * @param {number} [opts.patienceMs]
 * @returns {import('../contract.js').AccountOps}
 */
export function codexAccounts({
  command,
  env = () => process.env,
  connect = connectAppServer,
  patienceMs = PATIENCE_MS,
}) {
  const inAccount = (dir) => ({ ...env(), ...accountEnv(dir, env()) });
  /** Starts an app server in an account, for `work` alone. @template T @param {(rpc: any) => Promise<T>} work */
  const ask = (dir, work) =>
    askAppServer(
      {
        command: command(),
        env: inAccount(dir),
        connect,
        patienceMs,
        refuse: 'Not supported while checking an account.',
      },
      work
    );
  const failed = (err) => ({
    email: '',
    plan: null,
    error:
      err?.code === 'ENOENT'
        ? 'Codex was not found. Check its path in Settings > Services.'
        : 'Codex did not say who is signed in. Try Refresh, or run codex login status in your terminal.',
  });
  return {
    status: (dir) => ask(dir, async (rpc) => toStatus(await readAccount(rpc))).catch(failed),
    signIn: (dir, { signal, open = () => {} }) =>
      new Promise((resolve) => {
        if (signal?.aborted) return resolve(NOT_SIGNED_IN);
        let loginId = '';
        let rpc = null;
        const finish = (result) => {
          rpc?.close();
          resolve(signal?.aborted ? NOT_SIGNED_IN : result);
        };
        // Its app server ends with it, and frees Codex's sign-in page for the next one.
        signal?.addEventListener('abort', () => finish(NOT_SIGNED_IN));
        try {
          rpc = connect({
            command: command(),
            env: inAccount(dir),
            config: QUIET,
            onNotification: (method, params) => {
              if (method !== 'account/login/completed' || (params?.loginId && loginId && params.loginId !== loginId))
                return;
              finish(params.success ? { ok: true, message: '' } : { ok: false, message: signInFailure(params.error) });
            },
            onRequest: async () => {
              throw new Error('Not supported while signing in.');
            },
            onClose: (err) => finish({ ok: false, message: signInFailure(err?.message) }),
          });
        } catch (err) {
          return finish({ ok: false, message: signInFailure(err?.message) });
        }
        (async () => {
          await rpc.request('initialize', { clientInfo: CLIENT_INFO, capabilities: null });
          rpc.notify('initialized');
          const started = await rpc.request('account/login/start', { type: 'chatgpt' });
          loginId = started.loginId;
          open(started.authUrl);
        })().catch((err) => finish({ ok: false, message: signInFailure(err?.message) }));
      }),
    signOut: async (dir) => {
      await ask(dir, (rpc) => rpc.request('account/logout')).catch(() => {});
    },
    prepare: (dir) => shareHome(dir, { own: ownHome(env()) }),
    forget: forgetHome,
    command: (dir, platform = process.platform) => {
      const set =
        platform === 'win32' ? (key, value) => `$env:${key}="${value}"; ` : (key, value) => `${key}="${value}" `;
      return `${Object.entries(accountEnv(dir, env()))
        .map(([key, value]) => set(key, value))
        .join('')}codex`;
    },
    // Identity and plan usage only: no thread is started.
    quota: (dir) =>
      ask(dir, async (rpc) => {
        const [said, limits] = await Promise.all([readAccount(rpc), readLimits(rpc)]);
        const status = toStatus(said);
        if (!status.signedIn)
          return {
            ...status,
            limits: [],
            error: dir
              ? 'Signed out. Sign in again from this account.'
              : 'Sign in with codex login in your terminal, then try Refresh.',
          };
        const snapshots = snapshotsOf(limits);
        const extra = extraOf(snapshots);
        return {
          ...status,
          plan: status.plan || planOf(snapshots),
          limits: limits ? toLimits(snapshots) : null,
          ...(extra && { extra }),
          ...(!limits && { error: 'Signed in, but Codex could not report plan usage. Try Refresh in a minute.' }),
        };
      }).catch((err) => ({ ...failed(err), limits: null })),
    limits: (dir) =>
      ask(dir, async (rpc) => {
        const limits = await readLimits(rpc);
        return limits ? toLimits(snapshotsOf(limits)) : null;
      }).catch(() => null),
  };
}
