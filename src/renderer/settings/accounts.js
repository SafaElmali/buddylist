// The Accounts page: a list for each service that can be signed in to more than one account, of the logins its
// agents can answer in. The user's own is the one its program uses in a terminal; the others are added here, each
// signed in through the browser. Each login is one line: its address and plan, how much of the plan it has used, and
// whether it is in use. What is used of each limit, and its own settings, unfold under it; what can be done with it
// is in its ⋯ menu. Under Claude's, what happens when an account runs low.
import { api } from '../lib/api.js';
import { confirmDialog } from '../lib/dialog.js';
import { el, errorText, html, raw } from '../lib/dom.js';
import { smallIcon } from '../lib/icons.js';
import { openMenu } from '../lib/menu.js';
import { avatarSvg } from '../lib/pictures.js';
import { CHEVRON, button, choice, toggle } from './controls.js';
import {
  accountName,
  extraUsageText,
  limitLabel,
  limitPercentText,
  planName,
  resetText,
  usageLevel,
} from '../../shared/usage.js';
import { freshQuota, knownWindow, quotaAge, shownWindows } from '../../shared/account-quota.js';

/** @typedef {import('../../main/accounts.js').AccountView} AccountView */
/** @typedef {import('../../providers/contract.js').ProviderDescriptor} ProviderDescriptor */

/** The program a service runs in a terminal, as the user knows it. @param {ProviderDescriptor} provider */
const programOf = (provider) => (provider.id === 'claude' ? 'Claude Code' : provider.name);

/**
 * What an account's line says: its name, and the line under it.
 * @param {AccountView} account
 * @returns {{ name: string, notes: string[] }}
 */
export function accountLine(account) {
  const { email, own, orgName, plan, stopsAtLimit } = account;
  const notes = [
    orgName,
    planName(plan),
    own && email && 'Terminal login',
    stopsAtLimit === false && 'Uses credits past the limit',
  ];
  return { name: email || accountName({ ...account, plan: undefined }), notes: notes.filter(Boolean) };
}

/** All figures say used and remaining. A reset never turns yesterday's reading into zero. */
export function quotaLine(window, now = Date.now()) {
  const known = knownWindow(window, now);
  const expired = window.resetsAt && window.resetsAt <= now;
  const figure = known
    ? `${Number(window.percent.toFixed(1))}% used · ${Number((100 - window.percent).toFixed(1))}% remaining`
    : 'Usage unknown';
  const reset = expired ? 'Reset passed · refresh needed' : resetText(window.resetsAt, now) || 'Reset time unknown';
  return { known, figure, reset };
}

/**
 * How much of its plan an account has used, in a few words for its line, and the most used of its session and weekly
 * windows for its bar. Null for the bar where none is known.
 * @param {AccountView} account
 * @param {number} [now]
 * @returns {{ text: string, top: number | null }}
 */
export function usageSummary(account, now = Date.now()) {
  if (account.signedIn === false) return { text: 'Signed out', top: null };
  const shown = shownWindows(account).filter(
    (window) => (window.kind === 'session' || window.kind === 'weekly') && knownWindow(window, now)
  );
  if (!shown.length) {
    if (account.quota?.state === 'loading' && !account.quota.checkedAt) return { text: 'Checking…', top: null };
    return { text: account.quota?.state === 'error' ? 'Couldn’t check' : 'Usage unknown', top: null };
  }
  const name = { session: 'Session', weekly: 'Weekly' };
  return {
    // As the status bar says it: nearly used up is never rounded up to used up.
    text: shown.map((window) => `${name[window.kind]} ${limitPercentText(window.percent)}`).join(' · '),
    top: Math.max(...shown.map((window) => window.percent)),
  };
}

