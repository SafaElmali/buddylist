import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Element, page } from './fixtures/dom.js';
import { descriptor as claude } from '../src/providers/claude/descriptor.js';
import { descriptor as codex } from '../src/providers/codex/descriptor.js';
import { quotaWindows } from '../src/shared/account-quota.js';

const HOUR = 3_600_000;
const ready = (session, weekly, extra) => ({
  state: 'ready',
  windows: quotaWindows([
    { kind: 'session', percent: session, resetsAt: Date.now() + HOUR },
    { kind: 'weekly', percent: weekly, resetsAt: Date.now() + 50 * HOUR },
  ]),
  updatedAt: Date.now(),
  checkedAt: Date.now(),
  error: '',
  ...(extra && { extra }),
});

/** What the Accounts page is told of each service's logins: made up. */
const ROWS = {
  claude: [
    { id: '', email: 'fake@example.com', plan: 'max', own: true, inUse: false, signedIn: true, quota: ready(43, 28) },
    // The terminal login added again: drawn once, as the line above.
    {
      id: 'copy',
      email: 'fake@example.com',
      plan: 'max',
      own: false,
      inUse: true,
      signedIn: true,
      sameAs: '',
      quota: ready(43, 28),
    },
    {
      id: 'team',
      email: 'fake@example.com',
      orgName: 'Fake org',
      plan: 'team',
      own: false,
      inUse: false,
      signedIn: true,
      stopsAtLimit: false,
      quota: ready(8, 95, { on: false, reason: 'org_level_disabled' }),
    },
    {
      id: 'side',
      email: 'side@example.com',
      plan: 'pro',
      own: false,
      inUse: false,
      signedIn: false,
      quota: ready(0, 0),
    },
  ],
  codex: [
    { id: '', email: 'fake@example.com', plan: 'pro', own: true, inUse: true, signedIn: true, quota: ready(22, 40) },
    {
      id: 'work',
      email: 'work@example.com',
      orgName: 'Fake org',
      plan: 'business',
      own: false,
      inUse: false,
      signedIn: true,
      command: 'CODEX_HOME="/data/work" codex',
      quota: ready(4, 12, { on: true, credits: 120 }),
    },
  ],
};

const calls = [];
let adding = null;
const api = {
  quota: async (id) => structuredClone(ROWS[id]),
  add: (...args) => {
    calls.push(['add', ...args]);
    return new Promise((resolve) => (adding = resolve));
  },
  signInAgain: (...args) => {
    calls.push(['signInAgain', ...args]);
    return new Promise((resolve) => (adding = resolve));
  },
  reopenSignIn: async (...args) => calls.push(['reopenSignIn', ...args]),
  cancelAdd: async (...args) => calls.push(['cancelAdd', ...args]),
  use: async (...args) => calls.push(['use', ...args]),
  remove: async (...args) => calls.push(['remove', ...args]),
  proactive: async () => {},
  switchOnLimit: async () => {},
  stopAtLimit: async () => {},
};
globalThis.window = {
  innerWidth: 900,
  innerHeight: 700,
  addEventListener() {},
  removeEventListener() {},
  messenger: { accounts: api, on: new Proxy({}, { get: () => () => {} }) },
};
globalThis.Element = Element;
const { accountsPage, usageSummary } = await import('../src/renderer/settings/accounts.js');
const { closeMenu } = await import('../src/renderer/lib/menu.js');
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

async function draw(t, settings = {}) {
  const document = page(t);
  globalThis.Option = function Option(label, value) {
    return Object.assign(document.createElement('option'), { value, textContent: label });
  };
  // The page asks again every 15 seconds while it is open: not here.
  const interval = globalThis.setInterval;
  globalThis.setInterval = () => 0;
  t.after(() => {
    closeMenu();
    globalThis.setInterval = interval;
    delete globalThis.Option;
  });
  calls.length = 0;
  const said = [];
  document.body.append(
    ...accountsPage({
      settings: { accounts: {}, ...settings },
      providers: [claude, codex],
      said: (text) => said.push(text),
    })
  );
  await settle();
  const section = (name) =>
    document.body.querySelectorAll('.st-accounts-service').find((one) => one.querySelector('h2').textContent === name);
  const lines = (name) =>
    section(name)
      .querySelectorAll('.st-account')
      .map((line) => ({
        name: line.querySelector('.st-account-name').textContent.trim(),
        notes: line.querySelector('.st-account-info .st-hint').textContent.trim(),
        usage: line.querySelector('.st-account-usage')?.textContent.trim().replace(/\s+/g, ' ') ?? '',
        state: line.querySelector('.st-account-state')?.textContent.trim() ?? '',
      }));
  const menuOf = (name, index) => {
    section(name).querySelectorAll('.st-account-more')[index].click();
    return document.body.querySelectorAll('.popup .menu-item .menu-label').map((one) => one.textContent.trim());
  };
  return { document, section, lines, menuOf, said };
}

