import { test } from 'node:test';
import assert from 'node:assert/strict';
import { page } from './fixtures/dom.js';

// lib/api.js reads the bridge when it is first imported.
globalThis.window = { messenger: { app: { openExternal() {} } }, addEventListener() {} };
const { ProfileHeader } = await import('../src/renderer/contacts/header.js');

/** The contact list's window, as contacts.html lays out what is over the list, with the header on it. */
function headerOn(t, fold = () => {}) {
  const document = page(t);
  document.querySelector = (selector) => document.body.querySelector(selector);
  const template = document.createElement('template');
  template.innerHTML = `<div class="window-body"><section class="cl-header">
    <div id="my-picture"></div>
    <div class="me">
      <button class="me-name" id="status-button" type="button"><span class="name" id="my-name"></span></button>
      <div class="me-pm me-pm-view" id="my-pm-view"></div>
      <input class="me-pm" id="my-pm" hidden="" />
    </div>
    <button class="me-reviews" id="reviews" type="button" hidden="">
      <span class="me-reviews-icon" id="reviews-icon"></span>
      <span class="me-reviews-text" id="reviews-text"></span>
    </button>
    <div class="cl-corner"><button class="icon-btn cl-fold" id="header-fold" type="button" aria-expanded="true"></button></div>
  </section>
  <nav class="cl-nav" id="nav"></nav></div>`;
  const body = template.content.firstElementChild;
  document.body.append(body);
  const header = new ProfileHeader({ settings: () => ({}), platform: () => 'darwin', fold });
  return { header, body, $: (selector) => document.querySelector(selector) };
}

test('the chevron folds what is over the list into one line as the setting says, and asks for the other way', (t) => {
  let asked = 0;
  const { header, body, $ } = headerOn(t, () => asked++);
  const chevron = $('#header-fold');
  assert.equal(body.classList.contains('header-folded'), false, 'open until the settings say otherwise');
  assert.equal(chevron.getAttribute('aria-expanded'), 'true');
  assert.equal(chevron.title, 'Fold your profile and shortcuts into one line');
  assert.match(chevron.innerHTML, /data-icon="sm-foldUp"/);

  header.setFolded(true);
  // contacts.css folds the header, and hides the rows under it and the tip, by the window's class.
  assert.equal(body.classList.contains('header-folded'), true);
  assert.equal(chevron.getAttribute('aria-expanded'), 'false');
  assert.equal(chevron.title, 'Show your profile and shortcuts');
  assert.match(chevron.innerHTML, /data-icon="sm-foldDown"/, 'pointing the way it opens');

  // A click asks for the other way: the setting, which the header follows once it is saved.
  chevron.click();
  assert.equal(asked, 1);
  assert.equal(body.classList.contains('header-folded'), true);
  header.setFolded(false);
  assert.equal(body.classList.contains('header-folded'), false);
  assert.equal(chevron.title, 'Fold your profile and shortcuts into one line');
});

test('folded, the pull requests line is its count, and still says the whole line to a screen reader', (t) => {
  const { header, $ } = headerOn(t);
  header.renderReviews({ count: 3, url: 'https://github.com/pulls/review-requested' });
  assert.equal($('#reviews').hidden, false);
  assert.equal($('#reviews-text').textContent, 'You have (3) pull requests to review');
  // contacts.css hides the words of a folded line, and leaves the count.
  assert.equal($('#reviews-text b').textContent, '(3)');
  assert.equal(
    $('#reviews-text')
      .querySelectorAll('.me-reviews-words')
      .map((words) => words.textContent)
      .join('|'),
    'You have | pull requests to review'
  );
  assert.equal($('#reviews').getAttribute('aria-label'), 'You have (3) pull requests to review');

  header.renderReviews({ count: 1, url: 'https://github.com/pulls/review-requested' });
  assert.equal($('#reviews').getAttribute('aria-label'), 'You have (1) pull request to review');

  // Nothing to count without a way to GitHub: folded, the envelope alone is the way there.
  header.renderReviews({ count: 0, connect: 'missing', url: '' });
  assert.equal($('#reviews-text b'), null);
  assert.equal($('#reviews-text .me-reviews-words').textContent, 'Connect to GitHub to see your pull requests');
  assert.equal($('#reviews').getAttribute('aria-label'), 'Connect to GitHub to see your pull requests');

  header.renderReviews(null);
  assert.equal($('#reviews').hidden, true);
});
