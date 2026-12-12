import { test } from 'node:test';
import assert from 'node:assert/strict';
import { page } from './fixtures/dom.js';
import { descriptor as codex } from '../src/providers/codex/descriptor.js';

let reply;
const saved = [];
globalThis.window = {
  messenger: {
    providers: { models: async () => reply() },
    app: {
      updateSettings: async (patch) => {
        saved.push(patch);
        return patch;
      },
    },
  },
};
const { modelsDialog } = await import('../src/renderer/contacts/models-dialog.js');
const { setModelSettings } = await import('../src/renderer/contacts/models.js');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const listed = (...ids) => ids.map((id) => ({ id, label: id }));

/** The Models dialog for Codex, open, with the service's answer to come from `answer`. */
async function open(t, settings, answer) {
  const document = page(t);
  let finish;
  reply = () => new Promise((resolve) => (finish = resolve));
  setModelSettings(settings);
  const done = modelsDialog(codex);
  const form = document.body.querySelector('form');
  const boxes = () => Object.fromEntries(form.querySelectorAll('input').map((box) => [box.value, box.checked]));
  const answered = async () => {
    finish(answer);
    await tick();
    await tick();
  };
  return { form, boxes, answered, done, save: () => form.fire('submit') };
}

// First: the window knows nothing Codex said yet, so its built-in models stand in.
test('the built-in models that stand in until Codex answers are none new, and what the user ticks stays', async (t) => {
  const dialog = await open(
    t,
    { models: { codex: ['gpt-6-sol'] }, modelsSeen: { codex: ['gpt-6-sol'] } },
    listed('gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-sol')
  );
  const stand = dialog.boxes();
  assert.equal(Object.keys(stand).length, codex.modelSuggestions.length - 1, 'the built-in list stands in');
  assert.deepEqual(
    Object.keys(stand).filter((id) => stand[id]),
    ['gpt-6-sol'],
    'its models aren’t Codex’s word that it has them'
  );
  const box = dialog.form.querySelectorAll('input').find((one) => one.value === 'gpt-6.2-sol');
  box.checked = true;
  box.fire('change', { bubbles: true });
  const other = dialog.form.querySelectorAll('input').find((one) => one.value === 'gpt-6-luna');
  other.checked = true;
  other.fire('change', { bubbles: true });
  await dialog.answered();
  assert.deepEqual(
    dialog.boxes(),
    { 'gpt-6.3-astra': true, 'gpt-6.2-sol': true, 'gpt-6-sol': true, 'gpt-6-luna': true },
    'new once Codex lists it; one ticked here that it doesn’t list stays, to be unticked'
  );
});

test('a model Codex lists that came out since the models were ticked is ticked, and the user can untick it', async (t) => {
  const dialog = await open(
    t,
    { models: { codex: ['gpt-6.1-sol'] }, modelsSeen: { codex: ['gpt-6.1-sol', 'gpt-6-sol'] } },
    listed('gpt-6.3-astra', 'gpt-6.1-sol', 'gpt-6-sol')
  );
  await dialog.answered();
  assert.deepEqual(dialog.boxes(), { 'gpt-6.3-astra': true, 'gpt-6.1-sol': true, 'gpt-6-sol': false });
  const box = dialog.form.querySelectorAll('input').find((one) => one.value === 'gpt-6.3-astra');
  box.checked = false;
  box.fire('change', { bubbles: true });
  dialog.save();
  await tick();
  assert.deepEqual(saved.at(-1), {
    models: { codex: ['gpt-6.1-sol'] },
    modelsSeen: { codex: ['gpt-6.3-astra', 'gpt-6.1-sol', 'gpt-6-sol'] },
  });
});