test('each service has a list of its own, with Add account..., one line per login, and the copy of one merged in', async (t) => {
  const { section, lines } = await draw(t);
  assert.ok(section('Claude').querySelector('.st-accounts-head .btn').textContent.includes('Add account...'));
  assert.ok(section('Codex').querySelector('.st-accounts-head .btn').textContent.includes('Add account...'));
  assert.deepEqual(lines('Claude'), [
    { name: 'fake@example.com', notes: 'Max · Terminal login', usage: 'Session 43% · Weekly 28%', state: 'In use' },
    {
      name: 'fake@example.com',
      notes: 'Fake org · Team · Uses credits past the limit',
      usage: 'Session 8% · Weekly 95%',
      state: 'Use',
    },
    { name: 'side@example.com', notes: 'Pro', usage: 'Signed out', state: 'Sign in...' },
  ]);
  assert.deepEqual(lines('Codex'), [
    { name: 'fake@example.com', notes: 'Pro · Terminal login', usage: 'Session 22% · Weekly 40%', state: 'In use' },
    { name: 'work@example.com', notes: 'Fake org · Business', usage: 'Session 4% · Weekly 12%', state: 'Use' },
  ]);
  // The bar is of the most used window, coloured by how full it is.
  const bars = section('Claude')
    .querySelectorAll('.st-account-bar')
    .map((bar) => bar.dataset.level);
  assert.deepEqual(bars, ['low', 'full']);
});

test('Use on a Codex account says it is for new conversations, and the page says why', async (t) => {
  const { section, document } = await draw(t);
  const use = section('Codex').querySelector('.st-account-state .btn');
  assert.equal(use.title, 'For new conversations');
  use.click();
  await settle();
  assert.deepEqual(calls[0], ['use', 'codex', 'work']);
  assert.match(
    section('Codex').querySelector('.st-accounts-note').textContent,
    /can’t carry a conversation to another account/
  );
  assert.equal(section('Codex').querySelector('.st-accounts-rules'), null, 'nor any switching of its own');
  assert.ok(document.body.querySelector('.st-accounts-rules'), 'which Claude has');
});

test('Claude’s switching options are two switches, the level shown only while switching before a limit is on', async (t) => {
  const off = await draw(t);
  const labels = off
    .section('Claude')
    .querySelectorAll('.st-accounts-rules .st-toggle b')
    .map((b) => b.textContent);
  assert.deepEqual(labels, ['Switch before a usage limit', 'Switch at a limit without asking']);
  assert.equal(off.section('Claude').querySelector('.st-accounts-threshold').hidden, true);
  const on = await draw(t, { accounts: { claude: { proactive: true, proactiveThreshold: 80 } } });
  const level = on.section('Claude').querySelector('.st-accounts-threshold');
  assert.equal(level.hidden, false);
  assert.equal(level.querySelector('select').value, '80');
});

test('a line unfolds to what is used of each limit, its credits, and for Claude whether it stops at the limit', async (t) => {
  const { section } = await draw(t);
  const [, team] = section('Claude').querySelectorAll('.st-account');
  const fold = team.querySelector('.st-account-fold');
  const details = team.querySelector('.st-account-details');
  assert.equal(details.hidden, true);
  fold.click();
  assert.equal(fold.getAttribute('aria-expanded'), 'true');
  assert.equal(details.hidden, false);
  assert.match(details.textContent, /Weekly · all models/);
  assert.match(details.textContent, /95% used · 5% remaining/);
  assert.match(details.textContent, /Usage credits/);
  const stop = details.querySelector('.st-toggle');
  assert.match(stop.textContent, /Stop at the plan limit/);
  assert.equal(stop.querySelector('input').checked, false);
  const [, work] = section('Codex').querySelectorAll('.st-account');
  work.querySelector('.st-account-fold').click();
  assert.match(work.querySelector('.st-account-details').textContent, /120 credits left/);
  assert.equal(work.querySelector('.st-account-details .st-toggle'), null);
});

