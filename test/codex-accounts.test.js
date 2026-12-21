import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  KEPT,
  accountEnv,
  codexAccounts,
  forgetHome,
  ownHome,
  shareHome,
  signInFailure,
  snapshotsOf,
  toStatus,
} from '../src/providers/codex/accounts.js';
import { fakeCodex } from './fixtures/fake-codex-setup.js';
import { tempDir } from './fixtures/temp-dir.js';

const WORK = {
  email: 'work@example.com',
  planType: 'business',
  workspaceName: 'Fake org',
  session: 4,
  weekly: 12,
  credits: 120,
};

/** A fake Codex with the user's own home and an account's, and the app's ops for them. */
function setUp(opts) {
  const root = tempDir('buddylist-codex-accounts-');
  const fake = fakeCodex(root, opts);
  const ops = codexAccounts({ command: () => fake.binary, env: () => ({ ...fake.env }) });
  return { root, fake, ops, account: path.join(root, 'accounts', 'codex', 'acc-1') };
}

test('an account’s home links what the user set up in their own, and nothing else of theirs is made or changed', () => {
  const root = tempDir('buddylist-codex-share-');
  const own = path.join(root, '.codex');
  fs.mkdirSync(path.join(own, 'skills', 'review'), { recursive: true });
  fs.writeFileSync(path.join(own, 'config.toml'), 'model = "gpt-fake"\n');
  fs.writeFileSync(path.join(own, 'AGENTS.md'), '# made up\n');
  fs.writeFileSync(path.join(own, 'auth.json'), '{"made":"up"}');
  const dir = path.join(root, 'acc');
  shareHome(dir, { own });
  const linked = (name) => fs.lstatSync(path.join(dir, name)).isSymbolicLink();
  for (const name of ['config.toml', 'AGENTS.md', 'skills', 'sessions']) assert.ok(linked(name), name);
  assert.equal(fs.realpathSync(path.join(dir, 'config.toml')), fs.realpathSync(path.join(own, 'config.toml')));
  // The login is the account's own.
  assert.equal(fs.existsSync(path.join(dir, 'auth.json')), false);
  // What the user hasn't is not made, but their conversations folder, so every account's go there.
  assert.equal(fs.existsSync(path.join(dir, 'rules')), false);
  assert.deepEqual(fs.readdirSync(own).sort(), ['AGENTS.md', 'auth.json', 'config.toml', 'sessions', 'skills']);
  // Done again, what is there already stays.
  fs.writeFileSync(path.join(own, 'hooks.json'), '{}');
  shareHome(dir, { own });
  assert.ok(linked('hooks.json'));
  assert.equal(fs.readFileSync(path.join(dir, 'config.toml'), 'utf8'), 'model = "gpt-fake"\n');
});

test('without a Codex home of the user’s, none is made for them', () => {
  const root = tempDir('buddylist-codex-share-');
  const own = path.join(root, '.codex');
  shareHome(path.join(root, 'acc'), { own });
  assert.equal(fs.existsSync(own), false);
});

test('a removed account’s home keeps the links to the conversations, and nothing they lead to goes', () => {
  const root = tempDir('buddylist-codex-forget-');
  const own = path.join(root, '.codex');
  fs.mkdirSync(path.join(own, 'archived_sessions'), { recursive: true });
  fs.writeFileSync(path.join(own, 'config.toml'), 'x = 1\n');
  const dir = path.join(root, 'acc');
  shareHome(dir, { own });
  fs.writeFileSync(path.join(dir, 'auth.json'), '{"made":"up"}');
  fs.mkdirSync(path.join(dir, 'log'));
  forgetHome(dir);
  assert.deepEqual(fs.readdirSync(dir).sort(), [...KEPT].sort());
  assert.ok(fs.existsSync(path.join(own, 'config.toml')));
  assert.ok(fs.existsSync(path.join(own, 'sessions')));
  // One already gone is nothing to forget.
  forgetHome(path.join(root, 'never'));
});

test('an account is answered in with its home, and the user’s conversations databases', () => {
  const env = { HOME: '/Users/example' };
  assert.deepEqual(accountEnv('', env), {});
  assert.deepEqual(accountEnv('/data/acc', env), {
    CODEX_HOME: '/data/acc',
    CODEX_SQLITE_HOME: '/Users/example/.codex',
  });
  assert.equal(ownHome({ HOME: '/Users/example', CODEX_HOME: '/elsewhere' }), '/elsewhere');
  assert.equal(accountEnv('/data/acc', { ...env, CODEX_SQLITE_HOME: '/db' }).CODEX_SQLITE_HOME, '/db');
});

