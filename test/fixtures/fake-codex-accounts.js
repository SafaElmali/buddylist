// A made-up Codex CLI for its accounts: `codex app-server` with Codex's sign-in, account and limits calls, and just
// enough of a thread for a conversation to answer. The login of a home is a file in it, fake-login.json; nothing is
// read from or written to a real ~/.codex, nor sent anywhere. Every request is logged, with the home it came to, as
// JSON lines in $FAKE_CODEX_LOG.
//
// FAKE_CODEX_LOGINS  a JSON file with the logins sign-ins go to, in turn: [{ email, planType, workspaceName,
//                    session, weekly, credits }]. Which ones were taken is kept beside it
// FAKE_CODEX_SIGN_IN 'ok' (the default), 'cancelled' (as when another sign-in took the page) or 'failed'
// FAKE_CODEX_SIGN_IN_MS  how long the browser takes, 300 ms unless said
// FAKE_CODEX_CONTROL  a JSON file read at each sign-in, whose `signIn` and `signInMs` go before the two above: for a
//                    running app, whose environment is fixed
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const home = process.env.CODEX_HOME;
const log = (entry) =>
  process.env.FAKE_CODEX_LOG &&
  fs.appendFileSync(process.env.FAKE_CODEX_LOG, `${JSON.stringify({ pid: process.pid, home, ...entry })}\n`);

if (process.argv.includes('--version')) {
  console.log('codex-cli 0.177.0');
  process.exit(0);
}
if (!home) {
  // Never the user's own: a test that forgot to give a home is told so.
  console.error('fake codex: CODEX_HOME is not set');
  process.exit(2);
}
const loginFile = path.join(home, 'fake-login.json');
const login = () => {
  try {
    return JSON.parse(fs.readFileSync(loginFile, 'utf8'));
  } catch {
    return null;
  }
};
if (process.argv.includes('login')) {
  const who = login();
  console.log(who ? 'Logged in using ChatGPT' : 'Not logged in');
  process.exit(who ? 0 : 1);
}

/** The next login a sign-in goes to. */
function nextLogin() {
  const file = process.env.FAKE_CODEX_LOGINS;
  if (!file) return { email: 'fake@example.com', planType: 'plus' };
  const all = JSON.parse(fs.readFileSync(file, 'utf8'));
  const taken = `${file}.taken`;
  const at = fs.existsSync(taken) ? Number(fs.readFileSync(taken, 'utf8')) : 0;
  fs.writeFileSync(taken, String(at + 1));
  return all[at % all.length];
}

const write = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const notify = (method, params) => write({ method, params });
const HOUR = 3600;
const window = (usedPercent, minutes, resetsIn) => ({
  usedPercent,
  windowDurationMins: minutes,
  resetsAt: Math.round(Date.now() / 1000) + resetsIn,
});
const limitsOf = (who) => {
  const codex = {
    limitId: 'codex',
    limitName: null,
    primary: window(who.session ?? 10, 300, 3 * HOUR),
    secondary: window(who.weekly ?? 20, 10080, 4 * 24 * HOUR),
    credits:
      who.credits === undefined
        ? null
        : { hasCredits: who.credits > 0, unlimited: false, balance: String(who.credits) },
    planType: who.planType ?? null,
  };
  return { rateLimits: codex, rateLimitsByLimitId: { codex } };
};

let signIn = null;
let threadId = '';
let turns = 0;
for await (const line of readline.createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (!('id' in request)) continue;
  const { id, method, params = {} } = request;
  log({
    method,
    ...(params.loginId && { loginId: params.loginId }),
    ...(params.threadId && { threadId: params.threadId }),
  });
  let result;
  switch (method) {
    case 'initialize':
      result = { userAgent: 'buddylist/fake' };
      break;
    case 'account/read': {
      const who = login();
      result = who
        ? {
            account: {
              type: 'chatgpt',
              email: who.email,
              planType: who.planType,
              workspaceName: who.workspaceName ?? null,
            },
            requiresOpenaiAuth: true,
          }
        : { account: null, requiresOpenaiAuth: true };
      break;
    }
    case 'account/rateLimits/read': {
      const who = login();
      if (!who) {
        write({ id, error: { code: -32600, message: 'codex account authentication required to read rate limits' } });
        continue;
      }
      result = limitsOf(who);
      break;
    }
    case 'account/login/start': {
      const loginId = `login-${process.pid}`;
      let control = {};
      try {
        control = JSON.parse(fs.readFileSync(process.env.FAKE_CODEX_CONTROL, 'utf8'));
      } catch {
        // None: the environment says.
      }
      const outcome = control.signIn || process.env.FAKE_CODEX_SIGN_IN || 'ok';
      signIn = setTimeout(
        () => {
          if (outcome === 'ok') fs.writeFileSync(loginFile, JSON.stringify(nextLogin()));
          notify('account/login/completed', {
            loginId,
            success: outcome === 'ok',
            error:
              outcome === 'ok'
                ? null
                : outcome === 'cancelled'
                  ? 'Login server error: Login cancelled'
                  : 'Token exchange failed',
          });
        },
        Number(control.signInMs ?? process.env.FAKE_CODEX_SIGN_IN_MS ?? 300)
      );
      result = { type: 'chatgpt', loginId, authUrl: `https://auth.example.com/oauth/authorize?login=${loginId}` };
      break;
    }
    case 'account/login/cancel':
      clearTimeout(signIn);
      result = {};
      break;
    case 'account/logout':
      fs.rmSync(loginFile, { force: true });
      result = {};
      break;
    case 'model/list':
      result = {
        data: [
          {
            id: 'gpt-fake',
            model: 'gpt-fake',
            displayName: 'GPT-Fake',
            description: 'A made-up model.',
            hidden: false,
            isDefault: true,
            defaultReasoningEffort: 'medium',
            supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: '' }],
          },
        ],
        nextCursor: null,
      };
      break;
    case 'experimentalFeature/list':
      result = { data: [], nextCursor: null };
      break;
    case 'config/read':
      result = { config: {} };
      break;
    case 'configRequirements/read':
      result = { requirements: null };
      break;
    case 'skills/list':
      result = { data: [] };
      break;
    case 'thread/start':
    case 'thread/resume':
      threadId = params.threadId || `thread-${process.pid}-${Date.now()}`;
      result = { thread: { id: threadId }, model: 'gpt-fake', reasoningEffort: 'medium' };
      break;
    case 'turn/start': {
      const turn = { id: `turn-${process.pid}-${++turns}`, status: 'inProgress', error: null, items: [] };
      result = { turn };
      setTimeout(() => {
        const text = `Answered in ${login()?.email ?? 'no account'}.`;
        const item = { type: 'agentMessage', id: `message-${process.pid}-${turns}`, text };
        notify('turn/started', { threadId, turn });
        notify('item/started', { threadId, turnId: turn.id, item });
        notify('item/agentMessage/delta', { threadId, turnId: turn.id, itemId: item.id, delta: text });
        notify('item/completed', { threadId, turnId: turn.id, item });
        notify('turn/completed', { threadId, turn: { ...turn, status: 'completed' } });
      }, 300);
      break;
    }
    default:
      write({ id, error: { code: -32601, message: `Not in this fake: ${method}` } });
      continue;
  }
  write({ id, result });
}