/** @param {AccountView} account */
export function quotaDetails(account) {
  const quota = account.quota;
  const area = el('<div class="st-account-quota"></div>');
  const fresh = freshQuota(quota);
  for (const window of shownWindows(account)) {
    const { known, figure, reset } = quotaLine(window);
    const row = el(
      html`<div class="st-quota-window">
        <span>${limitLabel(window)}</span>
        <span class="st-quota-figure">${figure}${known && !fresh ? ' · last reading' : ''}</span>
        <span class="st-hint st-quota-reset">${reset}</span>
      </div>`
    );
    if (known) {
      const meter = el(
        html`<progress max="100" value="${window.percent}" aria-label="${limitLabel(window)} used"></progress>`
      );
      row.append(meter);
    }
    area.append(row);
  }
  const state = quota?.state;
  const health =
    account.signedIn === false ? 'Signed out' : account.signedIn === true ? 'Signed in' : 'Sign-in not confirmed';
  const detail = quota?.error || (state === 'unknown' ? 'Plan usage unavailable.' : '');
  const retry =
    state === 'error' && quota.retryAt
      ? ` Retry after ${new Date(quota.retryAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`
      : '';
  area.append(el(html`<p class="st-hint">${health} · ${quotaAge(quota)}${detail ? ` · ${detail}` : ''}${retry}</p>`));
  return area;
}

/**
 * What a login spends past its plan's limits, and for Claude whether its turns stop there instead (see PlanLimitStop
 * in providers/contract.js).
 * @param {ProviderDescriptor} provider
 * @param {AccountView & { quota?: { extra?: import('../../providers/contract.js').ExtraUsage } }} account
 * @param {(stop: boolean) => Promise<void>} save
 */
export function creditsDetails(provider, account, save) {
  const area = el('<div class="st-account-credits"></div>');
  const extra = account.quota?.extra;
  area.append(
    el(
      html`<div class="st-quota-window">
        <span>Usage credits</span>
        <span class="st-quota-figure">${extra ? extraUsageText(extra) : 'Unknown'}</span>
      </div>`
    )
  );
  if (provider.id === 'claude') {
    area.append(
      toggle({
        label: 'Stop at the plan limit',
        hint: 'Don’t spend usage credits once a session or weekly limit is used up. On by default.',
        checked: account.stopsAtLimit !== false,
        onChange: save,
      })
    );
  }
  return area;
}

/**
 * The lines of a service's accounts, the user's own first. A login listed twice is drawn once, as its first line, and
 * that line keeps the copies to be forgotten from its menu.
 * @param {AccountView[]} accounts
 * @returns {(AccountView & { copies: AccountView[] })[]}
 */
export function accountRows(accounts) {
  const rows = accounts
    .filter((account) => account.sameAs === undefined)
    .map((account) => ({ ...account, copies: [] }));
  for (const copy of accounts.filter((account) => account.sameAs !== undefined)) {
    const first = rows.find((row) => row.id === copy.sameAs);
    if (!first) continue;
    first.copies.push(copy);
    // The copy in use is this login in use.
    if (copy.inUse) first.inUse = true;
  }
  return rows;
}

/**
 * One service's accounts, asked for again after every change.
 * @param {ProviderDescriptor} provider
 * @param {import('./main.js').PageContext} ctx
 */