test('who Codex says is signed in, in the app’s words', () => {
  assert.deepEqual(toStatus({ account: null }), { signedIn: false, email: '', plan: null });
  assert.deepEqual(toStatus({}), { signedIn: false, email: '', plan: null });
  assert.deepEqual(
    toStatus({
      account: { type: 'chatgpt', email: 'work@example.com', planType: 'business', workspaceName: 'Fake org' },
    }),
    { signedIn: true, email: 'work@example.com', plan: 'business', orgName: 'Fake org' }
  );
  assert.deepEqual(toStatus({ account: { type: 'apiKey' } }), { signedIn: true, email: '', plan: null });
});

test('limits said by id or as one are read the same way', () => {
  const codex = { primary: { usedPercent: 4, windowDurationMins: 300, resetsAt: 1 }, planType: 'plus' };
  assert.equal(snapshotsOf({ rateLimitsByLimitId: { codex } }).get('codex').planType, 'plus');
  assert.equal(snapshotsOf({ rateLimits: { ...codex, limitId: 'codex' } }).get('codex').planType, 'plus');
  assert.equal(snapshotsOf(null).size, 0);
});

test('a sign-in another one stopped says so; another failure says Codex’s words', () => {
  assert.equal(
    signInFailure('Login server error: Login cancelled'),
    'Another Codex sign-in started on this computer, which stopped this one.'
  );
  assert.equal(
    signInFailure('Token exchange failed'),
    'The sign-in didn’t go through: Token exchange failed Try again.'
  );
  assert.equal(signInFailure(), 'The sign-in didn’t go through. Try again.');
});

