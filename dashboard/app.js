// Token Radar (radar-2) dashboard. It reads window.RADAR (written beside dashboard/ by main.ts) and
// renders the ranked board, sortable/filterable, a per-protocol detail view with the model's factor
// waterfall and the protocol's farm plan, and a Live view of protocols whose token already trades.
// No network: every byte it shows is in data.js, and the arithmetic below is the model's own.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = { q: '', category: 'all', chain: 'all', wl: false, tab: 'pre-token', sort: 'implied', dir: -1, selected: null };

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function fmtMult(n) { return 'x' + Number(n).toFixed(3).replace(/0+$/, '').replace(/\.$/, '.0'); }

  // The model in one function: impliedValueUsd recomputes a row from its own shipped factor
  // breakdown (category multiple, growth, maturity, reach), so the page's code and board.json's
  // numbers are visibly the same arithmetic the model in lib/model.ts ran.
  function impliedValueUsd(row) {
    return Math.max(1, Math.round(row.tvl_usd * row.category_multiple * row.growth_multiplier * row.maturity_multiplier * row.reach_multiplier));
  }
  // Farmability: implied value per suggested farm dollar. A dashboard sort only; the board's own
  // rank always follows implied value.
  function farmabilityOf(row) { return Math.round(row.implied_value_usd / capitalFor(row)); }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  // ---- Farm plan generation: the same derivation lib/model.ts writes into board.json. ----
  // Category playbook, chain family, TVL capital tier and tracked age decide every step; one
  // snapshot fact sentence (category rank and TVL share, computed from the rows) is embedded.
  function chainOf(p) { return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain'; }
  function chainFamily(chain) {
    var c = String(chain).toLowerCase();
    if (c === 'solana') return 'solana';
    if (c === 'bitcoin' || c === 'bch' || c === 'litecoin') return 'bitcoin';
    if (['cosmos', 'near', 'aptos', 'sui', 'tron', 'stellar', 'cardano'].indexOf(c) >= 0) return 'other';
    return 'evm';
  }
  function capitalFor(p) {
    if (p.tvl_usd >= 5e9) return 500;
    if (p.tvl_usd >= 1e9) return 250;
    if (p.tvl_usd >= 1e8) return 150;
    if (p.tvl_usd >= 25e6) return 100;
    return 50;
  }
  function holdDaysFor(age) {
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }
  function gasFor(family, primary) {
    if (family === 'solana') return 'under $1 of gas in total';
    if (family === 'bitcoin') return 'about $2-5 of network fees';
    if (primary === 'Ethereum') return 'about $8-15 of mainnet gas';
    return 'about $1-3 of gas on this chain';
  }
  function playbookFor(category) {
    var c = (category || '').toLowerCase();
    var generic = {
      coreA: function (p, cap, chain) { return 'Deposit $' + cap + ' of USDC into ' + p.name + ' on ' + chain + ' and keep the position open so the wallet builds a real usage history.'; },
      coreB: function (p, cap) { return 'Make a second, smaller deposit of $' + Math.max(25, Math.round(cap / 2)) + ' into a different ' + p.name + ' market or vault a week later, so activity is not a single one-off transaction.'; },
      weekly: function (p) { return 'Repeat one small ' + p.name + ' action each week: a top-up deposit, a withdrawal-and-redeposit, or a claim of accrued rewards.'; }
    };
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0 || c.indexOf('money market') >= 0) return {
      coreA: function (p, cap, chain) { return 'Supply $' + cap + ' of USDC to ' + p.name + ' on ' + chain + ' as collateral and keep the supply position open.'; },
      coreB: function (p, cap) { return 'Open one small borrow of about $' + Math.max(20, Math.round(cap / 4)) + ' against the supply on ' + p.name + ', hold it a few days, then repay in full and on schedule.'; },
      weekly: function (p) { return 'Top up the ' + p.name + ' supply by a small amount each week and check the health factor after every change.'; }
    };
    if (c.indexOf('dex') >= 0) return {
      coreA: function (p, cap, chain) { return 'Add $' + cap + " of two-sided liquidity to " + p.name + "'s main USDC pool on " + chain + ' and keep the LP position open.'; },
      coreB: function (p) { return 'Stake the ' + p.name + ' LP receipt in its rewards contract where offered, and make several swaps through the same pool.'; },
      weekly: function (p) { return 'Swap a small amount through ' + p.name + ' each week and rebalance the LP range if the price moves out of it.'; }
    };
    if (c.indexOf('bridge') >= 0) return {
      coreA: function (p, cap, chain) { return 'Bridge $' + cap + ' of USDC through ' + p.name + ' to ' + chain + ' and use the bridged funds in an app on the far side instead of bridging straight back.'; },
      coreB: function (p, cap) { return 'Bridge a second, smaller amount of about $' + Math.max(25, Math.round(cap / 2)) + ' on a different day and leave it working on the destination chain for at least a week.'; },
      weekly: function (p) { return 'Make one small ' + p.name + ' bridge transfer each week, varying the amount and the day so the pattern reads as real use.'; }
    };
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return {
      coreA: function (p, cap, chain) { return 'Stake $' + cap + ' of the staking asset through ' + p.name + ' on ' + chain + ' and keep the liquid receipt token in the same wallet.'; },
      coreB: function (p) { return 'Use the ' + p.name + ' receipt token in one supported integration (a lending market or LP) so the position counts in two places at once.'; },
      weekly: function (p) { return 'Add a small top-up stake to ' + p.name + ' each week and claim any staking rewards into the same wallet.'; }
    };
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return {
      coreA: function (p, cap, chain) { return 'Deposit $' + cap + ' of USDC into one ' + p.name + ' curated vault on ' + chain + ' and keep the vault shares.'; },
      coreB: function (p, cap) { return 'Split a second deposit of about $' + Math.max(25, Math.round(cap / 2)) + ' into a different ' + p.name + ' vault so the wallet appears in more than one curator strategy.'; },
      weekly: function (p) { return 'Check the ' + p.name + ' vault allocation each week and move a small amount between vaults when the curator rebalances.'; }
    };
    if (c.indexOf('rwa') >= 0) return {
      coreA: function (p, cap, chain) { return 'Mint $' + cap + ' of ' + p.name + "'s yield-bearing asset on " + chain + ' through its own onboarding flow and hold it past one distribution date.'; },
      coreB: function (p) { return 'Hold the ' + p.name + ' asset through a full yield distribution and keep the payout transaction in the farm log as proof of a completed cycle.'; },
      weekly: function (p) { return 'Check the ' + p.name + ' distribution calendar each week and keep the position untouched until at least one payout lands.'; }
    };
    if (c.indexOf('derivative') >= 0 || c.indexOf('perpetual') >= 0) return {
      coreA: function (p, cap, chain) { return 'Deposit $' + cap + ' of USDC as margin on ' + p.name + ' (' + chain + ') and open one small hedged position with tight size limits.'; },
      coreB: function (p) { return 'Open and close one small ' + p.name + ' position each week, keeping total exposure under a quarter of the deposited margin.'; },
      weekly: function (p) { return 'Trade one small hedged ' + p.name + ' position each week and withdraw nothing until the hold window ends.'; }
    };
    if (c.indexOf('yield') >= 0) return {
      coreA: function (p, cap, chain) { return "Deposit $" + cap + ' of USDC into ' + p.name + "'s main yield vault on " + chain + ' and keep the shares.'; },
      coreB: function (p, cap) { return 'Deposit a second $' + Math.max(25, Math.round(cap / 2)) + ' into a different ' + p.name + ' strategy or vault a week later.'; },
      weekly: function (p) { return 'Claim and re-deposit ' + p.name + ' yield each week so compounding transactions appear on the wallet.'; }
    };
    if (c.indexOf('chain') >= 0) return {
      coreA: function (p, cap, chain) { return 'Bridge $' + cap + ' of funds onto ' + chain + ' through ' + p.name + "'s canonical route and make real transactions on the chain itself: transfers, swaps and one contract interaction."; },
      coreB: function (p) { return 'Use two different native apps on the chain reached through ' + p.name + ' so the wallet history is not a single bridge-and-idle pattern.'; },
      weekly: function () { return 'Make a few genuine transactions on the chain each week, spread across different days.'; }
    };
    if (c.indexOf('insurance') >= 0) return {
      coreA: function (p, cap, chain) { return 'Buy $' + cap + ' of cover from ' + p.name + ' on ' + chain + ' for a position you actually hold, and keep the policy to expiry.'; },
      coreB: function (p, cap) { return 'Stake about $' + Math.max(25, Math.round(cap / 2)) + ' into a ' + p.name + ' capital pool if it offers one, alongside the cover.'; },
      weekly: function (p) { return 'Check the ' + p.name + ' cover book each week and renew or extend one small policy before it lapses.'; }
    };
    if (c.indexOf('prediction') >= 0) return {
      coreA: function (p, cap, chain) { return 'Fund $' + cap + ' on ' + p.name + ' (' + chain + ') and place positions in at least three different markets.'; },
      coreB: function (p) { return 'Settle one completed ' + p.name + ' market position and re-enter a new market with the proceeds.'; },
      weekly: function (p) { return 'Place one small ' + p.name + ' market position each week in a market that resolves inside the hold window.'; }
    };
    if (c.indexOf('stable') >= 0 || c.indexOf('basis') >= 0 || c.indexOf('leveraged') >= 0) return {
      coreA: function (p, cap, chain) { return 'Mint or deposit $' + cap + " of the protocol's asset through " + p.name + ' on ' + chain + ' and keep the position open.'; },
      coreB: function (p, cap) { return 'Add a second tranche of about $' + Math.max(25, Math.round(cap / 2)) + ' to ' + p.name + ' after a week and hold both tranches together.'; },
      weekly: function (p) { return 'Check the ' + p.name + ' backing and rate page each week and top up the position by a small amount.'; }
    };
    return generic;
  }
  function stepText(step) {
    var s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
    return s;
  }
  // Category TVL facts over the board's rows, matching the model's factContexts.
  var factBySlug = {};
  (function buildFacts() {
    var byCat = {};
    DATA.rows.forEach(function (r) {
      var k = r.category || 'Uncategorised';
      (byCat[k] = byCat[k] || []).push(r);
    });
    Object.keys(byCat).forEach(function (k) {
      var list = byCat[k];
      var total = list.reduce(function (s, r) { return s + r.tvl_usd; }, 0);
      var sorted = list.slice().sort(function (a, b) { return b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1); });
      sorted.forEach(function (r, i) {
        factBySlug[r.slug] = { rank: i + 1, count: list.length, share: total > 0 ? Math.round((r.tvl_usd / total) * 1000) / 10 : 0 };
      });
    });
  })();
  function farmSteps(p) {
    var chain = chainOf(p);
    var family = chainFamily(chain);
    var capital = capitalFor(p);
    var hold = holdDaysFor(p.age_days);
    var gas = gasFor(family, chain);
    var book = playbookFor(p.category);
    var fact = factBySlug[p.slug] || { rank: 1, count: 1, share: 100 };
    var walletStep = family === 'solana'
      ? 'Create a fresh Solana wallet that holds only the funds you plan to farm, back up its seed phrase offline, and never reuse it for other airdrops.'
      : family === 'bitcoin'
        ? 'Create a fresh Bitcoin wallet that holds only the funds you plan to farm, back up its seed phrase offline, and use a new address for this protocol.'
        : 'Create a fresh EVM wallet that holds only the funds you plan to farm, back up its seed phrase offline, and never reuse it for other airdrops.';
    var routeStep = p.chains.length > 1
      ? 'Fund the wallet with $' + capital + ' plus gas and route it to ' + chain + ', the primary chain; keep ' + p.chains[1] + ' as the fallback venue if fees spike.'
      : 'Fund the wallet with $' + capital + ' plus gas on ' + chain + ', the only chain ' + p.name + ' records in the snapshot.';
    var factSentence = 'Snapshot fact: ' + p.name + ' ranks #' + fact.rank + ' of ' + fact.count + ' ' + (p.category || 'uncategorised') + ' protocols by TVL, holding ' + fact.share + "% of its category's TVL across " + p.chains.length + ' chain' + (p.chains.length === 1 ? '' : 's') + '.';
    return [
      { text: walletStep, cost: 'under $5 to fund the wallet', time: '10 minutes' },
      { text: routeStep, cost: '$' + capital + ' of capital and ' + gas, time: '15-30 minutes' },
      { text: book.coreA(p, capital, chain), cost: '$' + capital + ' of capital stays in the position, plus ' + gas, time: '15 minutes to set up' },
      { text: book.coreB(p, capital, chain), cost: 'the second tranche stated in the step, plus about $2 of gas', time: '10 minutes' },
      { text: book.weekly(p, chain), cost: 'about $2 of gas a week on an L2, more on mainnet as stated in step 2', time: '10 minutes a week' },
      { text: "Hold the position for at least " + hold + " days so the activity spans more than one snapshot, and check the protocol's own points or rewards page every week. " + factSentence, cost: 'the $' + capital + ' stays in the position for the whole window', time: hold + ' days' },
      { text: "Claim only from the link on " + p.name + "'s own page, never pay anyone to claim, and keep the farm log (wallet, dates, transactions) so you can unwind or repeat the position.", cost: 'nothing to check, and never pay to claim', time: '10 minutes' }
    ].map(stepText);
  }

  // ---- Hash state (also how the screenshots pin a detail / filtered view). ----
  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('wl')) state.wl = params.get('wl') === '1';
    if (params.get('tab')) state.tab = params.get('tab');
    if (params.get('sort')) state.sort = params.get('sort');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.selected) params.set('p', state.selected);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.wl) params.set('wl', '1');
    if (state.tab !== 'pre-token') params.set('tab', state.tab);
    if (state.sort !== 'implied') params.set('sort', state.sort);
    var h = params.toString();
    if (window.history && window.history.replaceState) window.history.replaceState(null, '', h ? '#' + h : window.location.pathname);
  }

  function categories() {
    var seen = {};
    DATA.rows.forEach(function (r) { if (r.category) seen[r.category] = true; });
    return Object.keys(seen).sort();
  }
  function topChains() {
    var counts = {};
    DATA.rows.forEach(function (r) { r.chains.forEach(function (c) { counts[c] = (counts[c] || 0) + 1; }); });
    return Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).slice(0, 6);
  }
  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    var rows = DATA.rows.filter(function (r) {
      if (state.wl && !r.watchlist) return false;
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (q && (r.name + ' ' + r.slug + ' ' + (r.category || '')).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var key = state.sort;
    var dir = state.dir;
    rows.sort(function (a, b) {
      var va, vb;
      if (key === 'rank') { va = a.rank; vb = b.rank; }
      else if (key === 'tvl') { va = a.tvl_usd; vb = b.tvl_usd; }
      else if (key === 'growth') { va = a.change_7d === null ? -1e9 : a.change_7d; vb = b.change_7d === null ? -1e9 : b.change_7d; }
      else if (key === 'age') { va = a.age_days === null ? -1 : a.age_days; vb = b.age_days === null ? -1 : b.age_days; }
      else if (key === 'farm') { va = farmabilityOf(a); vb = farmabilityOf(b); }
      else { va = a.implied_value_usd; vb = b.implied_value_usd; }
      if (va !== vb) return (va - vb) * dir;
      return a.slug < b.slug ? -1 : 1;
    });
    return rows;
  }

  function renderDetail(row) {
    var afterM = row.tvl_usd * row.category_multiple;
    var afterG = afterM * row.growth_multiplier;
    var afterA = afterG * row.maturity_multiplier;
    var peerText = row.peer_count > 0
      ? 'M is the median mcap/TVL of the ' + row.peer_count + ' tokened ' + (row.category || '') + ' peer' + (row.peer_count === 1 ? '' : 's') + ' (raw median ' + Number(row.peer_raw_median).toFixed(3) + '), shrunk toward the field median 0.169 by peer count and clamped to [0.03, 1.00]. Top peers by multiple: ' + row.peers.map(function (x) { return x.name + ' ' + Number(x.multiple).toFixed(2); }).join(', ') + '.'
      : 'No tokened ' + (row.category || '') + ' peer records a market cap in the snapshot, so M falls back to the field median 0.169.';
    var fact = factBySlug[row.slug] || { rank: 1, count: 1, share: 100 };
    var box = el('section', { class: 'detail', id: 'detail' },
      el('button', { class: 'back', onclick: function () { state.selected = null; writeHash(); render(); } }, 'Back to the board'),
      el('h2', null, row.name + (row.watchlist ? '  ·  watchlist' : '')),
      el('p', { class: 'meta' },
        el('b', { text: row.category || 'Uncategorised' }), ' · TVL ' + fmtUsd(row.tvl_usd) + ' · 7d ' + fmtPct(row.change_7d) +
        ' · tracked age ' + (row.age_unknown ? 'unknown (scores at the maturity floor, flagged here)' : fmtAge(row.age_days) + ' (' + row.age_days + ' days)') +
        ' · chains: ' + row.chains.join(', ') + ' · category rank #' + fact.rank + ' of ' + fact.count + ' by TVL (' + fact.share + '% of category TVL)'),
      el('div', { class: 'water' },
        el('div', { class: 'wstep' }, el('div', { class: 'k', text: 'TVL' }), el('div', { class: 'v', text: fmtUsd(row.tvl_usd) })),
        el('div', { class: 'wop', text: 'x' }),
        el('div', { class: 'wstep' }, el('div', { class: 'k', text: 'M category' }), el('div', { class: 'v', text: fmtMult(row.category_multiple) }), el('div', { class: 'k', text: fmtUsd(afterM) })),
        el('div', { class: 'wop', text: 'x' }),
        el('div', { class: 'wstep' }, el('div', { class: 'k', text: 'G growth' }), el('div', { class: 'v', text: fmtMult(row.growth_multiplier) }), el('div', { class: 'k', text: fmtUsd(afterG) })),
        el('div', { class: 'wop', text: 'x' }),
        el('div', { class: 'wstep' }, el('div', { class: 'k', text: 'A maturity' }), el('div', { class: 'v', text: fmtMult(row.maturity_multiplier) }), el('div', { class: 'k', text: fmtUsd(afterA) })),
        el('div', { class: 'wop', text: 'x' }),
        el('div', { class: 'wstep' }, el('div', { class: 'k', text: 'R reach' }), el('div', { class: 'v', text: fmtMult(row.reach_multiplier) })),
        el('div', { class: 'wop', text: '=' }),
        el('div', { class: 'wstep final' }, el('div', { class: 'k', text: 'Implied value' }), el('div', { class: 'v', text: fmtUsd(row.implied_value_usd) }), el('div', { class: 'k', text: 'recomputed on this page: ' + fmtUsd(impliedValueUsd(row)) }))
      ),
      el('p', { class: 'peer' }, el('b', { text: 'How M was calibrated. ' }), peerText),
      el('p', { class: 'peer' }, el('b', { text: 'Farmability. ' }), 'Implied value per suggested farm dollar: ' + fmtUsd(farmabilityOf(row)) + ' on a $' + capitalFor(row) + ' position (capital tier from TVL). Sort the board by the Farm $ column to rank by this instead of size.'),
      el('h2', { text: 'Farm plan: 7 steps' }),
      el('ol', { class: 'steps' }, farmSteps(row).map(function (s) { return el('li', { text: s }); }))
    );
    return box;
  }

  function sortHead(label, key, cls) {
    var arrow = state.sort === key ? (state.dir === -1 ? ' v' : ' ^') : '';
    return el('th', { class: cls || '', onclick: function () {
      if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = key === 'rank' ? 1 : -1; }
      writeHash(); render();
    } }, label + arrow);
  }

  function renderBoard() {
    var rows = filteredRows();
    var head = el('tr', null,
      sortHead('#', 'rank', 'num'), el('th', { text: 'Protocol' }), el('th', { text: 'Category' }),
      sortHead('TVL', 'tvl', 'num'), sortHead('7d', 'growth', 'num'), sortHead('Age', 'age', 'num'),
      el('th', { class: 'num', text: 'M' }), sortHead('Implied value', 'implied', 'num'), sortHead('Farm $', 'farm', 'num'));
    var body = rows.map(function (r) {
      return el('tr', { tabindex: '0', onclick: function () { state.selected = r.slug; writeHash(); render(); window.scrollTo(0, 0); } },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', { class: 'name' }, r.name, r.watchlist ? el('span', { class: 'wl', text: 'WATCH' }) : null),
        el('td', { class: 'cat', text: r.category || '—' }),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d > 0 ? 'pos' : r.change_7d < 0 ? 'neg' : ''), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: r.age_unknown ? 'unknown' : fmtAge(r.age_days) }),
        el('td', { class: 'num', text: Number(r.category_multiple).toFixed(2) }),
        el('td', { class: 'num', text: fmtUsd(r.implied_value_usd) }),
        el('td', { class: 'num farm', text: fmtUsd(farmabilityOf(r)) }));
    });
    if (body.length === 0) body = [el('tr', null, el('td', { class: 'empty', colspan: '9', text: 'No protocols match this filter. Clear the search or pick another chain or category.' }))];
    return el('div', null,
      el('p', { class: 'count', text: 'Showing ' + rows.length + ' of ' + DATA.rows.length + ' ranked protocols. Click a row for its factor waterfall and farm plan.' }),
      el('table', null, el('thead', null, head), el('tbody', null, body)));
  }

  function renderLive() {
    var head = el('tr', null,
      el('th', { text: 'Protocol' }), el('th', { text: 'Category' }), el('th', { class: 'num', text: 'Market cap (actual)' }),
      el('th', { class: 'num', text: 'TVL' }), el('th', { class: 'num', text: 'Mcap / TVL' }), el('th', { class: 'num', text: '7d' }));
    var body = DATA.live.map(function (r) {
      return el('tr', null,
        el('td', { class: 'name', text: r.name }), el('td', { class: 'cat', text: r.category || '—' }),
        el('td', { class: 'num', text: r.mcap_usd === null ? 'token recorded, no cap' : fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num', text: r.mcap_tvl === null ? 'n/a' : Number(r.mcap_tvl).toFixed(3) }),
        el('td', { class: 'num ' + (r.change_7d > 0 ? 'pos' : r.change_7d < 0 ? 'neg' : ''), text: fmtPct(r.change_7d) }));
    });
    return el('div', null,
      el('p', { class: 'count', text: 'These protocols already trade: the radar shows the market\u2019s own market cap, never a model value, and keeps them off the ranked board. Their mcap/TVL multiples are the calibration data for M.' }),
      el('table', null, el('thead', null, head), el('tbody', null, body)));
  }

  function render() {
    app.setAttribute('aria-busy', 'false');
    app.textContent = '';
    var selectedRow = state.selected ? DATA.rows.filter(function (r) { return r.slug === state.selected; })[0] : null;

    app.appendChild(el('header', null,
      el('h1', null, 'Token ', el('span', { class: 'radar', text: 'Radar' }), ' — pre-token protocols ranked by implied value'),
      el('p', { class: 'sub', text: 'Snapshot ' + DATA.as_of + ' (DefiLlama). Every rankable protocol that records no token yet is ranked by what its token would be worth if its record stayed as it is. Model ' + DATA.model_version + ', stated in full below; click any row to audit its derivation.' }),
      el('div', { class: 'census' },
        el('span', null, el('b', { text: String(DATA.scanned_size) }), ' protocols scanned'),
        el('span', { class: 'hl' }, el('b', { text: String(DATA.board_size) }), ' ranked pre-token'),
        el('span', { class: 'hl' }, el('b', { text: DATA.watchlist_size + '/' + DATA.watchlist_size }), ' watchlist covered'),
        el('span', null, el('b', { text: String(DATA.below_floor_size) }), ' ranked below the $50M floor'),
        el('span', null, el('b', { text: String(DATA.tokened_size) }), ' tokened set aside to Live'))));

    if (selectedRow) app.appendChild(renderDetail(selectedRow));

    if (!selectedRow) app.appendChild(el('section', { class: 'panel' },
      el('h2', { text: 'How the radar scores' }),
      el('div', { class: 'formula', text: 'implied = TVL x M(category) x G(7d growth) x A(tracked age) x R(chains)' }),
      el('ul', null,
        el('li', null, el('b', { text: 'M — category multiple, measured, not assumed. ' }), 'The median market-cap/TVL of the snapshot\u2019s own tokened protocols in the same category, shrunk toward the field median 0.169 by peer count (w = n/(n+4)) and clamped to [0.03, 1.00], so a category calibrated on one peer cannot print a fantasy multiple. No peers: 0.169.'),
        el('li', null, el('b', { text: 'G — momentum that saturates. ' }), 'Blends the 7-day percent move (clamped -60%..+150%, saturating curve) with the size-adjusted USD inflow, so one wild week cannot dominate a year of TVL.'),
        el('li', null, el('b', { text: 'A — maturity. ' }), 'Rises 0.65 to 1.00 over 3 tracked years, plateaus to year 4, then decays gently to 0.95 at year 5: proven, but no extra credit for extreme age. Unknown tracked age scores at the 0.65 floor and is flagged.'),
        el('li', null, el('b', { text: 'R — distribution reach. ' }), 'x1.04 per extra chain, capped at x1.12, so reach orders near-ties instead of driving the board.'),
        el('li', null, el('b', { text: 'Separation. ' }), 'A protocol counts as pre-token only when its record carries no market cap, no CoinGecko id and no symbol. Tokened protocols are never ranked; they appear in the Live view at the market\u2019s own values.'))));

    var catSelect = el('select', { onchange: function (e) { state.category = e.target.value; writeHash(); render(); } },
      [el('option', { value: 'all', text: 'All categories' })].concat(categories().map(function (c) {
        var o = el('option', { value: c, text: c });
        if (state.category === c) o.setAttribute('selected', 'selected');
        return o;
      })));
    var controls = el('div', { class: 'controls' },
      el('input', { type: 'search', placeholder: 'Search name, slug, category', value: state.q, oninput: function (e) { state.q = e.target.value; writeHash(); render(); var inp = app.querySelector('input[type=search]'); if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } } }),
      catSelect,
      [el('button', { class: 'chip', 'aria-pressed': state.chain === 'all' ? 'true' : 'false', onclick: function () { state.chain = 'all'; writeHash(); render(); }, text: 'All chains' })].concat(topChains().map(function (c) {
        return el('button', { class: 'chip', 'aria-pressed': state.chain === c ? 'true' : 'false', onclick: function () { state.chain = c; writeHash(); render(); }, text: c });
      })),
      el('button', { class: 'chip', 'aria-pressed': state.wl ? 'true' : 'false', onclick: function () { state.wl = !state.wl; writeHash(); render(); }, text: 'Watchlist only' }));

    app.appendChild(controls);
    app.appendChild(el('div', { class: 'tabs' },
      el('button', { class: 'tab', 'aria-selected': state.tab === 'pre-token' ? 'true' : 'false', onclick: function () { state.tab = 'pre-token'; writeHash(); render(); }, text: 'Pre-token board (' + DATA.board_size + ')' }),
      el('button', { class: 'tab', 'aria-selected': state.tab === 'live' ? 'true' : 'false', onclick: function () { state.tab = 'live'; writeHash(); render(); }, text: 'Live tokens (' + DATA.live_size + ')' })));
    app.appendChild(state.tab === 'live' ? renderLive() : renderBoard());
    app.appendChild(el('footer', { text: 'Implied values are this radar\u2019s own claim from the sealed snapshot\u2019s figures, not a prediction that a token will launch. Age is DefiLlama tracked age (listed_at to ' + DATA.as_of + '), labelled as such. Farm plans are generated from each protocol\u2019s own record: category playbook, chain family, TVL capital tier and tracked age.' }));
  }

  readHash();
  render();
})();
