import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Accounts } from '../src/main/accounts.js';
import { Conversations } from '../src/main/conversations.js';
import { History } from '../src/main/storage/history.js';
import { Store } from '../src/main/storage/store.js';
import { createProviders } from '../src/providers/index.js';
import { tempDir } from './fixtures/temp-dir.js';

// A Codex conversation stays in the login it started in: putting another in use is for new ones. The demo's sessions
// stand in for Codex.
const WORK = { email: 'work@example.com', orgName: 'Fake org', plan: 'business' };
const used = (session, weekly) => [
  { kind: 'session', percent: session, resetsAt: 1_900_000_000_000 },
  { kind: 'weekly', percent: weekly, resetsAt: 1_900_500_000_000 },
];

function setup() {
  const dir = tempDir('cm-codex-login-');
  const root = path.join(dir, 'accounts');
  fs.mkdirSync(path.join(root, 'codex', 'work'), { recursive: true });
  fs.writeFileSync(path.join(root, 'codex', 'work', 'demo-login.json'), JSON.stringify(WORK));
  const store = new Store(dir, { defaultProvider: 'codex' });
  store.updateSettings({
    accounts: { codex: { added: [{ id: 'work', ...WORK }], inUse: 'work', switchOnLimit: false } },
  });
  store.setLimits('codex', '', used(10, 20));
  store.setLimits('codex', 'work', used(50, 60));
  const chats = { sent: [], send: (id, event) => chats.sent.push([id, event]), isFocused: () => false };
  const providers = createProviders({
    app: { isPackaged: false },
    demo: true,
    accounts: (id, accountId) => accounts.switchFor(id, accountId),
  });
  const accounts = new Accounts({
    store,
    ops: (id) => providers.accounts(id),
    root,
    onChange: () => conversations.tellLimits(),
    onSwitch: (id) => conversations.accountSwitched(id),
    onLimits: (id) => conversations.tellLimits(id),
  });
  const conversations = new Conversations({
    store,
    history: new History(path.join(dir, 'history')),
    providers,
    chats,
    notifier: { notify() {}, dismiss() {} },
    onContactsChanged() {},
    loginOf: (id) => accounts.loginOf(id),
  });
  const add = (name, patch = {}) => {
    const contact = store.addContact({ provider: 'codex', name, cwd: dir, model: '', permissionMode: 'ask' });
    return store.updateContact(contact.id, patch);
  };
  /** What a contact's status bar was last told: which login, and what it used. */
  const bar = (contact) => chats.sent.filter(([id, event]) => id === contact.id && event.type === 'limits').at(-1)?.[1];
  return { store, accounts, conversations, add, bar, chats };
}

test('a Codex conversation’s status bar is of the login it started in; one not started yet, of the one in use', () => {
  const { accounts, conversations, add, bar } = setup();
  const started = add('Codex (old)', { sessionId: 'th-1', login: '' });
  const before = add('Codex (older)', { sessionId: 'th-0' });
  const fresh = add('Codex (new)');
  conversations.tellLimits('codex');
  assert.equal(bar(started).account, '');
  assert.equal(bar(started).limits[1].percent, 20);
  assert.equal(bar(before).account, '', 'one started before the login was kept was in the terminal login');
  assert.equal(bar(fresh).account, 'work');
  assert.equal(bar(fresh).limits[1].percent, 60);
  // Another put in use moves only the one that hasn't started.
  accounts.use('codex', '');
  conversations.tellLimits('codex');
  assert.equal(bar(fresh).account, '');
  const inWork = add('Codex (work)', { sessionId: 'th-2', login: 'work' });
  conversations.tellLimits('codex');
  assert.equal(bar(inWork).account, 'work');
  assert.equal(bar(inWork).limits[0].percent, 50);
});

test('a Codex conversation in another login than the one in use says so, for its popover to say it stays there', async () => {
  const { conversations, add } = setup();
  const contact = add('Codex (old)', { sessionId: 'th-1', login: '' });
  const usage = await conversations.usage(contact.id);
  assert.equal(usage.pinned, true);
  const here = add('Codex (work)', { sessionId: 'th-2', login: 'work' });
  const same = await conversations.usage(here.id);
  assert.equal(same.pinned, undefined);
});

