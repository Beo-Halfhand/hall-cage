// RISK-4 (outside review, 12-07): settleOne checks `debit <= roundCap` per line, not per player, and nothing stops one Entry naming the same
// player on two lines. So a seat whose atRisk is above roundCap can lose a multiple of roundCap in one round. The deployed cage is locked,
// so the fix belongs to the v2 contracts (docs/DICE-PROOF-V2.md, "Addendum: RISK-3 and RISK-4").
//
// The first test pins what the deployed contract does today. The second is the v2 rule, run against today's contract: it fails, and is
// marked todo so `npm test` stays green. When the v2 contract lands, drop the todo and flip the first test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simChain, idOf, b32, NIGHT } from './sim-chain.mjs';
import { batchWidth } from './batch-width.mjs';

const WIDTH = batchWidth(new URL(`${process.env.MANAGED ?? '../contracts/managed/sealed-cage'}/contract/index.js`, import.meta.url));
const ROUND_CAP = 10n * NIGHT;
const NONE_LINE = { is_some: false, value: { id: new Uint8Array(32), debit: 0n, credit: 0n } };
const line = (sk, debit = 0n, credit = 0n) => ({ is_some: true, value: { id: idOf(sk), debit, credit } });
const entry = (t, roundNo, lines) => ({ table: BigInt(t), roundNo: BigInt(roundNo), houseCut: 0n, lines: [...lines, ...Array(6 - lines.length).fill(NONE_LINE)] });
const batch = (e) => [{ is_some: true, value: e }, ...Array(WIDTH - 1).fill({ is_some: false, value: e })];

/** Table 1: A sits with 5 × roundCap at risk, B with roundCap. The block clock stands still. */
function table() {
  const T = 1_900_000_000n;
  const chain = simChain({ clock: () => T, cap: ROUND_CAP });
  const A = b32(), B = b32();
  for (const sk of [A, B]) chain.call(sk, 'deposit', { bytes: b32() }, 100n * NIGHT, new Uint8Array(32), 0n, 0n);
  chain.call(A, 'sit', 1n, 5n * ROUND_CAP, T);
  chain.call(B, 'sit', 1n, ROUND_CAP, T);
  const bal = (sk) => chain.state().balance.lookup(idOf(sk));
  // One Entry, round 1: two debit lines for A, each at roundCap, and one credit for B.
  const twoLinesForA = () => chain.call(chain.judge.sk, 'settleBatch', batch(entry(1, 1, [line(A, ROUND_CAP), line(A, ROUND_CAP), line(B, 0n, 2n * ROUND_CAP)])), T);
  return { chain, A, B, bal, twoLinesForA };
}

test('RISK-4, the deployed rule today: two debit lines for one player in one Entry land, and the round takes 2 × roundCap', () => {
  const { A, B, bal, twoLinesForA } = table();
  twoLinesForA();
  assert.equal(bal(A), 100n * NIGHT - 2n * ROUND_CAP, 'A lost twice roundCap in one round');
  assert.equal(bal(B), 100n * NIGHT + 2n * ROUND_CAP);
});

test('RISK-4, the v2 rule: one Entry names a player on one line at most, so a round never takes more than roundCap from anyone',
  { todo: 'v2 contracts: distinct Line.id per Entry (docs/DICE-PROOF-V2.md addendum). Fails against the deployed cage, which is locked' },
  () => {
    const { A, bal, twoLinesForA } = table();
    assert.throws(twoLinesForA, /one line per player|duplicate/i, 'the v2 cage refuses an Entry that names a player twice');
    assert.equal(bal(A), 100n * NIGHT);
  });
