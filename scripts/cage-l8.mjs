// Fills packages/cage-l8/ with the deployed 0.31.1 builds of the cage (sealed-cage, cage4) and dice-proof, which the Ledger 9 scripts
// import (scripts/l9-cage.mjs, scripts/dice-chain.mjs). They are gitignored (45 MB of proving keys), so a fresh clone has to make them:
//
//   npm run compile:all          compactc 0.31.1 (.compact-version) builds contracts/managed/{sealed-cage,dice-proof}
//   npm run fill:cage-l8         checks those builds against the deployed contracts, then copies them in
//
// The check: compiler 0.31.1, the same circuits as the deployed contract, and every circuit's verifier key the same SHA-256 as the one on
// chain, pinned in packages/cage-l8/deployed-keys.json (read from the Preprod indexer on 2026-12-08). One wrong key and nothing is
// copied: it prints each mismatch and exits 1, and packages/cage-l8 stays as it was. A build that passes is copied to a temporary
// folder, hashed again there, and only then swapped in.
//
//   node scripts/cage-l8.mjs [--cage DIR] [--dice DIR] [--into DIR]   fill (defaults: contracts/managed/…, packages/cage-l8)
//   node scripts/cage-l8.mjs --check [--into DIR]                     check what is already in packages/cage-l8, copy nothing
//   node scripts/cage-l8.mjs --chain [...]                            also read every verifier key from chain and hold the pin to it
//                                                                     (needs MIDNIGHT_INDEXER / MIDNIGHT_INDEXER_WS, as scripts/endpoints.mjs)
// Sends nothing. Prints "CAGE-L8: OK" or "CAGE-L8: NOT FILLED"/"CAGE-L8: MISMATCH" last.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const PIN_FILE = join(ROOT, 'packages/cage-l8/deployed-keys.json');
export const BUILDS = ['sealed-cage', 'dice-proof'];

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** Every problem with one build against its pin, as a list of lines. An empty list is a pass. */
export function checkBuild(dir, pin) {
  const bad = [];
  if (!existsSync(dir)) return [`${dir}: not there (run npm run compile:all with compactc ${pin.compiler} first)`];
  const infoFile = join(dir, 'compiler/contract-info.json');
  if (!existsSync(infoFile)) return [`${infoFile}: not there`];
  const info = JSON.parse(readFileSync(infoFile, 'utf8'));
  if (info['compiler-version'] !== pin.compiler) bad.push(`compiler ${info['compiler-version']}, the deployed contract was built by ${pin.compiler}`);
  const circuits = info.circuits.filter((c) => !c.pure).map((c) => c.name).sort();
  const pinned = Object.keys(pin.verifierKeys).sort();
  for (const c of pinned) if (!circuits.includes(c)) bad.push(`${c}: in the deployed contract, not in this build`);
  for (const c of circuits) if (!pinned.includes(c)) bad.push(`${c}: in this build, not in the deployed contract`);
  for (const c of pinned) {
    const f = join(dir, 'keys', `${c}.verifier`);
    if (!existsSync(f)) { bad.push(`${c}: no keys/${c}.verifier`); continue; }
    const got = sha256(readFileSync(f));
    if (got !== pin.verifierKeys[c]) bad.push(`${c}: verifier key sha256 ${got.slice(0, 16)}…, deployed ${pin.verifierKeys[c].slice(0, 16)}…`);
    if (!existsSync(join(dir, 'keys', `${c}.prover`))) bad.push(`${c}: no keys/${c}.prover`);
    if (!existsSync(join(dir, 'zkir', `${c}.zkir`))) bad.push(`${c}: no zkir/${c}.zkir`);
  }
  if (!existsSync(join(dir, 'contract/index.js'))) bad.push('no contract/index.js');
  return bad;
}

/** Copy src to into/name through a temporary folder, checked again after the copy. The old folder goes only once the new one is in. */
export function swapIn(src, into, name, pin) {
  const dest = join(into, name), tmp = join(into, `.${name}.tmp-${process.pid}`), old = join(into, `.${name}.old-${process.pid}`);
  rmSync(tmp, { recursive: true, force: true });
  cpSync(src, tmp, { recursive: true });
  const bad = checkBuild(tmp, pin);
  if (bad.length) { rmSync(tmp, { recursive: true, force: true }); return bad.map((b) => `after the copy: ${b}`); }
  if (existsSync(dest)) renameSync(dest, old);
  renameSync(tmp, dest);
  rmSync(old, { recursive: true, force: true });
  return [];
}

