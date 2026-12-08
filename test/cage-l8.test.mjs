// scripts/cage-l8.mjs (npm run fill:cage-l8): it copies a build into packages/cage-l8 only when every verifier key is the deployed one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILDS, PIN_FILE, checkBuild, sha256, swapIn } from '../scripts/cage-l8.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SCRIPT = join(ROOT, 'scripts/cage-l8.mjs');
const PIN = JSON.parse(readFileSync(PIN_FILE, 'utf8'));
const MANAGED = join(ROOT, 'contracts/managed');
const needBuilds = BUILDS.every((b) => existsSync(join(MANAGED, b, 'keys'))) ? false : 'needs npm run compile:all';
const scratch = () => mkdtempSync(join(tmpdir(), 'cage l8 ')); // a space in the path on purpose

function fakeBuild(dir, circuits, compiler = '0.31.1') {
  for (const d of ['compiler', 'keys', 'zkir', 'contract']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'compiler/contract-info.json'), JSON.stringify({ 'compiler-version': compiler, circuits: [{ name: 'pureOne', pure: true }, ...circuits.map((name) => ({ name, pure: false }))] }));
  writeFileSync(join(dir, 'contract/index.js'), 'export {};\n');
  const keys = {};
  for (const c of circuits) {
    writeFileSync(join(dir, 'keys', `${c}.verifier`), `vk ${c}`); writeFileSync(join(dir, 'keys', `${c}.prover`), `pk ${c}`); writeFileSync(join(dir, 'zkir', `${c}.zkir`), '{}');
    keys[c] = sha256(Buffer.from(`vk ${c}`));
  }
  return { address: '00'.repeat(32), compiler: '0.31.1', verifierKeys: keys };
}

test('the pin holds the two deployed contracts, every circuit a 64-hex SHA-256', () => {
  assert.equal(PIN['sealed-cage'].address.slice(0, 8), '3ac04271');
  assert.equal(PIN['dice-proof'].address.slice(0, 8), 'c2459aac');
  assert.equal(Object.keys(PIN['sealed-cage'].verifierKeys).length, 11);
  assert.equal(Object.keys(PIN['dice-proof'].verifierKeys).length, 8);
  for (const b of BUILDS) { assert.equal(PIN[b].compiler, '0.31.1'); for (const h of Object.values(PIN[b].verifierKeys)) assert.match(h, /^[0-9a-f]{64}$/); }
});

test('checkBuild passes a matching build and names every kind of mismatch', () => {
  const d = scratch();
  try {
    const pin = fakeBuild(join(d, 'b'), ['a', 'b']);
    assert.deepEqual(checkBuild(join(d, 'b'), pin), []);
    writeFileSync(join(d, 'b/keys/b.verifier'), 'vk tampered');
    assert.match(checkBuild(join(d, 'b'), pin).join('\n'), /^b: verifier key sha256/m);
    assert.match(checkBuild(join(d, 'b'), { ...pin, compiler: '0.37.0' }).join('\n'), /compiler 0\.31\.1, the deployed contract was built by 0\.37\.0/);
    assert.match(checkBuild(join(d, 'b'), { ...pin, verifierKeys: { ...pin.verifierKeys, c: 'ff'.repeat(32) } }).join('\n'), /c: in the deployed contract, not in this build/);
    const { b, ...onlyA } = pin.verifierKeys;
    assert.match(checkBuild(join(d, 'b'), { ...pin, verifierKeys: onlyA }).join('\n'), /b: in this build, not in the deployed contract/);
    assert.match(checkBuild(join(d, 'nothing'), pin)[0], /not there/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('swapIn replaces the old folder only with a checked copy', () => {
  const d = scratch();
  try {
    const pin = fakeBuild(join(d, 'src'), ['a']);
    mkdirSync(join(d, 'into/x'), { recursive: true }); writeFileSync(join(d, 'into/x/old.txt'), 'old');
    assert.deepEqual(swapIn(join(d, 'src'), join(d, 'into'), 'x', pin), []);
    assert.equal(existsSync(join(d, 'into/x/old.txt')), false);
    assert.equal(existsSync(join(d, 'into/x/keys/a.verifier')), true);
    writeFileSync(join(d, 'src/keys/a.verifier'), 'vk wrong');
    assert.ok(swapIn(join(d, 'src'), join(d, 'into'), 'x', pin).length > 0);
    assert.equal(readFileSync(join(d, 'into/x/keys/a.verifier'), 'utf8'), 'vk a', 'the good folder stays');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('fill: the 0.31.1 builds match the deployed keys and are copied in', { skip: needBuilds }, () => {
  const d = scratch();
  try {
    const r = spawnSync(process.execPath, [SCRIPT, '--into', d], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /CAGE-L8: OK$/m);
    for (const b of BUILDS) for (const [c, h] of Object.entries(PIN[b].verifierKeys)) assert.equal(sha256(readFileSync(join(d, b, 'keys', `${c}.verifier`))), h, `${b} ${c}`);
    const c = spawnSync(process.execPath, [SCRIPT, '--check', '--into', d], { encoding: 'utf8' });
    assert.equal(c.status, 0, c.stderr);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('fill fails loudly on one wrong verifier key, and copies nothing', { skip: needBuilds }, () => {
  const d = scratch();
  try {
    cpSync(join(MANAGED, 'sealed-cage'), join(d, 'cage'), { recursive: true });
    const f = join(d, 'cage/keys/settleBatch.verifier');
    const vk = readFileSync(f); vk[vk.length - 1] ^= 1; writeFileSync(f, vk);
    mkdirSync(join(d, 'into'));
    const r = spawnSync(process.execPath, [SCRIPT, '--cage', join(d, 'cage'), '--into', join(d, 'into')], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /MISMATCH sealed-cage/);
    assert.match(r.stderr, /settleBatch: verifier key sha256/);
    assert.match(r.stderr, /CAGE-L8: NOT FILLED/);
    for (const b of BUILDS) assert.equal(existsSync(join(d, 'into', b)), false, `${b} was not copied`);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('a bad second build leaves the first where it was: nothing is swapped in, and no temporary folder is left', { skip: needBuilds }, () => {
  const d = scratch();
  try {
    cpSync(join(MANAGED, 'dice-proof'), join(d, 'dice'), { recursive: true });
    const f = join(d, 'dice/keys/finish.verifier');
    const vk = readFileSync(f); vk[0] ^= 1; writeFileSync(f, vk);
    mkdirSync(join(d, 'into/sealed-cage'), { recursive: true }); writeFileSync(join(d, 'into/sealed-cage/old.txt'), 'old');
    const r = spawnSync(process.execPath, [SCRIPT, '--dice', join(d, 'dice'), '--into', join(d, 'into')], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /finish: verifier key sha256/);
    assert.equal(readFileSync(join(d, 'into/sealed-cage/old.txt'), 'utf8'), 'old', 'the old cage folder is untouched');
    assert.deepEqual(readdirSync(join(d, 'into')), ['sealed-cage']);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
