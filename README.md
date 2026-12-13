# Long-Tail Pulse — Solana Narrative Rotation Tracker

**Which Solana narratives are gaining market share *right now*?**

Long-Tail Pulse answers that in one screen, insight first: six computed
insight cards and an auto-written, shareable **Pulse Brief** on top, then the
evidence — an 11-narrative rotation board, Solana-ecosystem movers, the newest
onchain Solana pools with labelled risk flags, tokenized stocks, and a
read-only Solana wallet lookup. Every number is returned by the CoinGecko API
or derived from it in `app.js`; nothing is invented, and missing values render
as “—”.

![Long-Tail Pulse overview: insight strip, SOL hero and Pulse Brief](screenshots/01-overview-brief.png)

*Screenshot: labelled offline demo snapshot (real CoinGecko data captured
2026-12-06T21:08:58Z). Live mode shows the same layout with current data.*

**Track:** Analytics, Data & Media — CoinGecko API × Superteam “Long Tail” hackathon
**Stack:** vanilla HTML/CSS/JS static site — no backend, no build step, no API key, no dependencies.

## Run it (under a minute)

```bash
git clone <this-repo> && cd long-tail-pulse
python3 -m http.server 8000
# open http://localhost:8000
```

That's it — no install, no `npm`, no keys. (Opening `index.html` directly also
works for live data; some browsers block the local snapshot fetch, so serving
the folder is recommended.) The page calls the CoinGecko public API from the
browser, paces calls ~1.2s apart, caches for 5 minutes, and times out after
12s. If the live API is unreachable or rate-limited, the **Offline demo
snapshot** button loads `demo-data.json` — a real, clearly labelled snapshot —
instead of fake numbers. One failing endpoint degrades only its own section.

**Tests:** `node tests/logic.test.js` (29 assertions, no dependencies).

## What you get

- **Insight strip** — leading narrative, rotation spread (leader vs laggard,
  pts), breadth (narratives up / tracked), heat leader, fresh-pool risk share,
  tokenized-stock breadth. The day's conclusions before any table.
- **The Pulse Brief** — conclusion-first, auto-written from the API responses
  (rotation, heat, SOL vs BTC, sharpest ecosystem mover, tokenized-stock
  leader, new-pool count/median FDV/risk share). **Copy** or **download** it;
  the exported text carries its source line, so a shared brief keeps its
  provenance.
- **Narrative Rotation** — 11 Solana-relevant CoinGecko categories (AI, DePIN,
  payments, RWA, meme, tokenized stocks/treasuries/ETFs, stablecoins, Layer 1,
  Solana ecosystem) ranked by 24h market-cap change, with rotation bars and
  “heat” (24h volume ÷ market cap) separating actively-traded narratives from
  merely repriced ones. Sortable by rotation, heat, or market cap.
- **Solana Ecosystem Movers** — biggest 24h gainers/losers across the top 100
  Solana-ecosystem coins, computed client-side.
- **Fresh Pools on Solana** — newest onchain pools minutes after birth: age,
  price, FDV, 24h change/volume, transactions, GeckoTerminal links, and
  clearly labelled heuristic risk flags (micro FDV < $50k, thin liquidity
  < $1k), with a “hide flagged” filter. In the demo snapshot, 19 of 20 new
  pools trip a flag — the long tail is still minting, and most of it dies fast.
