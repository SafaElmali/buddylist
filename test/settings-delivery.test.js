// Its messages reach a worker: how a manager's messages reach a worker at work, on its page in Settings, and a
// project manager's for its messages to managers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { page } from './fixtures/dom.js';
import { cleanManager, deliveries } from '../src/shared/managers.js';

// The page reads the app's bridge when it is loaded; nothing here asks it anything.
const nothing = () =>
  new Proxy(() => new Promise(() => {}), { get: (_, key) => (key === 'then' ? undefined : nothing()) });
globalThis.window ??= { messenger: nothing() };
const { deliveryGroup } = await import('../src/renderer/settings/project-pages.js');

/** The group as a manager's page has it, with what each change saved. */
function drawn(t, kept, who = 'worker') {
  const document = page(t);
  const saved = [];
  const group = deliveryGroup(kept, who, (delivery) => saved.push(delivery));
  document.body.append(group);
  const radios = () => group.querySelectorAll('input[type="radio"]');
  return { group, saved, radios, picked: () => radios().find((one) => one.checked)?.value };
}

test('it is kept only where it is not the first choice, at its next step', () => {
  assert.equal(cleanManager({}).delivery, undefined, 'none for a manager that never picked one');
  assert.equal(cleanManager({ delivery: 'next-step' }).delivery, undefined, 'the default is kept as none');
  assert.equal(cleanManager({ delivery: 'turn-end' }).delivery, 'turn-end');
  assert.equal(cleanManager({ delivery: 'right-away' }).delivery, 'right-away');
  assert.equal(cleanManager({ delivery: 'whenever' }).delivery, undefined, 'one the app has no such choice for');
});

test('three choices, each with what it does under it, the first picked for a manager that never picked one', (t) => {
  const { group, radios, picked, saved } = drawn(t, undefined);
  assert.equal(group.querySelector('h2').textContent, 'Its messages reach a worker');
  assert.match(
    group.querySelector('.st-hint').textContent,
    /An urgent message always stops what the worker is doing\./
  );
  assert.deepEqual(
    radios().map((one) => one.value),
    ['next-step', 'turn-end', 'right-away']
  );
  assert.deepEqual(
    group.querySelectorAll('.st-radio b').map((one) => one.textContent),
    ['At its next step', 'When its turn ends', 'Right away']
  );
  assert.equal(group.querySelectorAll('.st-radio .st-hint').length, 3);
  assert.equal(picked(), 'next-step');
  assert.equal(saved.length, 0);
});

test('picking one saves it, and the one kept is picked when the page opens again', (t) => {
  const { radios, saved } = drawn(t, undefined);
  const turnEnd = radios().find((one) => one.value === 'turn-end');
  turnEnd.checked = true;
  turnEnd.fire('change');
  assert.deepEqual(saved, ['turn-end']);
  assert.equal(drawn(t, 'right-away').picked(), 'right-away');
});

test('a project manager’s says what it does to the managers its messages are for', (t) => {
  const { group } = drawn(t, undefined, 'manager');
  assert.equal(group.querySelector('h2').textContent, 'Its messages reach a manager');
  assert.match(deliveries('manager')[2].hint, /^The manager stops what it is doing/);
  assert.match(group.textContent, /until the manager is done/);
});
