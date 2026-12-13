/* Long-Tail Pulse — Solana Narrative Rotation Tracker
 * Analytics, Data & Media track · CoinGecko API x Superteam "Long Tail" hackathon
 *
 * Static site: no backend, no build step, no API key (CoinGecko public free tier).
 * Every number on screen is either returned by a CoinGecko endpoint or derived
 * from one in this file (formulas are documented in README.md and on the page).
 * When live data is unavailable, the clearly labelled real snapshot in
 * demo-data.json can be loaded instead — never silent fake numbers.
 *
 * The optional Solana wallet lookup is read-only: it sends two JSON-RPC read
 * calls (getBalance, getSignaturesForAddress) to a public Solana RPC endpoint.
 * It never connects a wallet, never asks for a signature, and cannot move funds.
 */
(function () {
  'use strict';

  var API = 'https://api.coingecko.com/api/v3';
  var SOLANA_RPCS = ['https://api.mainnet-beta.solana.com', 'https://solana-rpc.publicnode.com'];
  var CACHE_KEY = 'ltp-cache-v2';
  var CACHE_TTL_MS = 5 * 60 * 1000;   // 5 min: far under the free-tier limit
  var CALL_GAP_MS = 1200;             // pacing between calls (~5-15 calls/min free tier)
  var FETCH_TIMEOUT_MS = 12000;
  var AUTO_REFRESH_MS = 5 * 60 * 1000;

  // Narratives shown in the rotation board. These are CoinGecko *global*
  // categories selected for Solana relevance; only "Solana Ecosystem" and the
  // onchain pools are Solana-specific. The page says so explicitly.
  var TRACKED_CATEGORIES = [
    'solana-ecosystem', 'artificial-intelligence', 'depin', 'payment-solutions',
    'real-world-assets-rwa', 'meme-token', 'tokenized-stock',
    'tokenized-treasuries', 'tokenized-exchange-traded-funds-etfs',
    'stablecoins', 'layer-1'
  ];

  var ENDPOINTS = {
    prices: '/simple/price?ids=solana,bitcoin,ethereum&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true',
    categories: '/coins/categories?order=market_cap_desc',
    solChart7d: '/coins/solana/market_chart?vs_currency=usd&days=7',
    solanaEcosystem: '/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=100&sparkline=false&price_change_percentage=24h',
    tokenizedStocks: '/coins/markets?vs_currency=usd&category=tokenized-stock&order=market_cap_desc&per_page=12&sparkline=false&price_change_percentage=24h',
    newPoolsSolana: '/onchain/networks/solana/new_pools?page=1'
  };

  // Human names for partial-failure messages.
  var SECTION_NAMES = {
    prices: 'hero prices', categories: 'narrative rotation',
    solChart7d: 'SOL 7-day chart', solanaEcosystem: 'ecosystem movers',
    tokenizedStocks: 'tokenized stocks', newPoolsSolana: 'fresh Solana pools'
  };

  var state = {
    data: null,          // last rendered dataset (live, cached, or snapshot)
    mode: null,          // 'live' | 'demo'
    updatedAt: null,     // Date of last successful live fetch / snapshot capture
    snapshotAt: null,    // captured_at string from demo-data.json
    rotationSort: 'change',
    hideFlaggedPools: false,
    loading: false,
    autoTimer: null
  };

  /* ---------------- pure helpers (no DOM, unit-tested) ---------------- */

  function isNum(n) { return typeof n === 'number' && isFinite(n); }

  function fmtUsd(n) {
    if (!isNum(n)) return '—';
    var abs = Math.abs(n);
    var sign = n < 0 ? '-' : '';
    if (abs >= 1e12) return sign + '$' + (abs / 1e12).toFixed(2) + 'T';
    if (abs >= 1e9) return sign + '$' + (abs / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return sign + '$' + (abs / 1e6).toFixed(2) + 'M';
    if (abs >= 1e3) return sign + '$' + (abs / 1e3).toFixed(1) + 'K';
    if (abs >= 1) return sign + '$' + abs.toFixed(2);
    if (abs > 0) return sign + '$' + abs.toFixed(4);
    return '$0';
  }

  function fmtPct(n) {
    if (!isNum(n)) return '—';
    return (n >= 0 ? '+' : '') + n.toFixed(2) + '%';
  }

  function fmtPrice(n) {
    if (!isNum(n)) return '—';
    if (n === 0) return '$0';
    var abs = Math.abs(n);
    if (abs >= 1000) return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (abs >= 1) return '$' + n.toFixed(2);
    if (abs >= 0.01) return '$' + n.toFixed(4);
    // Micro-prices (fresh pools): show significant digits, not 2.9e-06.
    var decimals = Math.min(12, Math.max(6, Math.ceil(-Math.log10(abs)) + 2));
    return '$' + n.toFixed(decimals).replace(/0+$/, '').replace(/\.$/, '.0');
  }

  function timeAgo(iso, nowMs) {
    var t = new Date(iso).getTime();
    if (!isFinite(t)) return '—';
    var ms = (nowMs || Date.now()) - t;
    if (ms < 0) ms = 0;
    var min = Math.floor(ms / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return min + 'm ago';
    var h = Math.floor(min / 60);
    if (h < 24) return h + 'h ago';
    return Math.floor(h / 24) + 'd ago';
  }

  function median(arr) {
    var clean = (arr || []).filter(isNum);
    if (!clean.length) return null;
    var s = clean.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  // Rank tracked narratives by 24h market-cap change (rotation score).
  // heat = 24h volume / market cap. Categories with missing change sort last
  // (shown as "—"), never as a fake 0%.
  function computeRotation(categories) {
    return (categories || [])
      .filter(function (c) { return c && TRACKED_CATEGORIES.indexOf(c.id) !== -1; })
      .map(function (c) {
        return {
          id: c.id, name: c.name || c.id,
          marketCap: isNum(c.market_cap) ? c.market_cap : null,
          change24h: isNum(c.market_cap_change_24h) ? c.market_cap_change_24h : null,
          volume24h: isNum(c.volume_24h) ? c.volume_24h : null,
          heat: (isNum(c.market_cap) && c.market_cap > 0 && isNum(c.volume_24h))
            ? c.volume_24h / c.market_cap : null,
          topCoins: (c.top_3_coins_id || []).slice(0, 3)
        };
      })
      .sort(function (a, b) {
        if (a.change24h === null && b.change24h === null) return 0;
        if (a.change24h === null) return 1;
        if (b.change24h === null) return -1;
        return b.change24h - a.change24h;
      });
  }

  function sortRotation(rot, mode) {
    var key = mode === 'heat' ? 'heat' : mode === 'mcap' ? 'marketCap' : 'change24h';
    return rot.slice().sort(function (a, b) {
      if (a[key] === null && b[key] === null) return 0;
      if (a[key] === null) return 1;
      if (b[key] === null) return -1;
      return b[key] - a[key];
    });
  }

  // Biggest 24h movers inside the Solana ecosystem list. Gainers and losers
  // never overlap, even when fewer than 2n coins have data.
  function computeMovers(coins, n) {
    var list = (coins || []).filter(function (c) {
      return c && isNum(c.price_change_percentage_24h);
    });
    var sorted = list.slice().sort(function (a, b) {
      return b.price_change_percentage_24h - a.price_change_percentage_24h;
    });
    var gainers = sorted.slice(0, n);
    var rest = sorted.slice(gainers.length);
    var losers = rest.slice(-n).reverse();
    return { gainers: gainers, losers: losers, total: list.length };
  }

  // Heuristic flags for brand-new pools (heuristics, not advice).
  function poolFlags(a) {
    a = a || {};
    var flags = [];
    var fdv = parseFloat(a.fdv_usd);
    var liq = parseFloat(a.reserve_in_usd);
    if (isFinite(fdv) && fdv > 0 && fdv < 50000) flags.push({ label: 'micro FDV', cls: 'flag-warn' });
    if (isFinite(liq) && liq > 0 && liq < 1000) flags.push({ label: 'thin liquidity', cls: 'flag-warn' });
    if (!flags.length) flags.push({ label: 'fresh', cls: 'flag-new' });
    return flags;
  }

  function poolIsFlagged(a) {
    return poolFlags(a).some(function (f) { return f.cls === 'flag-warn'; });
  }

  // One-screen insight metrics, all derived from the same API responses.
  function computeInsights(d) {
    d = d || {};
    var rot = computeRotation(d.categories).filter(function (r) { return r.change24h !== null; });
    var up = rot.filter(function (r) { return r.change24h > 0; }).length;
    var heatLeader = rot.filter(function (r) { return r.heat !== null; })
      .sort(function (a, b) { return b.heat - a.heat; })[0] || null;
    var pools = (d.newPoolsSolana && d.newPoolsSolana.data) || [];
    var flagged = pools.filter(function (p) { return poolIsFlagged(p && p.attributes); }).length;
    var stocks = (d.tokenizedStocks || []).filter(function (s) {
      return s && isNum(s.price_change_percentage_24h);
    });
    return {
      leader: rot[0] || null,
      laggard: rot.length > 1 ? rot[rot.length - 1] : null,
      spreadPts: rot.length > 1 ? rot[0].change24h - rot[rot.length - 1].change24h : null,
      breadthUp: up,
      breadthTotal: rot.length,
      heatLeader: heatLeader,
      poolCount: pools.length,
      poolFlagged: flagged,
      poolFlaggedShare: pools.length ? flagged / pools.length : null,
      medianPoolFdv: median(pools.map(function (p) {
        return parseFloat(p && p.attributes && p.attributes.fdv_usd);
      }).filter(function (v) { return isFinite(v) && v > 0; })),
      stocksUp: stocks.filter(function (s) { return s.price_change_percentage_24h > 0; }).length,
      stocksTotal: stocks.length
    };
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function symbolOf(c) {
    return c && c.symbol ? String(c.symbol).toUpperCase() : '';
  }

  // Auto-written brief: conclusion first, every sentence computed from data.
  // Returns HTML paragraphs; briefToText() gives the shareable plain text.
  function buildBrief(d) {
    d = d || {};
    var out = [];
    var ins = computeInsights(d);
    if (ins.leader && ins.laggard) {
      out.push('Rotation is flowing toward <strong>' + esc(ins.leader.name) + '</strong> (' +
        fmtPct(ins.leader.change24h) + ' market cap in 24h, ' + fmtUsd(ins.leader.volume24h) +
        ' traded), while <strong>' + esc(ins.laggard.name) + '</strong> lags at ' +
        fmtPct(ins.laggard.change24h) + ' — a ' + ins.spreadPts.toFixed(2) +
        '-point spread across ' + ins.breadthTotal + ' tracked narratives, ' +
        ins.breadthUp + ' of them up on the day.');
    }
    if (ins.heatLeader) {
      out.push('The most actively traded narrative is <strong>' + esc(ins.heatLeader.name) +
        '</strong>: heat of ' + (ins.heatLeader.heat * 100).toFixed(1) +
        '% (24h volume ÷ market cap), so its move is being traded, not just repriced.');
    }
    var sol = d.prices && d.prices.solana, btc = d.prices && d.prices.bitcoin;
    if (sol && btc && isNum(sol.usd) && isNum(sol.usd_24h_change) && isNum(btc.usd_24h_change)) {
      var vs = sol.usd_24h_change - btc.usd_24h_change;
      out.push('SOL is at <strong>' + fmtPrice(sol.usd) + '</strong> (' + fmtPct(sol.usd_24h_change) +
        ' in 24h), ' + (vs >= 0 ? 'outperforming' : 'trailing') + ' BTC by ' +
        Math.abs(vs).toFixed(2) + ' pts (BTC ' + fmtPct(btc.usd_24h_change) + ').');
    }
    var mv = computeMovers(d.solanaEcosystem, 1);
    if (mv.gainers.length) {
      var g = mv.gainers[0];
      out.push('Inside the Solana ecosystem, the sharpest 24h move is <strong>' + esc(g.name) +
        (symbolOf(g) ? ' (' + esc(symbolOf(g)) + ')' : '') + '</strong> at ' +
        fmtPct(g.price_change_percentage_24h) + ' on ' + fmtUsd(g.total_volume) + ' of volume.');
    }
    var stocks = (d.tokenizedStocks || []).filter(function (s) {
      return s && isNum(s.price_change_percentage_24h);
    });
    if (stocks.length) {
      var best = stocks.slice().sort(function (a, b) {
        return b.price_change_percentage_24h - a.price_change_percentage_24h;
      })[0];
      out.push('Tokenized stocks: <strong>' + esc(best.name) + '</strong> leads at ' +
        fmtPct(best.price_change_percentage_24h) + ' (' + fmtPrice(best.current_price) + '), with ' +
        ins.stocksUp + ' of ' + ins.stocksTotal + ' tracked names up in 24h.');
    }
    if (ins.poolCount) {
      out.push('<strong>' + ins.poolCount + '</strong> new Solana pools appeared in the latest ' +
        'onchain snapshot, median FDV ' + fmtUsd(ins.medianPoolFdv) + ', and ' +
        ins.poolFlagged + ' of ' + ins.poolCount + ' (' +
        Math.round(ins.poolFlaggedShare * 100) + '%) trip a risk flag (micro FDV or thin ' +
        'liquidity) — the long tail is still minting, and most of it will not survive the week.');
    }
    return out;
  }

  // Shareable plain-text brief (copy button / download). The source line is
  // part of the text so a pasted brief never loses its provenance.
  function briefToText(d, meta) {
    meta = meta || {};
    var lines = ['Long-Tail Pulse — Solana narrative rotation brief'];
    buildBrief(d).forEach(function (p) {
      lines.push('• ' + p.replace(/<[^>]+>/g, ''));
    });
    lines.push('');
    lines.push(meta.sourceLine || 'Data: CoinGecko API (free public tier). Market data, not investment advice.');
    return lines.join('\n');
  }

  // Solana addresses are base58, 32-44 chars. This is a shape check only;
  // the RPC call is the real validation.
  function isValidSolanaAddress(addr) {
    return typeof addr === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr.trim());
  }

  /* ---------------- data loading ---------------- */

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function fetchJson(url, options) {
    options = options || {};
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, FETCH_TIMEOUT_MS) : null;
    var opts = { headers: { 'Accept': 'application/json' } };
    if (options.method) opts.method = options.method;
    if (options.body) { opts.body = options.body; opts.headers['Content-Type'] = 'application/json'; }
    if (ctrl) opts.signal = ctrl.signal;
    return fetch(url, opts).then(function (res) {
      if (timer) clearTimeout(timer);
      if (!res.ok) {
        var err = new Error(res.status === 429
          ? 'CoinGecko free-tier rate limit hit (HTTP 429).'
          : 'Request failed (HTTP ' + res.status + ').');
        err.status = res.status;
        throw err;
      }
      return res.json();
    }, function (err) {
      if (timer) clearTimeout(timer);
      if (err && err.name === 'AbortError') throw new Error('Request timed out after 12s.');
      throw new Error('Network error — check your connection.');
    });
  }

  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var c = JSON.parse(raw);
      if (!c || !isNum(c.savedAt) || !c.data || typeof c.data !== 'object') return null;
      if (Date.now() - c.savedAt > CACHE_TTL_MS) return null;
      return c;
    } catch (e) { return null; }
  }

  function writeCache(data) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ savedAt: Date.now(), data: data }));
    } catch (e) { /* private mode / quota: caching is optional */ }
  }

  // Fetch endpoints sequentially (paced for the free tier) but independently:
  // one failing endpoint degrades one section, it does not blank the page.
  // Resolves { data, failures: [{key, message}] }; rejects only if all fail.
  function fetchLive() {
    var keys = Object.keys(ENDPOINTS);
    var data = {};
    var failures = [];
    var chain = Promise.resolve();
    keys.forEach(function (k, i) {
      chain = chain.then(function () {
        if (i > 0) return sleep(CALL_GAP_MS);
      }).then(function () {
        return fetchJson(API + ENDPOINTS[k]);
      }).then(function (json) {
        data[k] = json;
      }, function (err) {
        failures.push({ key: k, message: err.message });
      });
    });
    return chain.then(function () {
      if (!Object.keys(data).length) {
        throw new Error(failures.length ? failures[0].message : 'No data returned.');
      }
      return { data: data, failures: failures };
    });
  }

  function fetchDemo() {
    return fetchJson('demo-data.json').then(function (snap) {
      if (!snap || !snap.data) throw new Error('Snapshot file is malformed.');
      state.snapshotAt = snap.captured_at || null;
      return snap.data;
    });
  }

  /* ---------------- rendering ---------------- */

  function $(id) { return document.getElementById(id); }

  function setStatus(mode, text) {
    var el = $('dataStatus');
    if (!el) return;
    el.textContent = text;
    el.className = 'status ' + mode;
  }

  function setLoading(on) {
    state.loading = on;
    ['refreshBtn', 'demoBtn'].forEach(function (id) {
      var b = $(id);
      if (b) { b.disabled = on; b.classList.toggle('is-loading', on); }
    });
  }

  function showBanner(html) {
    var b = $('errorBanner');
    if (!b) return;
    b.innerHTML = html;
    b.classList.remove('hidden');
  }

  function hideBanner() {
    var b = $('errorBanner');
    if (b) b.classList.add('hidden');
  }

  function emptyRow(cols, msg) {
    return '<tr><td colspan="' + cols + '" class="muted">' + esc(msg) + '</td></tr>';
  }

  function renderHero(d) {
    var prices = d.prices || {};
    var sol = prices.solana || {};
    $('solPrice').textContent = fmtPrice(sol.usd);
    var ch = $('solChange');
    ch.textContent = isNum(sol.usd_24h_change) ? fmtPct(sol.usd_24h_change) + ' (24h)' : '—';
    ch.className = 'chg ' + (sol.usd_24h_change >= 0 ? 'up' : 'down');
    $('solMeta').textContent = isNum(sol.usd_24h_vol)
      ? '24h volume ' + fmtUsd(sol.usd_24h_vol) + ' · SOL is the settlement asset for everything below.'
      : 'Hero prices unavailable right now.';
    var majors = [['Bitcoin', 'BTC', prices.bitcoin], ['Ethereum', 'ETH', prices.ethereum]];
    $('majors').innerHTML = majors.map(function (m) {
      var v = m[2] || {};
      var up = v.usd_24h_change >= 0;
      return '<div class="major"><div><span class="name">' + m[0] + '</span>' +
        '<span class="sym">' + m[1] + '</span></div>' +
        '<div class="price">' + fmtPrice(v.usd) +
        '<small class="' + (up ? 'pos' : 'neg') + '">' + fmtPct(v.usd_24h_change) +
        ' · vol ' + fmtUsd(v.usd_24h_vol) + '</small></div></div>';
    }).join('');
    drawChart(d.solChart7d);
  }

  function drawChart(chart) {
    var cv = $('solChart');
    if (!cv || !cv.getContext) return;
    var pts = chart && chart.prices
      ? chart.prices.map(function (p) { return p && p[1]; }).filter(isNum) : [];
    var ctx = cv.getContext('2d');
    // Crisp on HiDPI: size the backing store to the displayed size.
    var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    var cssW = cv.clientWidth || 640, cssH = 180;
    cv.width = Math.round(cssW * dpr);
    cv.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var W = cssW, H = cssH, pad = 12;
    ctx.clearRect(0, 0, W, H);
    if (pts.length < 2) {
      ctx.fillStyle = '#8fa1b3';
      ctx.font = '13px sans-serif';
      ctx.fillText('7-day chart unavailable.', pad, H / 2);
      $('chartRange').textContent = '—';
      return;
    }
    var min = Math.min.apply(null, pts), max = Math.max.apply(null, pts);
    var span = (max - min) || 1;
    ctx.beginPath();
    pts.forEach(function (v, i) {
      var x = pad + (i / (pts.length - 1)) * (W - pad * 2);
      var y = H - pad - ((v - min) / span) * (H - pad * 2);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    var up = pts[pts.length - 1] >= pts[0];
    ctx.strokeStyle = up ? '#3ddc97' : '#ff6b6b';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineTo(pad + (W - pad * 2), H - pad);
    ctx.lineTo(pad, H - pad);
    ctx.closePath();
    var grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, up ? 'rgba(61,220,151,.25)' : 'rgba(255,107,107,.25)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fill();
    var first = new Date(chart.prices[0][0]);
    var last = new Date(chart.prices[chart.prices.length - 1][0]);
    $('chartRange').textContent =
      first.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' → ' +
      last.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) +
      ' · 7d range ' + fmtPrice(min) + ' – ' + fmtPrice(max);
  }

  function renderInsights(d) {
    var ins = computeInsights(d);
    var cards = [
      { label: 'Leading narrative', value: ins.leader ? ins.leader.name : '—',
        sub: ins.leader ? fmtPct(ins.leader.change24h) + ' mcap in 24h' : 'no category data' },
      { label: 'Rotation spread', value: ins.spreadPts === null ? '—' : ins.spreadPts.toFixed(2) + ' pts',
        sub: ins.laggard ? 'leader vs ' + ins.laggard.name : 'leader vs laggard' },
      { label: 'Breadth', value: ins.breadthTotal ? ins.breadthUp + ' / ' + ins.breadthTotal + ' up' : '—',
        sub: 'tracked narratives, 24h' },
      { label: 'Heat leader', value: ins.heatLeader ? ins.heatLeader.name : '—',
        sub: ins.heatLeader ? (ins.heatLeader.heat * 100).toFixed(1) + '% vol ÷ mcap' : 'no volume data' },
      { label: 'Fresh-pool risk', value: ins.poolCount
          ? Math.round(ins.poolFlaggedShare * 100) + '% flagged' : '—',
        sub: ins.poolCount ? ins.poolFlagged + ' of ' + ins.poolCount + ' new Solana pools' : 'no pool data' },
      { label: 'Tokenized stocks', value: ins.stocksTotal ? ins.stocksUp + ' / ' + ins.stocksTotal + ' up' : '—',
        sub: 'tracked names, 24h' }
    ];
    $('insightStrip').innerHTML = cards.map(function (c) {
      return '<div class="insight"><div class="insight-label">' + esc(c.label) + '</div>' +
        '<div class="insight-value">' + esc(c.value) + '</div>' +
        '<div class="insight-sub">' + esc(c.sub) + '</div></div>';
    }).join('');
  }

  function renderBrief(d) {
    var paras = buildBrief(d);
    $('brief').innerHTML = paras.length
      ? paras.map(function (p) { return '<p>' + p + '</p>'; }).join('')
      : '<p class="muted">Not enough data to write the brief yet — try Refresh, or load the offline snapshot.</p>';
  }

  function renderRotation(d) {
    var rot = sortRotation(computeRotation(d.categories), state.rotationSort);
    // Bars show the rotation score itself (24h change), scaled to the largest
    // move on the board — relative size lives in the table's market-cap column.
    var byChange = computeRotation(d.categories)
      .filter(function (r) { return r.change24h !== null; }).slice(0, 6);
    var maxAbs = Math.max.apply(null, byChange.map(function (r) {
      return Math.abs(r.change24h);
    }).concat([0.01]));
    $('rotationBars').innerHTML = byChange.length ? byChange.map(function (r) {
      var w = Math.max(2, (Math.abs(r.change24h) / maxAbs) * 100);
      var up = r.change24h >= 0;
      return '<div class="bar-row"><span>' + esc(r.name) + '</span>' +
        '<div class="bar-track"><div class="bar-fill' + (up ? '' : ' neg') +
        '" style="width:' + w.toFixed(1) + '%"></div></div>' +
        '<span class="bar-val ' + (up ? 'up' : 'down') + '">' + fmtPct(r.change24h) + '</span></div>';
    }).join('') : '<p class="muted">Narrative data unavailable.</p>';
    $('rotationTable').querySelector('tbody').innerHTML = rot.length ? rot.map(function (r, i) {
      var up = (r.change24h || 0) >= 0;
      return '<tr><td>' + (i + 1) + '</td><td><strong>' + esc(r.name) + '</strong></td>' +
        '<td class="num">' + fmtUsd(r.marketCap) + '</td>' +
        '<td class="num ' + (r.change24h === null ? '' : up ? 'pos' : 'neg') + '">' + fmtPct(r.change24h) + '</td>' +
        '<td class="num">' + fmtUsd(r.volume24h) + '</td>' +
        '<td class="num">' + (r.heat === null ? '—' : (r.heat * 100).toFixed(1) + '%') + '</td>' +
        '<td>' + (r.topCoins.length
          ? r.topCoins.map(function (c) { return '<span class="sym">' + esc(c) + '</span>'; }).join(' · ')
          : '—') + '</td></tr>';
    }).join('') : emptyRow(7, 'Narrative data unavailable — Refresh or load the offline snapshot.');
  }

  function coinRow(c) {
    var up = c.price_change_percentage_24h >= 0;
    return '<tr><td><strong>' + esc(c.name || '—') + '</strong>' +
      (symbolOf(c) ? '<span class="sym">' + esc(symbolOf(c)) + '</span>' : '') + '</td>' +
      '<td class="num">' + fmtPrice(c.current_price) + '</td>' +
      '<td class="num ' + (up ? 'pos' : 'neg') + '">' + fmtPct(c.price_change_percentage_24h) + '</td>' +
      '<td class="num">' + fmtUsd(c.market_cap) + '</td></tr>';
  }

  function renderMovers(d) {
    var mv = computeMovers(d.solanaEcosystem, 5);
    $('gainersTable').querySelector('tbody').innerHTML = mv.gainers.length
      ? mv.gainers.map(coinRow).join('')
      : emptyRow(4, 'Movers unavailable.');
    $('losersTable').querySelector('tbody').innerHTML = mv.losers.length
      ? mv.losers.map(coinRow).join('')
      : emptyRow(4, 'No further coins with 24h data.');
    var note = $('moversNote');
    if (note) {
      note.textContent = mv.total
        ? 'Computed client-side from the top ' + mv.total + ' Solana-ecosystem coins by market cap that report a 24h change.'
        : '';
    }
  }

  function renderPools(d) {
    var all = ((d.newPoolsSolana && d.newPoolsSolana.data) || [])
      .filter(function (p) { return p && p.attributes; });
    var pools = all.filter(function (p) {
      return !state.hideFlaggedPools || !poolIsFlagged(p.attributes);
    }).slice(0, 12);
    $('poolsTable').querySelector('tbody').innerHTML = pools.length ? pools.map(function (p) {
      var a = p.attributes;
      var chg = a.price_change_percentage && a.price_change_percentage.h24 != null
        ? parseFloat(a.price_change_percentage.h24) : null;
      if (!isFinite(chg)) chg = null;
      var vol = a.volume_usd && a.volume_usd.h24 != null ? parseFloat(a.volume_usd.h24) : null;
      if (!isFinite(vol)) vol = null;
      var tx = a.transactions && a.transactions.h24
        ? (a.transactions.h24.buys || 0) + (a.transactions.h24.sells || 0) : null;
      var price = parseFloat(a.base_token_price_usd);
      var fdv = parseFloat(a.fdv_usd);
      var up = chg !== null && chg >= 0;
      var flags = poolFlags(a).map(function (f) {
        return '<span class="flag ' + f.cls + '">' + f.label + '</span>';
      }).join('');
      var name = esc(a.name || 'Unnamed pool');
      var linked = a.address
        ? '<a href="https://www.geckoterminal.com/solana/pools/' + esc(a.address) +
          '" target="_blank" rel="noopener"><strong>' + name + '</strong></a>'
        : '<strong>' + name + '</strong>';
      return '<tr><td>' + linked + '</td>' +
        '<td>' + timeAgo(a.pool_created_at) + '</td>' +
        '<td class="num">' + fmtPrice(isFinite(price) && price > 0 ? price : null) + '</td>' +
        '<td class="num">' + fmtUsd(isFinite(fdv) && fdv > 0 ? fdv : null) + '</td>' +
        '<td class="num ' + (chg === null ? '' : up ? 'pos' : 'neg') + '">' + fmtPct(chg) + '</td>' +
        '<td class="num">' + fmtUsd(vol) + '</td>' +
        '<td class="num">' + (tx === null ? '—' : tx.toLocaleString('en-US')) + '</td>' +
        '<td>' + flags + '</td></tr>';
    }).join('') : emptyRow(8, all.length
      ? 'Every new pool in this snapshot trips a risk flag — untick “hide flagged” to see them.'
      : 'Fresh-pool data unavailable — Refresh or load the offline snapshot.');
  }

  function renderStocks(d) {
    var stocks = (d.tokenizedStocks || []).filter(Boolean);
    $('stocksTable').querySelector('tbody').innerHTML = stocks.length ? stocks.map(function (s, i) {
      var up = (s.price_change_percentage_24h || 0) >= 0;
      return '<tr><td>' + (i + 1) + '</td><td><strong>' + esc(s.name || '—') + '</strong>' +
        (symbolOf(s) ? '<span class="sym">' + esc(symbolOf(s)) + '</span>' : '') + '</td>' +
        '<td class="num">' + fmtPrice(s.current_price) + '</td>' +
        '<td class="num ' + (isNum(s.price_change_percentage_24h) ? (up ? 'pos' : 'neg') : '') + '">' +
        fmtPct(s.price_change_percentage_24h) + '</td>' +
        '<td class="num">' + fmtUsd(s.market_cap) + '</td>' +
        '<td class="num">' + fmtUsd(s.total_volume) + '</td></tr>';
    }).join('') : emptyRow(6, 'Tokenized-stock data unavailable — Refresh or load the offline snapshot.');
  }

  function renderAll(d) {
    state.data = d;
    renderHero(d);
    renderInsights(d);
    renderBrief(d);
    renderRotation(d);
    renderMovers(d);
    renderPools(d);
    renderStocks(d);
  }

  /* ---------------- shareable brief ---------------- */

  function sourceLine() {
    if (state.mode === 'demo') {
      return 'Source: Long-Tail Pulse offline demo snapshot — real CoinGecko API data captured ' +
        (state.snapshotAt || 'Dec 2026') + ' (demo-data.json). Market data, not investment advice.';
    }
    return 'Source: Long-Tail Pulse, computed live from the CoinGecko API (free public tier)' +
      (state.updatedAt ? ', updated ' + state.updatedAt.toLocaleString() : '') +
      '. Market data, not investment advice.';
  }

  function flashButton(btn, text) {
    if (!btn) return;
    var old = btn.textContent;
    btn.textContent = text;
    setTimeout(function () { btn.textContent = old; }, 1800);
  }

  function copyBrief() {
    var btn = $('copyBriefBtn');
    if (!state.data) { flashButton(btn, 'No data yet'); return; }
    var text = briefToText(state.data, { sourceLine: sourceLine() });
    function done() { flashButton(btn, 'Copied ✓'); }
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); done(); }
      catch (e) { flashButton(btn, 'Copy failed'); }
      document.body.removeChild(ta);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else { fallback(); }
  }

  function downloadBrief() {
    var btn = $('downloadBriefBtn');
    if (!state.data) { flashButton(btn, 'No data yet'); return; }
    var text = briefToText(state.data, { sourceLine: sourceLine() });
    var blob = new Blob([text + '\n'], { type: 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'long-tail-pulse-brief.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    flashButton(btn, 'Saved ✓');
  }

  /* ---------------- read-only Solana wallet lookup ---------------- */

  // Read-only JSON-RPC with a public-endpoint fallback (both are free,
  // keyless, and rate-limited; a failure here never affects the dashboard).
  function rpcCall(method, params) {
    var body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: method, params: params });
    function attempt(i) {
      return fetchJson(SOLANA_RPCS[i], { method: 'POST', body: body }).then(function (res) {
        if (res && res.error) {
          throw new Error('Solana RPC error: ' + (res.error.message || res.error.code || 'unknown'));
        }
        return res && res.result;
      }).catch(function (err) {
        if (i + 1 < SOLANA_RPCS.length) return attempt(i + 1);
        throw err;
      });
    }
    return attempt(0);
  }

  function lookupWallet() {
    var input = $('walletInput');
    var out = $('walletResult');
    var btn = $('walletBtn');
    var addr = (input.value || '').trim();
    if (!isValidSolanaAddress(addr)) {
      out.innerHTML = '<p class="wallet-error">That does not look like a Solana address ' +
        '(base58, 32–44 characters). Paste a public address — never a seed phrase or private key.</p>';
      return;
    }
    btn.disabled = true;
    out.innerHTML = '<p class="muted">Reading public onchain data for <code>' + esc(addr) + '</code>…</p>';
    Promise.all([
      rpcCall('getBalance', [addr]),
      rpcCall('getSignaturesForAddress', [addr, { limit: 5 }])
    ]).then(function (results) {
      var lamports = results[0] && results[0].value;
      var sigs = Array.isArray(results[1]) ? results[1] : [];
      var solPrice = state.data && state.data.prices && state.data.prices.solana &&
        state.data.prices.solana.usd;
      var sol = isNum(lamports) ? lamports / 1e9 : null;
      var html = '<div class="wallet-grid">' +
        '<div><div class="insight-label">SOL balance (read-only)</div>' +
        '<div class="insight-value">' + (sol === null ? '—' : sol.toLocaleString('en-US', { maximumFractionDigits: 6 }) + ' SOL') + '</div>' +
        '<div class="insight-sub">' + (sol !== null && isNum(solPrice)
          ? '≈ ' + fmtUsd(sol * solPrice) + ' at the SOL price above' : 'public RPC, no wallet connected') + '</div></div>' +
        '<div><div class="insight-label">Address</div>' +
        '<div class="wallet-addr"><a href="https://explorer.solana.com/address/' + esc(addr) +
        '" target="_blank" rel="noopener">' + esc(addr) + '</a></div>' +
        '<div class="insight-sub">opens Solana Explorer</div></div></div>';
      if (sigs.length) {
        html += '<h3>Latest transactions</h3><ul class="wallet-sigs">' + sigs.map(function (s) {
          var when = s.blockTime ? new Date(s.blockTime * 1000).toLocaleString() : 'time unknown';
          var status = s.err ? ' <span class="neg">failed</span>' : ' <span class="pos">confirmed</span>';
          return '<li><a href="https://explorer.solana.com/tx/' + esc(s.signature) +
            '" target="_blank" rel="noopener"><code>' + esc(String(s.signature).slice(0, 16)) +
            '…</code></a> · ' + esc(when) + status + '</li>';
        }).join('') + '</ul>';
      } else {
        html += '<p class="muted">No transactions found for this address on mainnet-beta.</p>';
      }
      out.innerHTML = html;
    }).catch(function (err) {
      out.innerHTML = '<p class="wallet-error">Lookup failed: ' + esc(err.message) +
        ' Public RPC endpoints rate-limit; wait a few seconds and try again. ' +
        'Nothing was signed and no wallet was connected.</p>';
    }).then(function () { btn.disabled = false; });
  }

  /* ---------------- boot / load modes ---------------- */

  function load(mode) {
    if (state.loading) return Promise.resolve();
    setLoading(true);
    if (mode === 'demo') {
      setStatus('demo', 'Loading offline demo snapshot…');
      return fetchDemo().then(function (data) {
        state.mode = 'demo';
        state.updatedAt = state.snapshotAt ? new Date(state.snapshotAt) : null;
        hideBanner();
        renderAll(data);
        setStatus('demo', 'Offline demo snapshot · captured ' + (state.snapshotAt || 'Dec 2026'));
        var el = $('snapshotTime');
        if (el && state.snapshotAt) el.textContent = state.snapshotAt;
      }).catch(function (err) {
        setStatus('error', 'Snapshot failed to load');
        showBanner('<b>Offline snapshot unavailable.</b> ' + esc(err.message) +
          ' If you opened this file directly, serve the folder instead ' +
          '(<code>python3 -m http.server 8000</code>) — some browsers block local file fetches.');
      }).then(function () { setLoading(false); });
    }

    var cached = readCache();
    if (cached) {
      state.mode = 'live';
      state.updatedAt = new Date(cached.savedAt);
      hideBanner();
      renderAll(cached.data);
      setStatus('live', '● Live · cached ' + new Date(cached.savedAt).toLocaleTimeString() + ' — refreshing…');
    } else {
      setStatus('', 'Loading live data from CoinGecko…');
    }
    return fetchLive().then(function (result) {
      state.mode = 'live';
      state.updatedAt = new Date();
      writeCache(result.data);
      renderAll(result.data);
      if (result.failures.length) {
        var names = result.failures.map(function (f) { return SECTION_NAMES[f.key] || f.key; });
        setStatus('error', 'Live · partial data ' + state.updatedAt.toLocaleTimeString());
        showBanner('<b>Some sections could not load</b> (' + esc(names.join(', ')) + '): ' +
          esc(result.failures[0].message) +
          ' Everything else below is live. Wait a minute and press Refresh, or load the ' +
          'labelled offline snapshot.');
      } else {
        hideBanner();
        setStatus('live', '● Live · updated ' + state.updatedAt.toLocaleTimeString());
      }
    }).catch(function (err) {
      if (cached) {
        setStatus('error', 'Live refresh failed — showing cached data');
        showBanner('<b>Live refresh failed.</b> ' + esc(err.message) +
          ' Showing the cached copy from ' + new Date(cached.savedAt).toLocaleTimeString() + '.');
        return;
      }
      setStatus('error', 'Live data failed');
      showBanner('<b>Live data unavailable.</b> ' + esc(err.message) +
        ' You can still explore the labelled offline snapshot with the ' +
        '“Offline demo snapshot” button — or wait a minute and press Refresh ' +
        '(free-tier rate limits recover quickly).');
    }).then(function () { setLoading(false); });
  }

  function setAutoRefresh(on) {
    if (state.autoTimer) { clearInterval(state.autoTimer); state.autoTimer = null; }
    if (on) {
      state.autoTimer = setInterval(function () {
        if (state.mode === 'live') load('live');
      }, AUTO_REFRESH_MS);
    }
  }

  var api = {
    fmtUsd: fmtUsd, fmtPct: fmtPct, fmtPrice: fmtPrice, timeAgo: timeAgo,
    median: median, computeRotation: computeRotation, sortRotation: sortRotation,
    computeMovers: computeMovers, poolFlags: poolFlags, poolIsFlagged: poolIsFlagged,
    computeInsights: computeInsights, buildBrief: buildBrief, briefToText: briefToText,
    isValidSolanaAddress: isValidSolanaAddress, renderAll: renderAll,
    TRACKED_CATEGORIES: TRACKED_CATEGORIES, ENDPOINTS: ENDPOINTS
  };
  if (typeof window !== 'undefined') window.Pulse = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  if (typeof document !== 'undefined' && document.getElementById) {
    document.addEventListener('DOMContentLoaded', function () {
      // Snapshot capture time for the footer/method note (non-blocking).
      fetch('demo-data.json').then(function (r) { return r.json(); }).then(function (s) {
        state.snapshotAt = s.captured_at;
        var el = document.getElementById('snapshotTime');
        if (el) el.textContent = s.captured_at;
      }).catch(function () { /* label is optional; demo button reports errors */ });

      load('live');

      $('refreshBtn').addEventListener('click', function () {
        try { localStorage.removeItem(CACHE_KEY); } catch (e) { /* ignore */ }
        load('live');
      });
      $('demoBtn').addEventListener('click', function () { load('demo'); });
      $('copyBriefBtn').addEventListener('click', copyBrief);
      $('downloadBriefBtn').addEventListener('click', downloadBrief);
      $('rotationSort').addEventListener('change', function (e) {
        state.rotationSort = e.target.value;
        if (state.data) renderRotation(state.data);
      });
      $('hideFlagged').addEventListener('change', function (e) {
        state.hideFlaggedPools = e.target.checked;
        if (state.data) renderPools(state.data);
      });
      $('autoRefresh').addEventListener('change', function (e) {
        setAutoRefresh(e.target.checked);
      });
      $('walletBtn').addEventListener('click', lookupWallet);
      $('walletInput').addEventListener('keydown', function (e) {
        if (e.key === 'Enter') lookupWallet();
      });
      var resizeTimer = null;
      window.addEventListener('resize', function () {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(function () {
          if (state.data) drawChart(state.data.solChart7d);
        }, 200);
      });
    });
  }
})();