test('what can be done with each login is in its menu', async (t) => {
  const { menuOf } = await draw(t);
  assert.deepEqual(menuOf('Claude', 0), ['Refresh usage', 'Disconnect...', 'Forget the copy added here']);
  closeMenu();
  assert.deepEqual(menuOf('Claude', 1), ['Use', 'Refresh usage', 'Remove...']);
  closeMenu();
  assert.deepEqual(menuOf('Claude', 2), ['Sign in again...', 'Refresh usage', 'Remove...']);
  closeMenu();
  assert.deepEqual(menuOf('Codex', 1), ['Use', 'Refresh usage', 'Copy terminal command', 'Remove...']);
});

test('adding a Codex account waits on its page, which opens again; one that didn’t finish says why and tries again', async (t) => {
  const { section } = await draw(t);
  section('Codex').querySelector('.st-accounts-head .btn').click();
  await settle();
  assert.deepEqual(calls.at(-1), ['add', 'codex', '']);
  const waiting = section('Codex').querySelector('.st-account-signing');
  assert.match(waiting.textContent, /Finish signing in in your browser/);
  waiting.querySelector('.st-account-link').click();
  assert.deepEqual(calls.at(-1), ['reopenSignIn', 'codex']);
  waiting.querySelector('.st-account-line > .btn').click();
  assert.deepEqual(calls.at(-1), ['cancelAdd', 'codex']);
  adding({ ok: false, message: 'Another Codex sign-in started on this computer, which stopped this one.' });
  await settle();
  const failed = section('Codex').querySelector('.st-account-signing.failed');
  assert.match(failed.textContent, /Sign-in didn’t finish/);
  assert.match(failed.textContent, /Another Codex sign-in started on this computer/);
  failed.querySelector('.st-account-line > .btn').click();
  await settle();
  assert.deepEqual(calls.at(-1), ['add', 'codex', '']);
  // Called off, it says nothing.
  adding({ ok: false, message: '' });
  await settle();
  assert.equal(section('Codex').querySelector('.st-account-signing'), null);
});

test('a second Add account... calls the first off, and its waiting line stays', async (t) => {
  const { section } = await draw(t);
  const add = section('Codex').querySelector('.st-accounts-head .btn');
  add.click();
  await settle();
  const first = adding;
  add.click();
  await settle();
  // Main calls the first off: it ends with nothing to say, while the second waits on.
  first({ ok: false, message: '' });
  await settle();
  const waiting = section('Codex').querySelector('.st-account-signing');
  assert.ok(waiting, 'the second sign-in still has its line');
  assert.match(waiting.textContent, /Finish signing in in your browser/);
  adding({ ok: false, message: '' });
  await settle();
  assert.equal(section('Codex').querySelector('.st-account-signing'), null);
});

test('Claude’s Add account... asks how to sign in; Sign in... signs a signed-out account in again', async (t) => {
  const { section, document } = await draw(t);
  section('Claude').querySelector('.st-accounts-head .btn').click();
  const ways = document.body.querySelectorAll('.popup .menu-item .menu-label').map((one) => one.textContent.trim());
  assert.deepEqual(ways, ['Claude subscription', 'Anthropic Console', 'Single sign-on (SSO)']);
  closeMenu();
  const signIn = section('Claude')
    .querySelectorAll('.st-account-state .btn')
    .find((b) => b.textContent.includes('Sign in'));
  signIn.click();
  await settle();
  assert.deepEqual(calls.at(-1), ['signInAgain', 'claude', 'side', 'claudeai']);
  // Claude Code opens its own page: there is none to open again.
  assert.equal(section('Claude').querySelector('.st-account-link'), null);
  adding({ ok: true, message: '' });
  await settle();
});

test('a line says a login’s usage in a few words, never zero for what isn’t known', () => {
  assert.deepEqual(usageSummary({ signedIn: false }), { text: 'Signed out', top: null });
  assert.deepEqual(usageSummary({ signedIn: true, quota: { state: 'unknown', windows: quotaWindows() } }), {
    text: 'Usage unknown',
    top: null,
  });
  assert.deepEqual(
    usageSummary({ signedIn: true, quota: { state: 'loading', windows: quotaWindows(), checkedAt: null } }),
    {
      text: 'Checking…',
      top: null,
    }
  );
  assert.deepEqual(usageSummary({ signedIn: undefined, quota: { state: 'error', windows: quotaWindows() } }), {
    text: 'Couldn’t check',
    top: null,
  });
  const past = { kind: 'session', percent: 99, resetsAt: Date.now() - 1 };
  assert.deepEqual(
    usageSummary({ signedIn: true, quota: { state: 'ready', windows: quotaWindows([past]) } }).top,
    null
  );
});
