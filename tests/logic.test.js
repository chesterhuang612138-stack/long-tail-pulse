/* Long-Tail Pulse — logic tests. Run: node tests/logic.test.js
 * No dependencies: app.js exports its pure helpers under Node. */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const P = require('../app.js');

let n = 0;
function ok(cond, msg) { assert.ok(cond, msg); n++; }

// Formatting: missing values are "—", never invented numbers.
assert.strictEqual(P.fmtUsd(null), '—'); n++;
assert.strictEqual(P.fmtPct(undefined), '—'); n++;
assert.strictEqual(P.fmtPrice(1445.8), '$1,445.80'); n++;
assert.strictEqual(P.fmtPrice(0.000002858), '$0.00000286'); n++; // no 2.9e-06
assert.strictEqual(P.fmtUsd(17504306323), '$17.50B'); n++;
assert.strictEqual(P.timeAgo('not-a-date'), '—'); n++;
assert.strictEqual(P.median([]), null); n++;

// Rotation: missing change sorts last, not as a fake 0%.
const rot = P.computeRotation([
  { id: 'meme-token', name: 'Meme', market_cap: 100, market_cap_change_24h: 5, volume_24h: 10 },
  { id: 'solana-ecosystem', name: 'Solana Ecosystem', market_cap: null, market_cap_change_24h: null, volume_24h: null },
  { id: 'depin', name: 'DePIN', market_cap: 50, market_cap_change_24h: -3, volume_24h: 5 },
  { id: 'not-tracked', name: 'Nope', market_cap: 1, market_cap_change_24h: 99, volume_24h: 1 }
]);
assert.deepStrictEqual(rot.map(r => r.id), ['meme-token', 'depin', 'solana-ecosystem']); n++;
assert.strictEqual(rot[0].heat, 0.1); n++;
assert.strictEqual(P.sortRotation(rot, 'mcap')[2].id, 'solana-ecosystem'); n++;

// Movers: gainers and losers never overlap, even with few coins.
const coins = [9, 5, 1, -2].map((v, i) => ({ name: 'C' + i, symbol: 'c' + i, price_change_percentage_24h: v }));
const mv = P.computeMovers(coins, 5);
assert.strictEqual(mv.gainers.length, 4); n++;
assert.strictEqual(mv.losers.length, 0); n++;
const mv2 = P.computeMovers(coins.concat([{ name: 'X', price_change_percentage_24h: null }]), 2);
assert.deepStrictEqual(mv2.losers.map(c => c.name), ['C3', 'C2']); n++;

// Pool flags.
assert.deepStrictEqual(P.poolFlags({ fdv_usd: '3000', reserve_in_usd: '500' }).map(f => f.label),
  ['micro FDV', 'thin liquidity']); n++;
assert.strictEqual(P.poolFlags({ fdv_usd: '900000', reserve_in_usd: '50000' })[0].label, 'fresh'); n++;
ok(P.poolIsFlagged({ fdv_usd: '3000', reserve_in_usd: '5000' }), 'flagged pool detected');

// Wallet address shape check (public address only).
ok(P.isValidSolanaAddress('11111111111111111111111111111111' /* Solana System Program */), 'valid base58 address');
ok(!P.isValidSolanaAddress('not an address'), 'rejects junk');
ok(!P.isValidSolanaAddress('0OIl'.repeat(10)), 'rejects non-base58 chars');

// End-to-end on the labelled snapshot: insights + brief agree with the data.
const snap = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'demo-data.json'), 'utf8'));
const d = snap.data;
const ins = P.computeInsights(d);
assert.strictEqual(ins.leader.name, 'Meme'); n++;
assert.strictEqual(ins.breadthTotal, 10); n++; // Solana Ecosystem reports no change
assert.strictEqual(ins.poolCount, 20); n++;
ok(ins.poolFlagged > 0 && ins.poolFlaggedShare <= 1, 'pool risk share sane');
const brief = P.buildBrief(d);
ok(brief.length >= 5, 'brief has 5+ computed sentences');
ok(brief[0].includes('Meme') && brief[0].includes('spread'), 'brief leads with rotation conclusion');
const text = P.briefToText(d, { sourceLine: 'Source: test' });
ok(text.includes('•') && text.endsWith('Source: test') && !text.includes('<strong>'),
  'shareable text is plain and carries provenance');

// Empty / partial data must not throw.
assert.deepStrictEqual(P.buildBrief({}), []); n++;
assert.strictEqual(P.computeInsights({}).leader, null); n++;
P.computeRotation(null); P.computeMovers(null, 5); n++;

console.log('All ' + n + ' assertions passed.');
