// endpoints.mjs and cage-ng.mjs read no default path (outside reviews 12-07 and 12-18).
// Each case runs in a child process with a clean environment and an empty home folder, so nothing real is read or sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = () => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'hall-cage-home-'));
const ENV_LINES = 'NIGHTGATE_NODE_URL=wss://node.invalid\nNIGHTGATE_INDEXER_HTTP_URL=https://indexer.invalid/api\nNIGHTGATE_INDEXER_WS_URL=wss://indexer.invalid/ws\n';
const node = (args, env) => {
  try { return { code: 0, out: execFileSync(process.execPath, args, { cwd: ROOT, env: { PATH: process.env.PATH, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; }
  catch (e) { return { code: e.status, out: `${e.stdout}${e.stderr}` }; }
};
const missing = (env) => JSON.parse(node(['--input-type=module', '-e', "const m = await import('./scripts/endpoints.mjs'); console.log(JSON.stringify(m.loadEndpoints().missing));"], env).out);

test('endpoints: with no ENDPOINTS_ENV, nothing under the home folder is looked at or read', () => {
  const h = home();
  // every path the loader checks or reads is recorded; with no ENDPOINTS_ENV there must be none under the home folder
  const probe = "import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; import { fileURLToPath } from 'node:url'; const seen = [];"
    + " for (const k of ['existsSync', 'readFileSync', 'statSync', 'lstatSync', 'accessSync', 'openSync', 'readdirSync', 'readFile', 'stat', 'lstat', 'access', 'open', 'readdir', 'createReadStream', 'opendirSync', 'opendir', 'realpathSync', 'realpath', 'exists', 'copyFileSync', 'cpSync']) { const o = fs[k]; if (typeof o !== 'function') continue; fs[k] = (p, ...a) => { seen.push(p instanceof URL ? fileURLToPath(p) : String(p)); return o.call(fs, p, ...a); }; }"
    + " for (const k of ['readFile', 'stat', 'lstat', 'access', 'open', 'readdir', 'opendir', 'realpath']) { const o = fs.promises[k]; fs.promises[k] = (p, ...a) => { seen.push(p instanceof URL ? fileURLToPath(p) : String(p)); return o.call(fs.promises, p, ...a); }; }"
    + " const le = process.loadEnvFile; process.loadEnvFile = (p, ...a) => { seen.push(String(p ?? '.env')); return le.call(process, p, ...a); };"
    + " syncBuiltinESMExports(); const m = await import('./scripts/endpoints.mjs'); const r = m.loadEndpoints();"
    + " console.log(JSON.stringify({ missing: r.missing, home: seen.filter((p) => p.startsWith(process.env.HOME)) }));";
  const r = node(['--input-type=module', '-e', probe], { HOME: h });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(JSON.parse(r.out), { missing: ['node', 'indexer', 'indexerWS'], home: [] });
  // the probe does see a read: with ENDPOINTS_ENV naming a file under the home folder, that path is recorded
  fs.writeFileSync(path.join(h, 'named.env'), ENV_LINES);
  const c = node(['--input-type=module', '-e', probe], { HOME: h, ENDPOINTS_ENV: path.join(h, 'named.env') });
  assert.equal(c.code, 0, c.out); assert.ok(JSON.parse(c.out).home.includes(path.join(h, 'named.env')), c.out);
  fs.rmSync(h, { recursive: true });
});

test('endpoints: a file named in ENDPOINTS_ENV is read; a named file that is not there is reported, not skipped', () => {
  const h = home(); const f = path.join(h, 'endpoints.env'); fs.writeFileSync(f, ENV_LINES);
  assert.deepEqual(missing({ HOME: h, ENDPOINTS_ENV: f }), []);
  assert.deepEqual(missing({ HOME: h, ENDPOINTS_ENV: path.join(h, 'gone.env') }), ['node', 'indexer', 'indexerWS', 'ENDPOINTS_ENV (names a file that is not there)']);
  assert.deepEqual(missing({ HOME: h, ENDPOINTS_ENV: '' }), ['node', 'indexer', 'indexerWS'], 'empty means unset');
  fs.rmSync(h, { recursive: true });
});

test('cage-ng: without NOTARY_DIR it stops before anything loads or is sent (exit 2)', () => {
  const h = home();
  const r = node(['scripts/cage-ng.mjs', '1', '1'], { HOME: h, DRY: '1' });
  assert.equal(r.code, 2, r.out); assert.match(r.out, /set NOTARY_DIR .*Nothing was sent/);
  fs.rmSync(h, { recursive: true });
});