- **Tokenized Stocks** — real-world equities trading as tokens (the
  hackathon's headline theme), with breadth across tracked names.
- **Solana Wallet Lookup (read-only)** — paste a public address for its SOL
  balance and latest transactions via public Solana RPC
  (`getBalance` + `getSignaturesForAddress`), linked to Solana Explorer. No
  wallet connection, nothing signed, funds cannot move.
- **Data & Method panel** — on the page itself: every section's endpoint,
  derived formulas, cache/pacing policy, and snapshot provenance.

![Narrative Rotation board](screenshots/02-narrative-rotation.png)

![Solana Ecosystem Movers and Fresh Pools](screenshots/03-movers-fresh-pools.png)

![Tokenized Stocks and read-only wallet lookup](screenshots/04-tokenized-stocks.png)

## How CoinGecko API is used

Base: `https://api.coingecko.com/api/v3` (public free tier, no key required).

| Endpoint | Used for |
|---|---|
| `GET /simple/price?ids=solana,bitcoin,ethereum&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true` | Hero prices: SOL/BTC/ETH, 24h change & volume |
| `GET /coins/solana/market_chart?vs_currency=usd&days=7` | SOL 7-day price chart (canvas) |
| `GET /coins/categories?order=market_cap_desc` | Narrative rotation board (11 categories, filtered client-side) |
| `GET /coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=100&price_change_percentage=24h` | Top gainers / losers, computed client-side |
| `GET /coins/markets?vs_currency=usd&category=tokenized-stock&order=market_cap_desc&per_page=12&price_change_percentage=24h` | Tokenized stocks table |
| `GET /onchain/networks/solana/new_pools?page=1` | Fresh Solana pools: age, FDV, 24h change/volume, transactions, risk flags |

Derived in `app.js`, never fetched: rotation score = 24h market-cap change;
heat = 24h volume ÷ market cap; spread = leader − laggard change; breadth =
share of tracked narratives/names up; movers = sorted 24h % change; pool flags
= FDV < $50k or liquidity < $1k (heuristics, labelled as such, not advice);
median pool FDV; the Pulse Brief and insight strip are generated from these
same responses.

Verification notes: `/coins/top_gainers_losers` and
`/onchain/networks/solana/trending_pools` are Pro/key-only, so movers and
pools are derived from the free endpoints above. The hackathon's complimentary
Analyst-key claim window closed 12 Dec 2026 and no key was claimed — the app
needs none, and no key is committed anywhere (see `.env.example`).

**Honest limits:** rotation categories are CoinGecko *global* categories
chosen for Solana relevance — only “Solana Ecosystem” and the onchain pools
are Solana-specific, and the page says so. Tokenized-stock prices are the
tokens' market prices; no reference-market price is fetched, so no
premium/discount is claimed. Screenshots and the demo video use the labelled
2026-12-06 snapshot; the live demo fetches current data.

## How Solana is used

- **Onchain data:** newest Solana mainnet pools via CoinGecko's onchain API
  (`/onchain/networks/solana/new_pools`), each linked to its GeckoTerminal
  pool page, with risk flags and a hide-flagged filter.
- **Ecosystem data:** the `solana-ecosystem` category (top 100 by market cap)
  drives the movers board and the brief's sharpest-move line.
- **Hero asset:** SOL price, 24h change/volume, 7-day chart, SOL-vs-BTC gap.
- **Read-only wallet lookup:** public-address SOL balance + latest
  transactions from a public Solana RPC endpoint (with fallback), linked to
  Solana Explorer. Read-only by design — no connection, no signing.

## Why this fits the Analytics, Data & Media brief

The track asks to *“turn market data into something people read, watch and
share… The bar is insight. Show what the numbers mean, not just the numbers.”*
This is the track's own idea #2, **Narrative rotation tracker**, extended with
the long tail itself (new Solana pools) and the headline theme (“From Bitcoin
to tokenized stocks”):

- **Usefulness:** a trader/researcher opens one screen each morning — where is
  rotation flowing, what moved most, what just launched, how are tokenized
  stocks trading — and can copy the brief into a chat in one click. Optional
  5-minute auto-refresh keeps it current without hammering the free tier.
- **CoinGecko data at work:** the data *is* the product — insight cards,
  brief sentences, bars and flags are all computed from six endpoints, with
  formulas and provenance on the page.
- **Execution:** static site, runs end-to-end from this README in under a
  minute; partial-failure handling, empty states, timeouts, and unit tests
  included.
- **Solana integration:** onchain pools, ecosystem movers, SOL hero, and a
  read-only wallet lookup against public RPC.
- **Design and demo:** insight-first layout; the brief is the 3-minute story,
  and the demo video tells it hook-first in under 2 minutes.

## Project structure

```
index.html          — page structure (all sections)
styles.css          — dark dashboard styling, responsive, focus-visible states
app.js              — paced/cached fetch, derived metrics, brief, rendering, wallet lookup
demo-data.json      — labelled real API snapshot (2026-12-06) for offline demo mode
tests/logic.test.js — dependency-free Node tests for the pure logic
screenshots/        — 4 screenshots rendered from the labelled snapshot
.env.example        — documents that no key is needed; no secrets in this repo
LICENSE             — MIT
```

## Attribution

Data by [CoinGecko API](https://www.coingecko.com/en/api). Solana onchain
reads via public RPC. Prices are market data, not investment advice.

---

## 中文简介（给 Chester）

Superteam Earn 上 CoinGecko × Superteam “Long Tail” 黑客松参赛作品，**Analytics,
Data & Media（分析/数据与媒体）赛道**。一屏回答：**现在资金正在轮动到 Solana 的
哪个叙事？** 顶部先给结论（6 张洞察卡 + 可一键复制/下载的自动简报），下面是证据：
叙事轮动榜（可排序）、Solana 生态涨跌榜、最新链上新池子（带风险 flag、可过滤）、
代币化股票、只读钱包查询（公开 RPC，不连钱包不签名），页内还有 Data & Method
数据来源说明。全部数据来自 CoinGecko 免费公开 API，不用 key（Analyst key 申请
12 月 12 日已过期，没领也不需要）；离线可用标注好的真实快照演示。提交步骤见
本地 `CHECKLIST.md`（已 gitignore，不进公开仓库）。
