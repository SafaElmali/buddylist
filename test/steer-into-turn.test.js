// A message added to the turn going on (AgentSession#steer): Claude Code hands it to Claude at its next step without
// stopping the turn, and says how it fared. Codex's are in codex-session.test.js. Providers whose agents read a message
// only once their turn is over add none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseSession } from '../src/providers/base-session.js';
import { ClaudeSession } from '../src/providers/claude/session.js';
import { InputQueue } from '../src/providers/claude/input-queue.js';

const tick = async (times = 3) => {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

const INIT = {
  type: 'system',
  subtype: 'init',
  session_id: 'sess-1',
  model: 'synthetic',
  permissionMode: 'default',
  capabilities: ['interrupt_receipt_v1'],
};
const RESULT = { type: 'result', subtype: 'success', is_error: false, duration_ms: 1, total_cost_usd: 0, num_turns: 1 };
const lifecycle = (id, state) => ({ type: 'command_lifecycle', command_uuid: id, state });

/**
 * A Claude Code the test plays: what the session pushes is kept, and what Claude Code says is pushed by the test, as
 * Claude Code 2.1.319 says it (probed offline against a fake Messages API).
 */
function claudeCode() {
  const said = new InputQueue();
  const calls = { prompts: [], cancelled: [], interrupts: 0, cancels: true };
  const queryFn = ({ prompt }) => {
    void (async () => {
      for await (const message of prompt) calls.prompts.push(message);
    })();
    return Object.assign(said[Symbol.asyncIterator](), {
      [Symbol.asyncIterator]() {
        return this;
      },
      interrupt: async () => {
        calls.interrupts += 1;
        return { still_queued: [] };
      },
      cancelAsyncMessage: async (id) => {
        calls.cancelled.push(id);
        return calls.cancels;
      },
      initializationResult: async () => ({}),
      close: () => said.close(),
    });
  };
  const events = [];
  const session = new ClaudeSession({
    contact: { cwd: '/tmp', model: '', permissionMode: 'default', sessionId: null },
    emit: (event) => events.push(event),
    queryFn,
  });
  /** @param {...object} messages */
  const say = async (...messages) => {
    for (const message of messages) said.push(message);
    await tick();
  };
  const steered = () => events.filter((event) => event.type === 'steered');
  const texts = () => calls.prompts.map((message) => message.message.content);
  return { session, events, calls, say, steered, texts };
}

/** A Claude Code in the middle of a turn on the user's first message. */
async function atWork(init = INIT) {
  const cc = claudeCode();
  cc.session.send({ text: 'Run the full test suite', id: 'u1' });
  await tick();
  await cc.say(init);
  return cc;
}

test('Claude: a message added to the turn is read at Claude’s next step, and nothing is stopped', async () => {
  const { session, calls, say, steered, events } = await atWork();
  assert.equal(session.steer({ text: 'Also check the coupon totals', id: 'n1' }), true);
  await tick();
  assert.deepEqual(calls.prompts[1], {
    type: 'user',
    message: { role: 'user', content: 'Also check the coupon totals' },
    parent_tool_use_id: null,
    uuid: 'n1',
    priority: 'next',
  });
  assert.equal(session.waiting, 0, 'it waits in no queue');
  assert.deepEqual(session.queuedIds, []);
  await say(lifecycle('n1', 'queued'));
  assert.deepEqual(steered(), [], 'queued is not read');
  await say(lifecycle('n1', 'started'));
  assert.deepEqual(steered(), [{ type: 'steered', id: 'n1', read: true }]);
  assert.equal(calls.interrupts, 0);
  assert.deepEqual(calls.cancelled, []);
  assert.equal(session.state, 'working', 'the turn goes on');
  await say(RESULT);
  assert.equal(events.filter((event) => event.type === 'result').length, 1, 'one turn');
  assert.equal(session.state, 'idle');
});

test('Claude: nothing is added without a turn going on, to one being stopped, or by a Claude Code that can’t say when Claude reads it', async () => {
  const idle = claudeCode();
  assert.equal(idle.session.steer({ text: 'Note', id: 'n1' }), false, 'no turn');
  const { capabilities: _said, ...older } = INIT;
  const old = await atWork(older);
  assert.equal(old.session.steer({ text: 'Note', id: 'n1' }), false, 'too old to say');
  assert.equal(old.calls.prompts.length, 1);
  const stopping = await atWork();
  await stopping.session.interrupt();
  assert.equal(stopping.session.steer({ text: 'Note', id: 'n1' }), false, 'being stopped');
  const nameless = await atWork();
  assert.equal(nameless.session.steer({ text: 'Note' }), false, 'without an id it can’t be followed');
});

test('Claude: one still waiting as the turn ends is taken back and handed back unread; what waits goes after', async () => {
  const { session, calls, say, steered, texts } = await atWork();
  session.steer({ text: 'Also check the coupon totals', id: 'n1' });
  session.send({ text: 'And then open a PR', id: 'u2' });
  assert.equal(session.waiting, 1);
  // A Stop or a failed turn: Claude Code keeps what was queued, and starts no turn for it by itself.
  await say({ ...RESULT, subtype: 'error_during_execution', is_error: true });
  assert.deepEqual(calls.cancelled, ['n1']);
  assert.deepEqual(steered(), [{ type: 'steered', id: 'n1', read: false }]);
  assert.deepEqual(texts(), ['Run the full test suite', 'Also check the coupon totals', 'And then open a PR']);
  assert.equal(session.state, 'working', 'the message that waited has its turn');
});

test('Claude: with no step left, Claude Code has Claude read it in a turn of its own right after, before what waits', async () => {
  const { session, calls, say, steered, texts } = await atWork();
  session.steer({ text: 'Also check the coupon totals', id: 'n1' });
  session.send({ text: 'And then open a PR', id: 'u2' });
  // Claude Code starts on it as the turn ends: it can't be taken back any more.
  calls.cancels = false;
  await say(RESULT, lifecycle('n1', 'started'));
  assert.deepEqual(steered(), [{ type: 'steered', id: 'n1', read: true }]);
  assert.equal(session.state, 'working', 'at work on it before Claude Code says the turn started');
  assert.equal(texts().length, 2, 'nothing goes along with it');
  await say({ ...INIT }, RESULT);
  assert.deepEqual(texts(), ['Run the full test suite', 'Also check the coupon totals', 'And then open a PR']);
});

test('Claude: cancel takes it back unless Claude read it', async () => {
  const { session, calls, say, steered } = await atWork();
  session.steer({ text: 'Note', id: 'n1' });
  assert.equal(await session.cancel('n1'), true);
  assert.deepEqual(calls.cancelled, ['n1']);
  await say(RESULT);
  assert.deepEqual(steered(), [], 'taken back by the app, it is the app’s: nothing is handed back');
  const late = await atWork();
  late.session.steer({ text: 'Note', id: 'n2' });
  late.calls.cancels = false;
  assert.equal(await late.session.cancel('n2'), false, 'Claude Code is handing it to Claude');
  await late.say(lifecycle('n2', 'started'));
  assert.deepEqual(late.steered(), [{ type: 'steered', id: 'n2', read: true }]);
});

test('Claude: a Claude Code that goes away hands back what wasn’t read', async () => {
  const { session, steered } = await atWork();
  session.steer({ text: 'Note', id: 'n1' });
  session.close();
  await tick();
  assert.deepEqual(steered(), [{ type: 'steered', id: 'n1', read: false }]);
});

test('providers whose agents read a message only once their turn is over add none', () => {
  const session = new BaseSession({ contact: { cwd: '/tmp' }, emit: () => {} });
  session.setState('working');
  assert.equal(session.steer({ text: 'Note', id: 'n1' }), false);
});
