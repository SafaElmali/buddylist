// A made-up Codex CLI (fake-codex-accounts.js) runnable as a program, in a throwaway home, for unit tests and real
// Electron checks. Nothing reaches a real ~/.codex.
import fs from 'node:fs';
import path from 'node:path';

/**
 * @param {string} root  a temporary folder: its home/.codex is the user's own Codex home here
 * @param {{ node?: string, logins?: object[] }} [opts]  `logins`: the ones sign-ins go to, in turn
 */
export function fakeCodex(root, { node = process.execPath, logins } = {}) {
  const home = path.join(root, 'home');
  const own = path.join(home, '.codex');
  fs.mkdirSync(own, { recursive: true });
  const binary = path.join(root, 'codex');
  // A Node shebang points at the runner, not at Electron or the user's Codex.
  fs.writeFileSync(
    binary,
    `#!${node}\nimport(${JSON.stringify(new URL('./fake-codex-accounts.js', import.meta.url).href)});\n`
  );
  fs.chmodSync(binary, 0o755);
  const log = path.join(root, 'fake-codex.log');
  const loginsFile = path.join(root, 'logins.json');
  if (logins) fs.writeFileSync(loginsFile, JSON.stringify(logins));
  /** Signs a home in as `who`, as a sign-in would have. */
  const signIn = (dir, who) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'fake-login.json'), JSON.stringify(who));
  };
  /** What was asked of it, by which home. */
  const asked = () =>
    fs.existsSync(log)
      ? fs
          .readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
  return {
    binary,
    home,
    own,
    log,
    signIn,
    asked,
    env: {
      HOME: home,
      PATH: process.env.PATH,
      CODEX_HOME: own,
      FAKE_CODEX_LOG: log,
      ...(logins && { FAKE_CODEX_LOGINS: loginsFile }),
    },
  };
}
