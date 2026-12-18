// dice-chain.mjs DICE_RESTORE_FROM (outside review 12-18): no default, read once from where you ran it, {who} for both wallets.
// Each case stops inside openWallet before any wallet is opened: an empty home folder, unreachable endpoints, the state folder
// in that home folder (not the checkout), nothing is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// unreachable endpoints (.invalid never resolves; "preprod" passes the host check): the module needs some to load; the cases stop before any is used
const ENDPOINTS = { NIGHTGATE_NODE_URL: 'wss://node.preprod.invalid', NIGHTGATE_INDEXER_HTTP_URL: 'https://indexer.preprod.invalid/api', NIGHTGATE_INDEXER_WS_URL: 'wss://indexer.preprod.invalid/ws' };
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// In a checkout that holds wallets, a wallet with its own state skips the restore checks and would open for real: these
// cases run only where there is no .wallets folder (a fresh clone, CI).
const HAS_WALLETS = fs.existsSync(path.join(ROOT, '.wallets')) && 'this checkout has a .wallets folder: these cases would open a real wallet, so they are skipped here';
const open = (who, env, cwd = ROOT) => {
  const h = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'hall-cage-home-'));
  const code = `const m = await import(${JSON.stringify(path.join(ROOT, 'scripts/dice-chain.mjs'))}); try { await m.openWallet(${JSON.stringify(who)}); console.log('OPENED'); } catch (e) { console.log(String(e.message)); } process.exit(0);`;
  try { return execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd, env: { PATH: process.env.PATH, HOME: h, DICE_STATE_DIR: path.join(h, 'dice-state'), ...ENDPOINTS, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }); }
  finally { fs.rmSync(h, { recursive: true, force: true }); }
};

test('dice-chain: a DICE_RESTORE_FROM without {who} is for wallet a only; b stops before anything opens', { skip: HAS_WALLETS }, () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'dice-restore-'));
  fs.writeFileSync(path.join(dir, 'a.l9-state.json'), '{}');
  assert.match(open('b', { DICE_RESTORE_FROM: path.join(dir, 'a.l9-state.json') }), /STOP: DICE_RESTORE_FROM has no \{who\} in it, so it is for wallet a only\. Nothing was sent\./);
  fs.rmSync(dir, { recursive: true });
});

test('dice-chain: a relative DICE_RESTORE_FROM is read from where you ran it; a missing one stops', { skip: HAS_WALLETS }, () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'dice-restore-'));
  // from a folder that has no such file: it stops, though the repo root (where openWallet moves to) is never consulted
  assert.match(open('a', { DICE_RESTORE_FROM: 'saved/{who}.l9-state.json' }, dir), /STOP: DICE_RESTORE_FROM names a file that is not there\. Nothing was sent\./);
  fs.rmSync(dir, { recursive: true });
});