test('a Codex conversation put away and continued is picked up in the login it was in', () => {
  const { store, conversations, add } = setup();
  const contact = add('Codex', { sessionId: 'th-1', login: 'work' });
  conversations.history.append(contact.id, { kind: 'user', text: 'hello' });
  conversations.history.append(contact.id, { kind: 'assistant', text: 'hi' });
  conversations.history.flush?.();
  conversations.reset(contact.id);
  assert.equal(store.getContact(contact.id).sessionId, null);
  assert.equal(store.getContact(contact.id).login, undefined, 'its login went with its session');
  const [past] = conversations.history.listArchived(contact.id);
  return conversations.resume(contact.id, past.id).then(() => {
    assert.equal(store.getContact(contact.id).sessionId, 'th-1');
    assert.equal(store.getContact(contact.id).login, 'work');
  });
});

test('a Codex fallback’s status bar is of the login it really starts in, not a pin it doesn’t keep', () => {
  const { conversations, add, bar } = setup();
  // A fallback entry for Codex picks no account: its session starts in the one in use and stays there.
  const fallback = add('Codex (fallback)', { fallbackManaged: true, accountId: '', sessionId: 'th-9', login: 'work' });
  conversations.tellLimits('codex');
  assert.equal(bar(fallback).account, 'work');
});

test('a guest’s Codex login is kept with it, put away and picked up again with its conversation', async () => {
  const { store, conversations, add } = setup();
  const host = add('Codex (host)', { sessionId: 'th-host', login: '' });
  const guest = add('Codex (guest)');
  conversations.invite(host.id, guest.id);
  // Asking the guest how full it is starts its session, in the login in use.
  await conversations.usage(host.id, guest.id);
  const entry = () => store.getContact(host.id).guests.find((one) => one.id === guest.id);
  assert.equal(entry().login, 'work');
  const started = entry().sessionId;
  assert.ok(started);
  conversations.history.append(host.id, { kind: 'user', text: 'hello' });
  conversations.history.append(host.id, { kind: 'assistant', text: 'hi' });
  conversations.history.flush?.();
  conversations.reset(host.id);
  assert.equal(entry().login, undefined);
  const [past] = conversations.history.listArchived(host.id);
  await conversations.resume(host.id, past.id);
  assert.equal(entry().sessionId, started);
  assert.equal(entry().login, 'work');
  assert.equal(store.getContact(host.id).login, '', 'and the host’s, in the terminal login');
});

test('a removed copy’s Codex conversations go on in the same login listed above it; Claude’s are left alone', () => {
  const { store, conversations, add } = setup();
  const host = add('Codex', { sessionId: 'th-1', login: 'copy' });
  const guest = add('Codex (guest)');
  conversations.invite(host.id, guest.id);
  store.updateGuest(host.id, guest.id, { sessionId: 'th-2', login: 'copy' });
  const other = add('Codex (other)', { sessionId: 'th-3', login: 'work' });
  conversations.loginGone('codex', 'copy', '');
  assert.equal(store.getContact(host.id).login, '');
  assert.equal(store.getContact(host.id).sessionId, 'th-1', 'its thread goes on');
  assert.equal(store.getContact(host.id).guests[0].login, '');
  assert.equal(store.getContact(other.id).login, 'work');
  // Without a copy of it listed, the login stays as it was: the next message starts over in the one in use.
  conversations.loginGone('codex', 'work');
  assert.equal(store.getContact(other.id).login, 'work');
  const claude = store.addContact({
    provider: 'claude',
    name: 'Claude',
    cwd: '/tmp',
    model: '',
    permissionMode: 'default',
  });
  store.updateContact(claude.id, { sessionId: 's', login: 'copy' });
  conversations.loginGone('claude', 'copy', '');
  assert.equal(store.getContact(claude.id).login, 'copy');
});

test('a contact given another session and no login has none; one with none keeps no empty one', () => {
  const { store, add } = setup();
  const contact = add('Codex', { sessionId: 'th-1', login: 'work' });
  assert.equal(store.getContact(contact.id).login, 'work');
  store.updateContact(contact.id, { model: 'gpt-fake' });
  assert.equal(store.getContact(contact.id).login, 'work', 'a patch about something else leaves it');
  store.updateContact(contact.id, { sessionId: 'th-2' });
  assert.equal('login' in store.getContact(contact.id), false);
  store.updateContact(contact.id, { sessionId: 'th-3', login: null });
  assert.equal('login' in store.getContact(contact.id), false);
});