test('adding signs a home in through the page Codex gives, then says who it is and what it has used', async () => {
  const { fake, ops, account } = setUp({ logins: [WORK] });
  ops.prepare(account);
  const opened = [];
  const result = await ops.signIn(account, { way: '', open: (url) => opened.push(url) });
  assert.deepEqual(result, { ok: true, message: '' });
  assert.equal(opened.length, 1);
  assert.match(opened[0], /^https:\/\/auth\.example\.com\//);
  assert.deepEqual(await ops.status(account), {
    signedIn: true,
    email: 'work@example.com',
    plan: 'business',
    orgName: 'Fake org',
  });
  const quota = await ops.quota(account);
  assert.equal(quota.signedIn, true);
  assert.deepEqual(
    quota.limits.map(({ kind, percent }) => [kind, percent]),
    [
      ['session', 4],
      ['weekly', 12],
    ]
  );
  assert.deepEqual(quota.extra, { on: true, credits: 120 });
  assert.deepEqual(
    (await ops.limits(account)).map(({ percent }) => percent),
    [4, 12]
  );
  // Every call went to the account's home, never to the user's own.
  const homes = new Set(fake.asked().map((one) => one.home));
  assert.deepEqual([...homes], [account]);
  // And signing out leaves it signed out.
  await ops.signOut(account);
  assert.equal((await ops.status(account)).signedIn, false);
});

test('the user’s own login is asked in their own home; signed out, its row says how to sign in', async () => {
  const { fake, ops } = setUp();
  const quota = await ops.quota('');
  assert.equal(quota.signedIn, false);
  assert.deepEqual(quota.limits, []);
  assert.match(quota.error, /codex login/);
  fake.signIn(fake.own, WORK);
  assert.equal((await ops.status('')).email, 'work@example.com');
  assert.deepEqual([...new Set(fake.asked().map((one) => one.home))], [fake.own]);
});

test('a sign-in another one stopped, or that failed, is not an account', async (t) => {
  const { ops, account } = setUp();
  t.after(() => delete process.env.FAKE_CODEX_SIGN_IN);
  process.env.FAKE_CODEX_SIGN_IN = 'cancelled';
  assert.deepEqual(await ops.signIn(account, { way: '' }), {
    ok: false,
    message: 'Another Codex sign-in started on this computer, which stopped this one.',
  });
  process.env.FAKE_CODEX_SIGN_IN = 'failed';
  assert.match((await ops.signIn(account, { way: '' })).message, /Token exchange failed/);
  assert.equal((await ops.status(account)).signedIn, false);
});

test('a sign-in called off ends Codex’s app server, so the browser coming back signs nothing in', async (t) => {
  const { ops, account } = setUp();
  t.after(() => delete process.env.FAKE_CODEX_SIGN_IN_MS);
  process.env.FAKE_CODEX_SIGN_IN_MS = '400';
  const stop = new AbortController();
  const signing = ops.signIn(account, { way: '', signal: stop.signal, open: () => stop.abort() });
  assert.deepEqual(await signing, { ok: false, message: '' });
  // Past when the browser would have come back.
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal((await ops.status(account)).signedIn, false);
});

test('a Codex that isn’t there can’t say who is signed in, and says where to look', async () => {
  const ops = codexAccounts({ command: () => '/nowhere/codex', env: () => ({ HOME: '/tmp', PATH: '' }) });
  const status = await ops.status('');
  assert.equal(status.signedIn, undefined);
  assert.match(status.error, /Settings > Services|codex login status/);
  assert.equal((await ops.quota('')).limits, null);
  assert.equal(await ops.limits(''), null);
});

test('the terminal command runs codex in the account, with the user’s conversations', () => {
  const ops = codexAccounts({ command: () => 'codex', env: () => ({ HOME: '/Users/example' }) });
  assert.equal(
    ops.command('/data/acc', 'darwin'),
    'CODEX_HOME="/data/acc" CODEX_SQLITE_HOME="/Users/example/.codex" codex'
  );
  assert.equal(
    ops.command('/data/acc', 'win32'),
    '$env:CODEX_HOME="/data/acc"; $env:CODEX_SQLITE_HOME="/Users/example/.codex"; codex'
  );
});

// ---- the app's Accounts, with a made-up Codex ------------------------------------------------------------------

const { Accounts } = await import('../src/main/accounts.js');

/** The app's accounts of Codex, kept in settings the way the store keeps them. */
function appAccounts(opts) {
  const { root, fake, ops } = setUp(opts);
  const settings = { accounts: {} };
  const store = {
    settings,
    updateSettings: (patch) => Object.assign(settings, patch),
    setLimits() {},
  };
  const opened = [];
  const accounts = new Accounts({
    store,
    ops: (id) => (id === 'codex' ? ops : null),
    root: path.join(root, 'accounts'),
    open: (url) => opened.push(url),
  });
  const dirOf = (id) => path.join(root, 'accounts', 'codex', id);
  return { root, fake, ops, store, accounts, opened, dirOf };
}

const PERSONAL = { email: 'work@example.com', planType: 'plus', session: 50, weekly: 30 };

test('a Codex account added opens Codex’s sign-in page, and is listed with its workspace and plan', async () => {
  const { fake, store, accounts, opened, dirOf } = appAccounts({ logins: [WORK] });
  fake.signIn(fake.own, { email: 'fake@example.com', planType: 'pro' });
  assert.deepEqual(await accounts.add('codex', ''), { ok: true, message: '' });
  assert.equal(opened.length, 1);
  const [added] = store.settings.accounts.codex.added;
  assert.deepEqual(added, { id: added.id, email: 'work@example.com', orgName: 'Fake org', plan: 'business' });
  const rows = await accounts.dashboard('codex');
  assert.deepEqual(
    rows.map(({ email, orgName, plan, own, inUse, signedIn }) => ({ email, orgName, plan, own, inUse, signedIn })),
    [
      { email: 'fake@example.com', orgName: undefined, plan: 'pro', own: true, inUse: true, signedIn: true },
      { email: 'work@example.com', orgName: 'Fake org', plan: 'business', own: false, inUse: false, signedIn: true },
    ]
  );
  assert.match(rows[1].command, new RegExp(`CODEX_HOME="${dirOf(added.id)}"`));
  assert.equal(rows[0].command, undefined, 'the terminal login is codex as it is');
  assert.deepEqual(rows[1].quota.extra, { on: true, credits: 120 });
});

test('the same email in another workspace is another Codex account; the same workspace again is not', async () => {
  const { fake, store, accounts } = appAccounts({ logins: [PERSONAL, WORK, WORK] });
  fake.signIn(fake.own, { email: 'fake@example.com', planType: 'pro' });
  assert.equal((await accounts.add('codex', '')).ok, true);
  assert.equal((await accounts.add('codex', '')).ok, true);
  const again = await accounts.add('codex', '');
  assert.equal(again.ok, false);
  assert.match(again.message, /is one of your accounts already/);
  assert.deepEqual(
    store.settings.accounts.codex.added.map(({ email, orgName }) => [email, orgName]),
    [
      ['work@example.com', undefined],
      ['work@example.com', 'Fake org'],
    ]
  );
});

test('while Codex waits for its sign-in, its page can be opened again; once it is over, there is none', async (t) => {
  const { accounts, opened } = appAccounts({ logins: [WORK] });
  t.after(() => delete process.env.FAKE_CODEX_SIGN_IN_MS);
  process.env.FAKE_CODEX_SIGN_IN_MS = '800';
  const adding = accounts.add('codex', '');
  for (let i = 0; i < 100 && !opened.length; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(accounts.reopenSignIn('codex'), true);
  assert.equal(opened.length, 2);
  assert.equal(opened[1], opened[0]);
  assert.equal((await adding).ok, true);
  assert.equal(accounts.reopenSignIn('codex'), false);
  assert.equal(opened.length, 2);
});

test('a signed-out Codex account signs in again in its own home; another login there is signed out again', async () => {
  const { fake, store, accounts, dirOf } = appAccounts({ logins: [WORK, PERSONAL, WORK] });
  assert.equal((await accounts.add('codex', '')).ok, true);
  const [{ id }] = store.settings.accounts.codex.added;
  // Signed out meanwhile, as an expired login is.
  fs.rmSync(path.join(dirOf(id), 'fake-login.json'));
  assert.equal((await accounts.list('codex', { check: true }))[1].signedIn, false);
  assert.throws(() => accounts.use('codex', id), /signed out/);
  // The browser picked another login: it is not this account, and is signed out.
  const wrong = await accounts.signInAgain('codex', id, '');
  assert.equal(wrong.ok, false);
  assert.match(
    wrong.message,
    /^That was work@example\.com \(Plus\)\. Sign in as work@example\.com \(Fake org · Business\)/
  );
  assert.equal((await accounts.list('codex', { check: true }))[1].signedIn, false);
  // This time it is.
  assert.deepEqual(await accounts.signInAgain('codex', id, ''), { ok: true, message: '' });
  const [, row] = await accounts.list('codex', { check: true });
  assert.equal(row.signedIn, true);
  accounts.use('codex', id);
  assert.equal(accounts.loginOf('codex'), id);
  assert.deepEqual(await accounts.signInAgain('codex', 'gone', ''), { ok: false, message: 'That account is gone.' });
  // Every sign-in was in its own home.
  assert.ok(
    fake
      .asked()
      .filter((one) => one.method === 'account/login/start')
      .every((one) => one.home.startsWith(path.dirname(dirOf(id))))
  );
});

test('a Codex account whose plan changed since is the same account when it signs in again', async () => {
  const { store, accounts, dirOf } = appAccounts({ logins: [PERSONAL, { ...PERSONAL, planType: 'pro' }] });
  assert.equal((await accounts.add('codex', '')).ok, true);
  const [{ id }] = store.settings.accounts.codex.added;
  fs.rmSync(path.join(dirOf(id), 'fake-login.json'));
  assert.deepEqual(await accounts.signInAgain('codex', id, ''), { ok: true, message: '' });
  assert.equal(store.settings.accounts.codex.added[0].plan, 'pro');
});

test('a removed Codex account is signed out, and its home keeps only the links to the conversations', async () => {
  const { fake, store, accounts, dirOf } = appAccounts({ logins: [WORK] });
  fs.writeFileSync(path.join(fake.own, 'config.toml'), 'model = "gpt-fake"\n');
  assert.equal((await accounts.add('codex', '')).ok, true);
  const [{ id }] = store.settings.accounts.codex.added;
  accounts.use('codex', id);
  await accounts.remove('codex', id);
  assert.deepEqual(store.settings.accounts.codex.added, []);
  assert.equal(accounts.loginOf('codex'), '');
  assert.deepEqual(fs.readdirSync(dirOf(id)), ['sessions']);
  assert.ok(fake.asked().some((one) => one.method === 'account/logout' && one.home === dirOf(id)));
  assert.equal(fs.readFileSync(path.join(fake.own, 'config.toml'), 'utf8'), 'model = "gpt-fake"\n');
});

test('a session can look a Codex login up by id: one removed is gone', async () => {
  const { store, accounts, dirOf } = appAccounts({ logins: [WORK] });
  assert.equal((await accounts.add('codex', '')).ok, true);
  const [{ id }] = store.settings.accounts.codex.added;
  const logins = accounts.switchFor('codex');
  assert.deepEqual(logins.of(id), { id, dir: dirOf(id), name: 'work@example.com (Fake org · Business)' });
  assert.equal(logins.of('').id, '');
  await accounts.remove('codex', id);
  assert.equal(logins.of(id), null);
});

test('reply suggestions of a Codex conversation are asked in the login it is in, not the one in use', async () => {
  const { fake } = setUp({ logins: [WORK] });
  const { createCodexProvider } = await import('../src/providers/codex/index.js');
  const work = path.join(path.dirname(fake.own), 'work');
  fake.signIn(work, WORK);
  const homes = [
    { id: '', dir: '', name: 'fake@example.com' },
    { id: 'work', dir: work, name: 'work@example.com' },
  ];
  const logins = { current: () => homes[1], of: (id) => homes.find((one) => one.id === id) ?? null };
  const saved = { ...process.env };
  Object.assign(process.env, fake.env);
  try {
    const provider = createCodexProvider({ cliPath: () => fake.binary, accounts: () => logins });
    await provider.suggestReplies('Done. Shall I open a pull request?', { asks: true, login: '' });
    await provider.suggestReplies('Done.', { asks: false });
  } finally {
    for (const key of Object.keys(fake.env)) if (saved[key] === undefined) delete process.env[key];
    Object.assign(process.env, saved);
  }
  const turns = fake
    .asked()
    .filter((one) => one.method === 'turn/start')
    .map((one) => one.home);
  assert.deepEqual(turns, [fake.own, work], 'its own login first, then the one in use for one not started');
});