/** The verifier keys of a deployed contract, from the indexer: { circuit: sha256 }. Read only. */
export async function chainKeys(address) {
  const { WebSocket } = await import('ws');
  const { loadEndpoints } = await import('./endpoints.mjs');
  const { indexerPublicDataProvider } = await import('@midnight-ntwrk/midnight-js-indexer-public-data-provider');
  const { ContractState } = await import('@midnight-ntwrk/compact-runtime'); // 0.21, ledger 9
  const rt8 = await import('cage-l8/runtime'); // 0.16, ledger 8
  const EP = loadEndpoints();
  if (!EP.indexer || !EP.indexerWS) throw new Error('--chain needs MIDNIGHT_INDEXER and MIDNIGHT_INDEXER_WS (see scripts/endpoints.mjs)');
  for (const u of [EP.indexer, EP.indexerWS]) if (!/preprod/i.test(new URL(u).host)) throw new Error(`indexer host ${new URL(u).host} is not preprod. Stopping.`);
  const pub = indexerPublicDataProvider({ queryURL: EP.indexer, subscriptionURL: EP.indexerWS, webSocket: WebSocket });
  const read = await pub.queryContractState(address);
  if (!read) throw new Error(`no contract at ${address} on the indexer`);
  const cs = read.contractState.deserialize({ v8: { deserialize: (b) => rt8.ContractState.deserialize(b) }, v9: { deserialize: (b) => ContractState.deserialize(b) } });
  const out = {};
  for (const op of cs.operations()) {
    const name = typeof op === 'string' ? op : Buffer.from(op).toString('utf8');
    const vk = cs.operation(op)?.verifierKey;
    if (vk) out[name] = sha256(Buffer.from(vk));
  }
  return out;
}

async function main(argv) {
  const opt = (name) => {
    const i = argv.indexOf(name);
    if (i < 0) return null;
    if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`${name} needs a folder`);
    return resolve(argv[i + 1]);
  };
  const into = opt('--into') ?? join(ROOT, 'packages/cage-l8');
  const src = { 'sealed-cage': opt('--cage') ?? join(ROOT, 'contracts/managed/sealed-cage'), 'dice-proof': opt('--dice') ?? join(ROOT, 'contracts/managed/dice-proof') };
  const checkOnly = argv.includes('--check');
  const PIN = JSON.parse(readFileSync(PIN_FILE, 'utf8'));
  let failed = false;

  if (argv.includes('--chain')) {
    for (const name of BUILDS) {
      const pin = PIN[name];
      const onChain = await chainKeys(pin.address);
      const diff = [...new Set([...Object.keys(onChain), ...Object.keys(pin.verifierKeys)])].filter((c) => onChain[c] !== pin.verifierKeys[c]);
      if (diff.length) { failed = true; console.error(`MISMATCH ${name} ${pin.address.slice(0, 8)}…: the pin and the chain differ on ${diff.join(', ')}`); }
      else console.log(`ok  ${name} ${pin.address.slice(0, 8)}…: ${Object.keys(onChain).length} verifier keys on chain = the pin`);
    }
    if (failed) { console.error('CAGE-L8: MISMATCH (pin vs chain). Nothing was copied.'); process.exit(1); }
  }

  const problems = {};
  for (const name of BUILDS) problems[name] = checkBuild(checkOnly ? join(into, name) : src[name], PIN[name]);
  for (const name of BUILDS) {
    const where = checkOnly ? join(into, name) : src[name];
    if (problems[name].length) { failed = true; console.error(`MISMATCH ${name} (${where}) against ${PIN[name].address.slice(0, 8)}…:`); for (const p of problems[name]) console.error(`  ${p}`); }
    else console.log(`ok  ${name}: compiler ${PIN[name].compiler}, ${Object.keys(PIN[name].verifierKeys).length} verifier keys = deployed ${PIN[name].address.slice(0, 8)}…`);
  }
  if (failed) { console.error(`CAGE-L8: ${checkOnly ? 'MISMATCH' : 'NOT FILLED'}. ${checkOnly ? '' : 'packages/cage-l8 was not changed. '}These builds are not the deployed contracts; the chain would refuse their proofs.`); process.exit(1); }
  if (checkOnly) { console.log('CAGE-L8: OK (checked, nothing copied)'); return; }
  for (const name of BUILDS) {
    const bad = swapIn(src[name], into, name, PIN[name]);
    if (bad.length) { console.error(`CAGE-L8: NOT FILLED (${name}):`); for (const b of bad) console.error(`  ${b}`); process.exit(1); }
    console.log(`filled ${join(into, name)}`);
  }
  console.log('CAGE-L8: OK');
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((e) => { console.error(`CAGE-L8: FAILED: ${e.message}`); process.exit(1); });
}