function serviceSection(provider, { settings, said }) {
  const section = el(
    html`<section class="st-accounts-service" aria-label="${provider.name} accounts">
      <div class="st-accounts-head">
        <span class="st-accounts-mark" aria-hidden="true">${raw(avatarSvg(provider.avatar))}</span>
        <h2>${provider.name}</h2>
      </div>
      <div class="st-account-list" role="list"><p class="st-hint st-account-looking">Looking...</p></div>
    </section>`
  );
  const list = /** @type {HTMLElement} */ (section.querySelector('.st-account-list'));
  const open = new Set();
  /** @type {AccountView[]} */
  let shown = [];
  /** @type {{ message?: string, retry: () => void } | null} the sign-in going on, or one that failed: its `message` */
  let signing = null;

  /** Runs a change, and draws the list as it is after it. */
  const change = async (doing) => {
    try {
      await doing();
    } catch (err) {
      said(errorText(err), true);
    }
    if (section.isConnected) await draw();
  };

  // The ways to sign in, as the welcome wizard offers them: the usual one first.
  const ways = provider.signIn ?? [];
  /** Signs in through the browser: a new account, or an added one again. Waits as long as the user takes. */
  const signIn = async (start) => {
    const retry = () => signIn(start);
    const mine = (signing = { retry });
    paint();
    const { ok, message } = await start();
    // One started since called this one off: its line stays.
    if (signing !== mine) return;
    signing = ok || !message ? null : { message, retry };
    paint();
    if (section.isConnected) await draw();
  };
  const add = (way) => signIn(() => api.accounts.add(provider.id, way));
  const addButton = button('Add account...', () => {
    if (ways.length < 2) return add(ways[0]?.id ?? '');
    openMenu(
      addButton,
      ways.map((way) => ({ label: way.label, about: way.hint, action: () => add(way.id) })),
      { align: 'right' }
    );
  });
  if (ways.length > 1) addButton.setAttribute('aria-haspopup', 'menu');
  section.querySelector('.st-accounts-head').append(addButton);

  // What is said of Use where a conversation stays in the account it started in (see accountPerConversation).
  const useAbout = provider.accountPerConversation ? 'For new conversations' : '';
  const use = (account) => change(() => api.accounts.use(provider.id, account.id));
  const signInAgain = (account) => signIn(() => api.accounts.signInAgain(provider.id, account.id, ways[0]?.id ?? ''));
  const menu = (anchor, account) => {
    const items = [
      !account.inUse && account.signedIn === true && { label: 'Use', about: useAbout, action: () => use(account) },
      !account.own && account.signedIn === false && { label: 'Sign in again...', action: () => signInAgain(account) },
      { label: 'Refresh usage', action: () => draw().catch((err) => said(errorText(err), true)) },
      account.command && {
        label: 'Copy terminal command',
        about: `Runs ${provider.id} in this account`,
        action: () => navigator.clipboard.writeText(account.command).then(() => said('Copied.')),
      },
      { separator: true },
      account.own
        ? account.signedIn && {
            label: 'Disconnect...',
            about: `Signs ${programOf(provider)} out in your terminal too`,
            action: async () => {
              const ok = await confirmDialog(
                `Disconnect ${accountLine(account).name}? This signs ${programOf(provider)} out in your terminal too.`,
                { title: 'Disconnect', ok: 'Disconnect' }
              );
              if (ok) await change(() => api.accounts.remove(provider.id, account.id));
            },
          }
        : {
            label: 'Remove...',
            about: 'Signs it out here and forgets it',
            action: async () => {
              const ok = await confirmDialog(`Remove ${accountLine(account).name}? It is signed out here.`, {
                title: 'Remove account',
                ok: 'Remove',
              });
              if (ok) await change(() => api.accounts.remove(provider.id, account.id));
            },
          },
      account.copies.length > 0 && {
        label: 'Forget the copy added here',
        about: account.own ? 'The same login as your terminal' : 'The same login, added twice',
        action: () =>
          change(async () => {
            for (const copy of account.copies) await api.accounts.remove(provider.id, copy.id);
          }),
      },
    ].filter(Boolean);
    // No separator at the end, as for the terminal login when it is signed out.
    if (items.at(-1)?.separator) items.pop();
    anchor.classList.add('open');
    openMenu(anchor, items, { align: 'right', onClose: () => anchor.classList.remove('open') });
  };

  /** @param {AccountView & { copies: AccountView[] }} account */
  const line = (account) => {
    const { name, notes } = accountLine(account);
    const { text, top } = usageSummary(account);
    const unfolded = open.has(account.id);
    const details = `st-account-details-${provider.id}-${account.id || 'own'}`;
    const node = el(
      html`<div class="st-account" role="listitem">
        <div class="st-account-line">
          <button
            class="st-account-fold"
            type="button"
            aria-expanded="${String(unfolded)}"
            aria-controls="${details}"
            aria-label="Limits and settings of ${name}"
          >
            ${raw(CHEVRON)}
          </button>
          <div class="st-account-info">
            <span class="st-account-name" title="${name}">${name}</span>
            <span class="st-hint" title="${notes.join(' · ')}">${notes.join(' · ')}</span>
          </div>
          <div class="st-account-usage">
            <span>${text}</span>
            ${
              top === null
                ? ''
                : html`<span class="st-account-bar" data-level="${usageLevel(top)}" aria-hidden="true"
                    ><i style="width: ${Math.min(100, top)}%"></i
                  ></span>`
            }
          </div>
          <div class="st-account-state"></div>
          <button class="st-account-more" type="button" aria-haspopup="menu" aria-label="More for ${name}">
            ${raw(smallIcon.more())}
          </button>
        </div>
        <div class="st-account-details" id="${details}" ${unfolded ? '' : raw('hidden')}></div>
      </div>`
    );
    const state = node.querySelector('.st-account-state');
    if (account.inUse && account.signedIn !== false) state.append(el('<span class="st-account-in-use">In use</span>'));
    else if (account.signedIn === true) {
      const useButton = button('Use', () => use(account), { kind: 'primary' });
      useButton.title = useAbout;
      state.append(useButton);
    } else if (account.signedIn === false && !account.own)
      state.append(button('Sign in...', () => signInAgain(account)));
    const fold = /** @type {HTMLButtonElement} */ (node.querySelector('.st-account-fold'));
    const body = /** @type {HTMLElement} */ (node.querySelector('.st-account-details'));
    const fill = () =>
      body.replaceChildren(
        quotaDetails(account),
        creditsDetails(provider, account, (stop) =>
          api.accounts.stopAtLimit(provider.id, account.id, stop).then(
            () => said('Saved.'),
            (err) => said(errorText(err), true)
          )
        )
      );
    if (unfolded) fill();
    fold.addEventListener('click', () => {
      const unfold = !open.has(account.id);
      if (unfold) open.add(account.id);
      else open.delete(account.id);
      fold.setAttribute('aria-expanded', String(unfold));
      body.hidden = !unfold;
      if (unfold) fill();
    });
    const more = /** @type {HTMLButtonElement} */ (node.querySelector('.st-account-more'));
    more.addEventListener('click', () => menu(more, account));
    return node;
  };

  /** The line of an account being signed in, or of a sign-in that didn't go through. */
  const signingLine = () => {
    if (!signing) return null;
    const failed = Boolean(signing.message);
    const node = el(
      html`<div class="st-account st-account-signing${failed ? ' failed' : ''}" role="listitem">
        <div class="st-account-line">
          <span class="${failed ? 'st-account-failed' : 'st-account-spinner'}" aria-hidden="true"
            >${failed ? '!' : ''}</span
          >
          <div class="st-account-info" role="status">
            <span class="st-account-name"
              >${failed ? 'Sign-in didn’t finish' : 'Finish signing in in your browser'}</span
            >
            <span class="st-hint"
              >${
                failed
                  ? signing.message
                  : provider.opensSignInPage
                    ? 'Choose the account or workspace to add.'
                    : 'Choose the account or organization to add. Personal and team accounts can use the same email.'
              }</span
            >
          </div>
        </div>
      </div>`
    );
    const actions = node.querySelector('.st-account-line');
    if (failed) actions.append(button('Try again', signing.retry));
    else {
      if (provider.opensSignInPage) {
        const again = el('<button class="st-account-link" type="button">Open the page again</button>');
        again.addEventListener('click', () => api.accounts.reopenSignIn(provider.id));
        node.querySelector('.st-account-info .st-hint').append(' ', again);
      }
      actions.append(button('Cancel', () => api.accounts.cancelAdd(provider.id)));
    }
    return node;
  };

  /** Draws what is known, without asking again. */
  const paint = () => {
    list.replaceChildren(...accountRows(shown).map(line), ...[signingLine()].filter(Boolean));
    if (proactiveNote) {
      proactiveNote.textContent = shown[0]?.proactiveStatus || '';
      proactiveNote.hidden = !proactive || !proactiveNote.textContent;
    }
  };

  let drawing = false;
  let refreshedAt = 0;
  const draw = async (refresh = true) => {
    if (drawing) return;
    drawing = true;
    try {
      const rows = await api.accounts.quota(provider.id, refresh);
      if (refresh) refreshedAt = Date.now();
      // Nothing was asked yet, as on the first visit: Looking... stays until it was, rather than a list that changes.
      if (!refresh && !rows.some((row) => row.quota?.checkedAt)) return;
      // Nor is it drawn again as it was, which would close a menu open over it.
      if (JSON.stringify(rows) === JSON.stringify(shown)) return;
      shown = rows;
      paint();
    } finally {
      drawing = false;
    }
  };

  let proactive = settings.accounts?.[provider.id]?.proactive === true;
  let threshold = settings.accounts?.[provider.id]?.proactiveThreshold || 90;
  /** @type {HTMLElement | null} */
  let proactiveNote = null;
  if (provider.accountPerConversation) {
    section.append(
      el(
        html`<p class="st-hint st-accounts-note">
          New ${provider.name} conversations start in the account in use. One that has started stays in its account:
          ${provider.name} can’t carry a conversation to another account.
        </p>`
      )
    );
  } else {
    const saveRotation = () =>
      api.accounts.proactive(provider.id, proactive, threshold).then(
        () => said('Saved.'),
        (err) => said(errorText(err), true)
      );
    const before = toggle({
      label: 'Switch before a usage limit',
      hint: 'Before a new turn, move to an account with room once a window reaches the level below.',
      checked: proactive,
      onChange: (on) => {
        proactive = on;
        at.hidden = !on;
        paint();
        return saveRotation();
      },
    });
    const at = el('<div class="st-row st-accounts-threshold"><span>Switch at</span></div>');
    at.append(
      choice({
        label: 'Switch at',
        value: String(threshold),
        options: [50, 60, 70, 80, 90, 95, 99].map((value) => ({ value: String(value), label: `${value}% used` })),
        onSave: (value) => {
          threshold = Number(value);
          return saveRotation();
        },
      })
    );
    at.hidden = !proactive;
    proactiveNote = el('<p class="st-hint st-accounts-decision" aria-live="polite" hidden></p>');
    before.append(at, proactiveNote);
    section.append(
      el('<h3 class="st-accounts-sub">When an account runs low</h3>'),
      el('<div class="st-accounts-rules"></div>')
    );
    section.querySelector('.st-accounts-rules').append(
      before,
      toggle({
        label: 'Switch at a limit without asking',
        hint: 'Otherwise the conversation asks before it goes on in the next account.',
        checked: settings.accounts?.[provider.id]?.switchOnLimit === true,
        onChange: (on) =>
          api.accounts.switchOnLimit(provider.id, on).then(
            () => said('Saved.'),
            (err) => said(errorText(err), true)
          ),
      })
    );
  }

  draw(false)
    .then(() => draw())
    .catch((err) => said(errorText(err), true));
  const timer = setInterval(() => {
    if (!section.isConnected || !section.closest('.st-open')) {
      clearInterval(timer);
      return;
    }
    if (document.visibilityState === 'hidden') return;
    draw(Date.now() - refreshedAt >= 60_000).catch((err) => said(errorText(err), true));
  }, 15_000);
  return section;
}

/** @param {import('./main.js').PageContext} ctx */
export function accountsPage(ctx) {
  return ctx.providers.filter((provider) => provider.accounts).map((provider) => serviceSection(provider, ctx));
}
