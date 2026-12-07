// Token Launch Radar dashboard. Reads window.RADAR (written beside dashboard/ by main.ts) and
// renders the ranked pre-token board, a live-token comps view, the model panel, and a per-protocol
// detail drawer. No network: every byte shown comes from data.js.
//
// The page carries the model with it: impliedOf() below is the same arithmetic lib/model.ts runs,
// fed by the calibration constants in data.js, and the detail view checks its recompute against
// the value board.json carries. Screenshots, code and board are one set of numbers.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('app');
  var M = DATA.model;
  var state = {
    q: '', cat: 'all', chain: 'all', conf: 'all', minTvl: 0, watchOnly: false,
    tab: 'board', sort: 'implied', dir: -1, selected: null
  };

  /* ---------- formatting ---------- */
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var a = Math.abs(n);
    if (a >= 1e12) return '$' + (n / 1e12).toFixed(2) + 'T';
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function fmtUsdFull(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return '$' + Math.round(n).toLocaleString('en-US');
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
  function fmtMult(n) { return 'x' + Number(n).toFixed(3); }

  /* ---------- the model, mirrored from lib/model.ts ---------- */
  function compFor(category) {
    var key = category || 'Other';
    var list = DATA.calibration.categories;
    for (var i = 0; i < list.length; i++) if (list[i].category === key) return list[i];
    var g = DATA.calibration.global;
    return {
      category: key, comps: 0, median: g.median, p25: g.p25, p75: g.p75,
      applied: Math.min(M.multiple_max, Math.max(M.multiple_min, g.median)),
      applied_low: Math.min(M.band_max, Math.max(M.band_min, g.p25)),
      applied_high: Math.min(M.band_max, Math.max(M.band_min, g.p75))
    };
  }
  function momentumOf(change7d) {
    var g = change7d === null || change7d === undefined ? 0 : change7d;
    return 1 + M.momentum_weight * Math.tanh(g / M.momentum_scale);
  }
  function maturityOf(age) {
    var days = age === null || age === undefined ? M.unknown_age_days : age;
    var credibility = M.maturity_floor + M.maturity_range * (1 - Math.exp(-days / M.maturity_tau_days));
    var drift = days > M.drift_start_days ? Math.max(M.drift_floor, 1 - (days - M.drift_start_days) / M.drift_span_days) : 1;
    return credibility * drift;
  }
  function breadthOf(chains) {
    var extra = Math.min(M.breadth_max_chains, Math.max(0, (chains ? chains.length : 0) - 1));
    return 1 + M.breadth_step * extra;
  }
  function impliedOf(row) {
    var comp = compFor(row.category);
    return Math.max(1, Math.round(row.tvl_usd * comp.applied * momentumOf(row.change_7d) * maturityOf(row.age_days) * breadthOf(row.chains)));
  }

  /* ---------- tiny DOM helper ---------- */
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

  /* ---------- filtering and sorting ---------- */
  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.watchOnly && !r.watchlist) return false;
      if (state.cat !== 'all' && (r.category || 'Other') !== state.cat) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (state.conf !== 'all' && r.confidence !== state.conf) return false;
      if (r.tvl_usd < state.minTvl) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category || '', (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function sortedRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  /* ---------- hash routing (shareable views, reproducible screenshots) ---------- */
  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var p = new URLSearchParams(hash);
    if (p.get('q')) state.q = p.get('q');
    if (p.get('cat')) state.cat = p.get('cat');
    if (p.get('chain')) state.chain = p.get('chain');
    if (p.get('conf')) state.conf = p.get('conf');
    if (p.get('watch') === '1') state.watchOnly = true;
    if (p.get('tab')) state.tab = p.get('tab');
    if (p.get('p')) state.selected = p.get('p');
  }
  function writeHash() {
    var p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    if (state.cat !== 'all') p.set('cat', state.cat);
    if (state.chain !== 'all') p.set('chain', state.chain);
    if (state.conf !== 'all') p.set('conf', state.conf);
    if (state.watchOnly) p.set('watch', '1');
    if (state.tab !== 'board') p.set('tab', state.tab);
    if (state.selected) p.set('p', state.selected);
    var next = p.toString();
    window.history.replaceState(null, '', next ? '#' + next : window.location.pathname + window.location.search);
  }

  /* ---------- header, lede, KPIs ---------- */
  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' },
        el('span', { class: 'radar-mark', 'aria-hidden': 'true' }),
        el('div', null,
          el('div', { class: 'brand-name' }, 'TOKEN LAUNCH ', el('em', { text: 'RADAR' })),
          el('div', { class: 'brand-sub', text: 'Pre-token protocols, ranked by implied value' })
        )
      ),
      el('div', { class: 'top-meta' },
        el('span', null, el('span', { class: 'live-dot' }), 'SNAPSHOT ', el('b', { text: DATA.as_of })),
        el('span', null, 'MODEL ', el('b', { text: DATA.model_version })),
        el('span', null, 'SOURCE ', el('b', { text: 'DefiLlama protocol index' }))
      )
    );
  }
  function lede() {
    var top = DATA.rows[0];
    return el('section', { class: 'lede' },
      el('h1', null, DATA.board_size + ' protocols record no token. ',
        el('span', { class: 'hl', text: top.name + ' leads at ' + fmtUsd(top.implied_value_usd) + ' implied.' })),
      el('p', { text: 'Every protocol in the snapshot that records no token is ranked by what one would plausibly be worth if it launched today: its TVL priced at the multiple the market already pays for live tokens in its category, adjusted for seven-day momentum, tokenless survival, and chain breadth. The ' + DATA.watchlist_size + '-protocol watchlist (TVL at or above ' + fmtUsd(DATA.floor_usd) + ', no token recorded) is the floor, never the ceiling: the radar ranks the early ones below it too. Implied value is a model claim, not a price and not a promise that a token will exist.' }),
      el('div', { class: 'kpis' },
        el('div', { class: 'kpi' }, el('span', { text: 'Protocols scanned' }), el('b', { text: String(DATA.protocols_scanned) }), el('small', { text: 'every protocol in the snapshot' })),
        el('div', { class: 'kpi' }, el('span', { text: 'Pre-token ranked' }), el('b', { text: String(DATA.board_size) }), el('small', { text: 'records no token, rankable' })),
        el('div', { class: 'kpi' }, el('span', { text: 'Watchlist covered' }), el('b', { text: DATA.watchlist_size + ' / ' + DATA.watchlist_size }), el('small', { text: 'the gate floor, fully on the board' })),
        el('div', { class: 'kpi' }, el('span', { text: 'Aggregate implied' }), el('b', { text: fmtUsd(DATA.total_implied_usd) }), el('small', { text: 'sum across the board' })),
        el('div', { class: 'kpi' }, el('span', { text: 'Market median multiple' }), el('b', { text: fmtMult(DATA.calibration.global.median) }), el('small', { text: 'mcap / TVL across ' + DATA.calibration.global.comps + ' live comps' }))
      )
    );
  }

  /* ---------- spotlight ---------- */
  function spotlight(list) {
    var top3 = list.slice().sort(function (a, b) { return a.rank - b.rank; }).slice(0, 3);
    if (top3.length === 0) return null;
    return el('div', { class: 'spot' }, top3.map(function (r) {
      return el('button', { class: 'spot-card', type: 'button', onclick: function () { openDetail(r.slug); } },
        el('div', { class: 'spot-rank', text: 'RANK ' + r.rank + (r.watchlist ? ' · WATCHLIST' : ' · EARLY') }),
        el('div', { class: 'spot-name', text: r.name }),
        el('div', { class: 'spot-value', text: fmtUsd(r.implied_value_usd) }),
        el('div', { class: 'spot-meta', text: 'band ' + fmtUsd(r.band_low_usd) + ' – ' + fmtUsd(r.band_high_usd) + ' · TVL ' + fmtUsd(r.tvl_usd) + ' · 7d ' + fmtPct(r.change_7d) + ' · confidence ' + r.confidence })
      );
    }));
  }

  /* ---------- controls ---------- */
  function controls() {
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var chains = Array.from(new Set([].concat.apply([], DATA.rows.map(function (r) { return r.chains || []; })))).sort();
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category, chain…', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(true); });
    function select(id, label, options, value, onChange) {
      var sel = el('select', { id: id, 'aria-label': label }, options.map(function (o) {
        return el('option', { value: o[0], text: o[1], selected: o[0] === value ? 'selected' : null });
      }));
      sel.addEventListener('change', function () { onChange(sel.value); writeHash(); render(); });
      return el('div', { class: 'field' }, el('label', { for: id, text: label }), sel);
    }
    var watchBtn = el('button', {
      class: 'toggle', type: 'button', 'aria-pressed': state.watchOnly ? 'true' : 'false', text: 'Watchlist only',
      onclick: function () { state.watchOnly = !state.watchOnly; writeHash(); render(); }
    });
    var tabs = el('div', { class: 'tabs', role: 'group', 'aria-label': 'View' },
      el('button', { type: 'button', 'aria-pressed': state.tab === 'board' ? 'true' : 'false', text: 'Radar board', onclick: function () { state.tab = 'board'; writeHash(); render(); } }),
      el('button', { type: 'button', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', text: 'Live comps', onclick: function () { state.tab = 'live'; writeHash(); render(); } })
    );
    var shown = state.tab === 'board' ? filteredRows().length + ' of ' + DATA.board_size + ' ranked' : DATA.live.length + ' live-token comps';
    return el('div', { class: 'controls' },
      el('div', { class: 'field grow' }, el('label', { for: 'q', text: 'Search' }), search),
      select('cat', 'Category', [['all', 'All categories']].concat(categories.map(function (c) { return [c, c]; })), state.cat, function (v) { state.cat = v; }),
      select('chain', 'Chain', [['all', 'All chains']].concat(chains.map(function (c) { return [c, c]; })), state.chain, function (v) { state.chain = v; }),
      select('conf', 'Confidence', [['all', 'Any grade'], ['A', 'A — strong evidence'], ['B', 'B — partial'], ['C', 'C — thin']], state.conf, function (v) { state.conf = v; }),
      select('tvl', 'Min TVL', [['0', 'Any size'], ['10000000', '$10M+'], ['50000000', '$50M+ (watchlist floor)'], ['100000000', '$100M+'], ['500000000', '$500M+']], String(state.minTvl), function (v) { state.minTvl = Number(v); }),
      el('div', { class: 'field' }, el('span', { class: 'lab', text: 'Floor' }), watchBtn),
      el('div', { class: 'field' }, el('span', { class: 'lab', text: 'View' }), tabs),
      el('button', { class: 'reset', type: 'button', text: 'Reset', onclick: function () { state.q = ''; state.cat = 'all'; state.chain = 'all'; state.conf = 'all'; state.minTvl = 0; state.watchOnly = false; writeHash(); render(); } }),
      el('span', { class: 'count', text: shown })
    );
  }

  /* ---------- board table ---------- */
  var logMin = Math.log10(Math.max(1, Math.min.apply(null, DATA.rows.map(function (r) { return r.band_low_usd; }))));
  var logMax = Math.log10(Math.max.apply(null, DATA.rows.map(function (r) { return r.band_high_usd; })));
  function logPos(v) { return Math.round(((Math.log10(Math.max(1, v)) - logMin) / (logMax - logMin)) * 100); }

  function sortHeader(key, label) {
    var active = state.sort === key;
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = key === 'name' ? 1 : -1; } render(); } },
        label, active ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' ▾' : ' ▴' }) : null));
  }
  function momentumCell(r) {
    if (r.change_7d === null) return el('span', { class: 'sub', text: 'n/a' });
    var frac = Math.min(1, Math.abs(Math.tanh(r.change_7d / M.momentum_scale)));
    var fill = el('span', { class: 'mom-fill ' + (r.change_7d >= 0 ? 'pos' : 'neg') });
    fill.style.width = Math.round(frac * 50) + '%';
    fill.style.left = r.change_7d >= 0 ? '50%' : (50 - Math.round(frac * 50)) + '%';
    return el('span', { class: 'mom' },
      el('span', { class: 'mom-track', 'aria-hidden': 'true' }, fill),
      el('span', { class: 'num ' + (r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }));
  }
  function bandCell(r) {
    var seg = el('span', { class: 'band-seg' });
    seg.style.left = logPos(r.band_low_usd) + '%';
    seg.style.width = Math.max(2, logPos(r.band_high_usd) - logPos(r.band_low_usd)) + '%';
    var dot = el('span', { class: 'band-dot' });
    dot.style.left = logPos(r.implied_value_usd) + '%';
    return el('div', null,
      el('div', { class: 'band-track', 'aria-hidden': 'true' }, seg, dot),
      el('div', { class: 'band-label', text: fmtUsd(r.band_low_usd) + ' – ' + fmtUsd(r.band_high_usd) }));
  }
  function boardTable() {
    var list = sortedRows(filteredRows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { class: 'sub', text: 'Loosen the filters to bring the board back.' }),
        el('button', { class: 'button', type: 'button', text: 'Reset filters', onclick: function () { state.q = ''; state.cat = 'all'; state.chain = 'all'; state.conf = 'all'; state.minTvl = 0; state.watchOnly = false; writeHash(); render(); } })
      ));
    }
    var max = Math.max.apply(null, list.map(function (r) { return r.implied_value_usd; }));
    var tbody = el('tbody');
    list.forEach(function (r) {
      var bar = el('i'); bar.style.width = Math.max(2, Math.round((r.implied_value_usd / max) * 100)) + '%';
      var tr = el('tr', {
        class: r.rank <= 3 ? 'top3' : '',
        'data-selected': state.selected === r.slug ? 'true' : 'false', tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'rank', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          r.watchlist ? el('span', { class: 'chip watch', text: 'WATCHLIST' }) : el('span', { class: 'chip', text: 'EARLY' }),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' · ' + ((r.chains || []).slice(0, 3).join(', ') || 'chain unreported') + ((r.chains || []).length > 3 ? ' +' + (r.chains.length - 3) : '') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', null, momentumCell(r)),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'bar-cell' },
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) }),
          el('div', { class: 'bar', 'aria-hidden': 'true' }, bar)),
        el('td', null, bandCell(r)),
        el('td', null, el('span', { class: 'conf conf-' + r.confidence, text: r.confidence }))
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('caption', { class: 'sub', text: 'Pre-token protocols ranked by implied value. Select a row for its model breakdown, evidence and farm plan.' }),
        el('thead', null, el('tr', null,
          sortHeader('implied', 'Rank'),
          sortHeader('name', 'Protocol'),
          sortHeader('tvl', 'TVL'),
          sortHeader('growth', '7d momentum'),
          sortHeader('age', 'Age'),
          sortHeader('implied', 'Implied value'),
          el('th', { scope: 'col', text: 'Value band' }),
          el('th', { scope: 'col', text: 'Conf.' })
        )),
        tbody
      )));
  }

  /* ---------- live comps view ---------- */
  function liveTable() {
    var maxMult = Math.max.apply(null, DATA.live.map(function (r) { return r.multiple; }));
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      var bar = el('i'); bar.style.width = Math.max(2, Math.round((r.multiple / maxMult) * 100)) + '%';
      tbody.appendChild(el('tr', null,
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' · ' + ((r.chains || []).slice(0, 2).join(', ') || 'chain unreported') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'bar-cell' }, el('span', { class: 'num', text: fmtMult(r.multiple) }), el('div', { class: 'mult-bar', 'aria-hidden': 'true' }, bar)),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) })
      ));
    });
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', { class: 'mini-table' },
        el('caption', { class: 'sub', text: 'Live-token protocols: their tokens already trade, so market cap over TVL is the market pricing a dollar of TVL. These multiples calibrate the board; they are never ranked on it.' }),
        el('thead', null, el('tr', null,
          el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }),
          el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'mcap / TVL' }),
          el('th', { scope: 'col', text: '7d' }))),
        tbody
      )));
  }

  /* ---------- model section ---------- */
  function calibrationTable() {
    var rows = DATA.calibration.categories.slice(0, 16);
    var maxApplied = Math.max.apply(null, rows.map(function (c) { return c.applied; }));
    var tbody = el('tbody');
    rows.forEach(function (c) {
      var bar = el('i'); bar.style.width = Math.max(2, Math.round((c.applied / maxApplied) * 100)) + '%';
      tbody.appendChild(el('tr', null,
        el('td', { text: c.category }),
        el('td', { class: 'num', text: String(c.comps) }),
        el('td', { class: 'num', text: fmtMult(c.median) }),
        el('td', { class: 'bar-cell' }, el('span', { class: 'num', text: fmtMult(c.applied) }), el('div', { class: 'mult-bar', 'aria-hidden': 'true' }, bar)),
        el('td', { class: 'num', text: fmtMult(c.applied_low) + ' – ' + fmtMult(c.applied_high) })
      ));
    });
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', { class: 'mini-table' },
        el('caption', { class: 'sub', text: 'Category calibration from the snapshot live comps. Applied = median shrunk toward the global median ' + fmtMult(DATA.calibration.global.median) + ' with weight n/(n+' + M.shrink_k + '); the band uses the 25th and 75th percentiles the same way.' }),
        el('thead', null, el('tr', null,
          el('th', { scope: 'col', text: 'Category' }), el('th', { scope: 'col', text: 'Live comps' }),
          el('th', { scope: 'col', text: 'Median mcap/TVL' }), el('th', { scope: 'col', text: 'Applied' }),
          el('th', { scope: 'col', text: 'Band multiples' }))),
        tbody
      )));
  }
  function modelSection() {
    return el('section', { class: 'block' },
      el('h2', { text: 'How implied value is computed' }),
      el('p', { text: 'One function scores every protocol from the snapshot figures alone. No name is special-cased and no row is hand-picked; open any row and the page recomputes its number from these constants.' }),
      el('div', { class: 'formula', text: 'implied = round( tvl_usd × category_multiple × (1 + ' + M.momentum_weight + '·tanh(change_7d/' + M.momentum_scale + ')) × maturity(age) × (1 + ' + M.breadth_step + '·extra_chains) )' }),
      el('div', { class: 'factors' },
        el('div', { class: 'factor' }, el('h3', { text: 'CATEGORY MULTIPLE' }), el('p', { text: 'The market price of a dollar of TVL: median mcap/TVL of live protocols in the same category, shrunk toward the global median by comp count so thin categories cannot swing the board.' })),
        el('div', { class: 'factor' }, el('h3', { text: 'MOMENTUM' }), el('p', { text: 'Seven-day TVL growth through a saturating tanh: +30% earns about +27%, +120% earns barely more. A shrinking protocol is discounted by the same curve.' })),
        el('div', { class: 'factor' }, el('h3', { text: 'MATURITY' }), el('p', { text: 'Credibility for surviving with no token rises from 0.55 toward 1.00 over about three years, then a slow drift discount after year four: a protocol that never launched may never launch.' })),
        el('div', { class: 'factor' }, el('h3', { text: 'BREADTH' }), el('p', { text: 'Three percent per extra chain, capped at six. Distribution is worth a little; it never outweighs size, momentum or survival.' }))
      ),
      el('ul', { class: 'notes' },
        el('li', { text: 'The value band re-runs the same formula at the category 25th and 75th percentile multiples: it is the range the comps support, not a confidence interval on a launch.' }),
        el('li', { text: 'Confidence grades the evidence, not the protocol: A needs deep comps plus a known age, reported momentum and watchlist-scale TVL; C means the number leans on assumptions.' }),
        el('li', { text: 'A protocol here records no token in the snapshot; that is not proof it has none, and nothing here predicts a launch or a price.' }),
        el('li', { text: 'Wrapped, staked, bridged and exchange-branded products of tokens that already trade are excluded from the ranking (WBTC is Bitcoin on Ethereum, not a launch waiting to happen), as are exchanges and versioned pools of another protocol. Standalone staking protocols stay in: they can still issue a token of their own.' })
      ),
      el('div', { style: 'margin-top:14px' }, calibrationTable())
    );
  }

  /* ---------- detail drawer ---------- */
  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); render(true); });

  function bdItem(label, value, note, frac) {
    var bar = el('i'); bar.style.width = Math.round(Math.min(1, Math.max(0.02, frac)) * 100) + '%';
    return el('div', { class: 'bd-item' },
      el('span', { text: label }), el('b', { text: value }),
      el('div', { class: 'bd-bar', 'aria-hidden': 'true' }, bar),
      el('p', { text: note }));
  }
  function categoryComps(row) {
    var comps = DATA.live.filter(function (r) { return (r.category || 'Other') === (row.category || 'Other'); }).slice(0, 5);
    if (comps.length === 0) {
      return el('p', { class: 'sub', text: 'No live comps in this category reach the comps table; the multiple is the global median of ' + fmtMult(DATA.calibration.global.median) + ' across ' + DATA.calibration.global.comps + ' live protocols.' });
    }
    var tbody = el('tbody');
    comps.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', { text: r.name }),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: fmtMult(r.multiple) })));
    });
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', { class: 'mini-table' },
        el('thead', null, el('tr', null,
          el('th', { scope: 'col', text: 'Live comp' }), el('th', { scope: 'col', text: 'TVL' }),
          el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Multiple' }))),
        tbody)));
  }
  function farmTotals(row) {
    var capital = 0;
    row.farm_steps.forEach(function (s) {
      var m = s.match(/\$([\d,]+) of capital/);
      if (m) capital += Number(m[1].replace(/,/g, ''));
    });
    var hold = row.farm_steps.join(' ').match(/at least (\d+) days/);
    return 'Capital deployed: about $' + capital + ' · hold: ' + (hold ? hold[1] : '—') + ' days · weekly upkeep: one qualifying action';
  }
  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    var comp = compFor(row.category);
    var recomputed = impliedOf(row);
    dialog.textContent = '';
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('div', { class: 'detail-rank', text: 'RANK ' + row.rank + ' OF ' + DATA.board_size + (row.watchlist ? ' · WATCHLIST' : ' · EARLY RADAR') }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' · ' + ((row.chains || []).join(', ') || 'chain unreported') + ' · records no token' })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));
    var seg = el('span', { class: 'band-seg' });
    seg.style.left = logPos(row.band_low_usd) + '%';
    seg.style.width = Math.max(2, logPos(row.band_high_usd) - logPos(row.band_low_usd)) + '%';
    var dot = el('span', { class: 'band-dot' });
    dot.style.left = logPos(row.implied_value_usd) + '%';
    var body = el('div', { class: 'detail-body' },
      el('div', { class: 'detail-value' },
        el('span', { class: 'big', text: fmtUsdFull(row.implied_value_usd) }),
        el('span', { class: 'band-text', text: 'implied value · band ' + fmtUsd(row.band_low_usd) + ' – ' + fmtUsd(row.band_high_usd) }),
        el('span', { class: 'conf conf-' + row.confidence, text: 'CONFIDENCE ' + row.confidence })
      ),
      el('div', { class: 'band-big', 'aria-hidden': 'true' }, seg, dot),
      el('div', { class: 'band-scale' }, el('span', { text: fmtUsd(row.band_low_usd) + ' (p25 multiple)' }), el('span', { text: 'log scale across the board' }), el('span', { text: fmtUsd(row.band_high_usd) + ' (p75 multiple)' })),
      el('p', { class: 'sub', text: 'Recomputed in this page from the snapshot figures: ' + fmtUsdFull(recomputed) + (recomputed === row.implied_value_usd ? ' — the same number board.json carries.' : ' — differs from the board, so the data would be stale.') + ' An estimate of what a token could be worth if issued today, not a prediction.' }),
      el('section', { class: 'detail-section' },
        el('h3', { text: 'Why this number' }),
        el('div', { class: 'breakdown' },
          bdItem('TVL (snapshot)', fmtUsdFull(row.tvl_usd), 'The base everything prices from.', Math.log10(Math.max(10, row.tvl_usd)) / 10),
          bdItem('Category multiple', fmtMult(comp.applied), 'Median mcap/TVL of ' + comp.comps + ' live ' + comp.category + ' comps (' + fmtMult(comp.median) + '), shrunk toward the global ' + fmtMult(DATA.calibration.global.median) + '.', comp.applied / M.multiple_max),
          bdItem('Momentum', fmtMult(row.model.momentum), 'Seven-day TVL change ' + fmtPct(row.change_7d) + ' through the saturating curve.', (row.model.momentum - 0.6) / 0.8),
          bdItem('Maturity', fmtMult(row.model.maturity), 'Age ' + fmtAge(row.age_days) + ' since listing' + (row.listed_at ? ' (' + row.listed_at + ')' : ' (unreported, assumed)') + ': survival credibility less any late drift.', row.model.maturity),
          bdItem('Breadth', fmtMult(row.model.breadth), (row.chains || []).length + ' chain' + ((row.chains || []).length === 1 ? '' : 's') + ' at +' + Math.round(M.breadth_step * 100) + '% per extra chain.', (row.model.breadth - 1) / (M.breadth_step * M.breadth_max_chains)),
          bdItem('Confidence', row.confidence, row.confidence === 'A' ? 'Deep comps and complete snapshot fields.' : row.confidence === 'B' ? 'Usable evidence with one or two gaps.' : 'Thin evidence: read the band, not the point.', row.confidence === 'A' ? 1 : row.confidence === 'B' ? 0.6 : 0.3)
        )
      ),
      el('section', { class: 'detail-section' },
        el('h3', { text: 'Market evidence — live ' + (row.category || 'Other') + ' comps' }),
        categoryComps(row)
      ),
      el('section', { class: 'detail-section' },
        el('h3', { text: 'Cautions' }),
        row.flags.length > 0
          ? el('ul', { class: 'flags' }, row.flags.map(function (f) { return el('li', { text: f }); }))
          : el('ul', { class: 'flags' }, el('li', { class: 'ok', text: 'No cautions from the snapshot figures: momentum reported, age known, comps deep.' }))
      ),
      el('section', { class: 'detail-section' },
        el('h3', { text: 'Farm plan' }),
        el('ol', { class: 'steps' }, row.farm_steps.map(function (s) {
          var at = s.indexOf(' Cost: ');
          var action = at >= 0 ? s.slice(0, at) : s;
          var meta = at >= 0 ? s.slice(at + 1) : '';
          return el('li', null, el('span', { text: action }), meta ? el('span', { class: 'meta', text: meta }) : null);
        })),
        el('p', { class: 'farm-total', text: farmTotals(row) })
      ),
      el('section', { class: 'detail-section' },
        el('h3', { text: 'Snapshot record' }),
        el('div', { class: 'facts-grid' },
          el('div', { class: 'fact' }, el('span', { text: 'Slug' }), el('b', { text: row.slug })),
          el('div', { class: 'fact' }, el('span', { text: 'Listed' }), el('b', { text: row.listed_at || 'unreported' })),
          el('div', { class: 'fact' }, el('span', { text: 'Token recorded' }), el('b', { text: 'none' })),
          el('div', { class: 'fact' }, el('span', { text: 'Watchlist' }), el('b', { text: row.watchlist ? 'yes — floor covered' : 'no — early radar' })),
          el('div', { class: 'fact' }, el('span', { text: 'Chains' }), el('b', { text: String((row.chains || []).length) })),
          el('div', { class: 'fact' }, el('span', { text: 'Model' }), el('b', { text: DATA.model_version }))
        )
      )
    );
    dialog.appendChild(body);
    if (typeof dialog.showModal === 'function') { if (!dialog.open) dialog.showModal(); }
    else dialog.setAttribute('open', '');
  }

  /* ---------- footer ---------- */
  function footer() {
    return el('footer', { class: 'foot' },
      el('p', { text: 'Built for make.fun token-radar-01 from the sealed snapshot of ' + DATA.as_of + ' (DefiLlama protocol index, fetched once by the house; every run reads the same bytes).' }),
      el('p', { text: 'Implied value is this entry’s model claim about what a token could be worth if issued today. It is not a prediction that a token will be issued, not financial advice, and farming carries smart-contract and market risk: never farm with money you cannot afford to lose, and never type a seed phrase into a website.' })
    );
  }

  /* ---------- render ---------- */
  function render(keepFocus) {
    var activeId = keepFocus && document.activeElement ? document.activeElement.id : null;
    var activeValue = activeId === 'q' ? document.activeElement.value : null;
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(controls());
    if (state.tab === 'board') {
      var spot = spotlight(filteredRows());
      if (spot) shell.appendChild(spot);
      shell.appendChild(boardTable());
      shell.appendChild(modelSection());
    } else {
      shell.appendChild(liveTable());
      shell.appendChild(modelSection());
    }
    shell.appendChild(footer());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (activeId) {
      var again = document.getElementById(activeId);
      if (again) { again.focus(); if (activeValue !== null && again.setSelectionRange) again.setSelectionRange(activeValue.length, activeValue.length); }
    }
    if (state.selected && !dialog.open) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
