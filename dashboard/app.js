// Token Radar v3 — the dashboard's own page logic (dashboard/app.js).
//
// Reads window.TOKEN_RADAR (written beside this page as data.js) and
// renders the board, the detail view, the live-token set-aside and the
// model view. No network: every number on the page comes from that one
// dataset, and the sandbox reprices a row from the fitted coefficients
// alone, exactly as the program priced it.

(function () {
  'use strict';
  var DATA = window.TOKEN_RADAR;
  var model = DATA.model;
  var rows = DATA.rows;

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function money(n) {
    return '$' + Math.round(n).toLocaleString('en-US');
  }
  function shortMoney(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(1) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return money(n);
  }
  function pct(n) {
    if (n === null || n === undefined) return '—';
    return (n > 0 ? '+' : '') + (Math.round(n * 10) / 10) + '%';
  }
  function ageText(days) {
    if (days === null || days === undefined) return '—';
    if (days < 30) return days + 'd';
    if (days < 365) return Math.round(days / 30) + 'mo';
    return (Math.round(days / 36.5) / 10) + 'y';
  }
  function sign(n) {
    return n < 0 ? '−' : '+';
  }

  /* The fitted value equation, as the model states it. */
  function equation() {
    var c = model.value.coefficients;
    var eq = 'ln(mcap) = ' + c[0] + ' ' + sign(c[1]) + ' ' + Math.abs(c[1]) + '·ln(TVL) ' + sign(c[2]) + ' ' + Math.abs(c[2]) + '·(growth/100) ' + sign(c[3]) + ' ' + Math.abs(c[3]) + '·ln(1+age/365)';
    var at = 4;
    if (model.value.extra === 'abs') {
      eq += ' ' + sign(c[at]) + ' ' + Math.abs(c[at]) + '·|growth|/100';
      at += 1;
    }
    if (model.value.extra === 'agesq') {
      eq += ' ' + sign(c[at]) + ' ' + Math.abs(c[at]) + '·ln(1+age/365)²';
      at += 1;
    }
    if (model.value.extra === 'cat') eq += ' + category buckets (' + model.value.buckets.join(', ') + ')';
    return eq;
  }

  /* Reprice one row at a different seven-day growth, from the fitted coefficients. */
  function reprice(row, growth) {
    var cap = model.value.cap;
    var g = Math.min(cap, Math.max(-cap, growth));
    var c = model.value.coefficients;
    var age = row.ageDays === null || row.ageDays === undefined ? 365 : row.ageDays;
    var ageF = Math.log1p(age / 365);
    var logV = c[0] + c[1] * Math.log(row.tvlUsd) + c[2] * (g / 100) + c[3] * ageF;
    var at = 4;
    if (model.value.extra === 'abs') {
      logV += c[at] * (Math.abs(g) / 100);
      at += 1;
    }
    if (model.value.extra === 'agesq') {
      logV += c[at] * ageF * ageF;
      at += 1;
    }
    if (model.value.extra === 'cat') {
      for (var i = 0; i < model.value.buckets.length; i++) {
        logV += c[at] * (row.category === model.value.buckets[i] ? 1 : 0);
        at += 1;
      }
    }
    var fitted = Math.exp(logV);
    return { fitted: fitted, implied: Math.max(1, Math.round(fitted * row.pricing.launchOdds)) };
  }

  var $ = function (id) { return document.getElementById(id); };
  var state = { q: '', category: '', chain: '', watchOnly: false, sort: 'implied' };

  function metaLine() {
    $('meta').textContent = 'Snapshot ' + DATA.asOf + ' · ' + DATA.source + ' · watchlist floor ' + money(DATA.floorUsd) + ' · ' + DATA.counts.total + ' protocols in the snapshot';
  }

  function renderStats() {
    var top = rows[0];
    var mid = rows[Math.floor(rows.length / 2)];
    $('stats').innerHTML =
      '<div class="stat"><b>' + rows.length + '</b><span>pre-token protocols ranked</span></div>' +
      '<div class="stat"><b>' + DATA.counts.watchlist + '</b><span>on the watchlist (the floor)</span></div>' +
      '<div class="stat"><b>' + money(top.implied_value_usd) + '</b><span>top implied value · ' + esc(top.name) + '</span></div>' +
      '<div class="stat"><b>' + money(mid.implied_value_usd) + '</b><span>median implied value · ' + esc(mid.name) + '</span></div>';
  }

  function renderModelCard() {
    var v = model.value;
    $('modelcard').innerHTML =
      '<h2>How the board is priced — model ' + esc(model.version) + ', winner ' + esc(v.winner) + '</h2>' +
      '<p><code>' + esc(equation()) + '</code></p>' +
      '<p>Fitted on ' + v.peers + ' live-token peers in this snapshot. Held-out walk-forward median error <b>' + v.walk.pct + '%</b> (factor ×' + v.walk.factor + ') against ' + v.walkBase.pct + '% for a flat peer multiple; five-fold mean <b>' + v.foldsMean.pct + '%</b> (×' + v.foldsMean.factor + ') against ' + v.foldsMeanBase.pct + '%. Noise control walk-forward factor ×' + v.noiseWalkFactor + '.</p>' +
      '<p>Launch odds by the ' + esc(model.odds.winner) + ' curve: log-loss ' + model.odds.candidates.filter(function (c) { return c.id === model.odds.winner; })[0].foldsLogLoss + ' five-fold against ' + model.odds.candidates.filter(function (c) { return c.id === model.odds.winner; })[0].foldsBaseLogLoss + ' for the base rate.</p>';
  }

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    var list = rows.filter(function (r) {
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      if (state.category && r.category !== state.category) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (state.watchOnly && !isWatchlisted(r)) return false;
      return true;
    });
    var by = state.sort;
    if (by === 'tvl') list.sort(function (a, b) { return b.tvlUsd - a.tvlUsd || a.rank - b.rank; });
    else if (by === 'odds') list.sort(function (a, b) { return b.pricing.launchOdds - a.pricing.launchOdds || a.rank - b.rank; });
    else if (by === 'age') list.sort(function (a, b) { return (b.ageDays === null ? -1 : b.ageDays) - (a.ageDays === null ? -1 : a.ageDays) || a.rank - b.rank; });
    else if (by === 'name') list.sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : a.rank - b.rank; });
    else list.sort(function (a, b) { return a.rank - b.rank; });
    return list;
  }

  var watchSet = new Set(DATA.watchlist);
  function isWatchlisted(r) {
    return watchSet.has(r.slug);
  }

  function renderBoard() {
    var list = filteredRows();
    $('count').textContent = 'Showing ' + list.length + ' of ' + rows.length + ' rows.';
    $('rows').innerHTML = list.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '">' +
        '<td>' + r.rank + '</td>' +
        '<td><b>' + esc(r.name) + '</b>' + (isWatchlisted(r) ? '<span class="pill">Watchlist</span>' : '') + '<br><span style="color:var(--muted);font-size:13px">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td>' + esc(r.chains.slice(0, 3).join(', ') || '—') + '</td>' +
        '<td class="num">' + shortMoney(r.tvlUsd) + '</td>' +
        '<td class="num">' + pct(r.change7d) + '</td>' +
        '<td class="num">' + ageText(r.ageDays) + '</td>' +
        '<td class="num">' + Math.round(r.pricing.launchOdds * 100) + '%</td>' +
        '<td class="num"><b>' + money(r.implied_value_usd) + '</b></td>' +
        '</tr>';
    }).join('');
    var tbody = $('rows');
    var trs = tbody.querySelectorAll('tr');
    for (var i = 0; i < trs.length; i++) {
      trs[i].addEventListener('click', function () { location.hash = '#/row/' + this.getAttribute('data-slug'); });
    }
  }

  function renderIntegrity() {
    var reasons = DATA.counts.excludedReasons.map(function (x) { return '<li>' + esc(x.reason) + ': ' + x.count + '</li>'; }).join('');
    $('integrity').innerHTML =
      '<h2>What was counted and what was left out</h2>' +
      '<p>' + DATA.counts.preToken + ' protocols in the snapshot record no token; ' + DATA.counts.excluded + ' of them are wrapped, staked or bridged products, exchanges or versioned pools, and are left out as not genuine launch candidates:</p>' +
      '<ul>' + reasons + '</ul>' +
      '<p>' + DATA.counts.liveTotal + ' protocols record a token already; the top ' + DATA.counts.live + ' by market cap are set aside on the live-token tab.</p>';
  }

  function renderDetail(slug) {
    var row = null;
    for (var i = 0; i < rows.length; i++) if (rows[i].slug === slug) row = rows[i];
    var el = $('view-detail');
    if (!row) {
      el.innerHTML = '<div class="detail"><h2>Not on the board</h2><p>No ranked protocol has the slug ' + esc(slug) + '.</p><p><button type="button" class="back" data-back>← Back to the board</button></p></div>';
      bindBack(el);
      return;
    }
    var v = row.verdict;
    el.innerHTML =
      '<div class="detail">' +
      '<p><button type="button" class="back" data-back>← Back to the board</button></p>' +
      '<h2>#' + row.rank + ' · ' + esc(row.name) + '</h2>' +
      '<p class="sub">' + esc(row.slug) + ' · ' + esc(row.category || 'no category') + ' · ' + esc(row.chains.join(', ') || 'no chain listed') + (isWatchlisted(row) ? ' · <span class="pill">Watchlist</span>' : '') + '</p>' +
      '<div class="kv">' +
      '<div><b>' + money(row.implied_value_usd) + '</b><span>implied value</span></div>' +
      '<div><b>' + money(row.pricing.fittedUsd) + '</b><span>fitted value before odds</span></div>' +
      '<div><b>' + Math.round(row.pricing.launchOdds * 100) + '%</b><span>launch odds</span></div>' +
      '<div><b>' + shortMoney(row.tvlUsd) + '</b><span>TVL · ' + ageText(row.ageDays) + ' old</span></div>' +
      '</div>' +
      '<h3>Why this price</h3>' +
      '<p>Fitted value ' + money(row.pricing.fittedUsd) + ' from TVL ' + shortMoney(row.tvlUsd) + ', seven-day growth ' + pct(row.pricing.growthPct) + ' and age ' + ageText(row.ageDays) + ', times launch odds ' + Math.round(row.pricing.launchOdds * 100) + '%. The model is ' + esc(model.version) + ' (' + esc(model.value.winner) + '), fitted on ' + model.value.peers + ' live-token peers; its walk-forward median error is ' + model.value.walk.pct + '%.</p>' +
      '<div class="sandbox"><label for="growth">Sandbox — move the seven-day growth and watch the fitted value move</label>' +
      '<input id="growth" type="range" min="' + (-model.value.cap) + '" max="' + model.value.cap + '" step="1" value="' + Math.round(row.pricing.growthPct) + '">' +
      '<output id="growth-out"></output></div>' +
      '<h3>Farm plan</h3>' +
      '<ol class="steps">' + row.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '<h3>Verdict</h3>' +
      '<p>' + money(v.capitalUsd) + ' of capital, ' + money(v.setupGasUsd) + ' of gas to set up, ' + money(v.weeklyGasUsd) + ' of gas a week, ' + v.minutesPerWeek + ' minutes a week for ' + v.holdDays + ' days — about $' + v.impliedPerDollar.toLocaleString('en-US') + ' of implied value per $1 of capital.</p>' +
      '</div>';
    bindBack(el);
    var slider = $('growth');
    var out = $('growth-out');
    var update = function () {
      var g = Number(slider.value);
      var rep = reprice(row, g);
      out.textContent = 'Growth ' + (g > 0 ? '+' : '') + g + '% → fitted ' + money(rep.fitted) + ', implied ' + money(rep.implied) + ' (was ' + money(row.implied_value_usd) + ' at ' + pct(row.pricing.growthPct) + ').';
    };
    slider.addEventListener('input', update);
    update();
  }

  function bindBack(el) {
    var b = el.querySelector('[data-back]');
    if (b) b.addEventListener('click', function () { location.hash = '#/'; });
  }

  function renderLive() {
    $('view-live').innerHTML =
      '<div class="panel"><h2>Live-token set-aside</h2>' +
      '<p>These protocols already record a token, so the board does not rank them as launches. They are shown with the market&rsquo;s own values — the peers the model was fitted on.</p>' +
      '<table><thead><tr><th>Protocol</th><th>Category</th><th>Chains</th><th style="text-align:right">TVL</th><th style="text-align:right">Market cap</th><th style="text-align:right">7d</th></tr></thead><tbody>' +
      DATA.live.map(function (p) {
        return '<tr><td><b>' + esc(p.name) + '</b><br><span style="color:var(--muted);font-size:13px">' + esc(p.slug) + '</span></td><td>' + esc(p.category || '—') + '</td><td>' + esc(p.chains.slice(0, 3).join(', ') || '—') + '</td><td style="text-align:right">' + shortMoney(p.tvlUsd) + '</td><td style="text-align:right">' + (p.mcapUsd === null ? '—' : money(p.mcapUsd)) + '</td><td style="text-align:right">' + pct(p.change7d) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  function renderModel() {
    var v = model.value;
    var candRows = v.candidates.map(function (c) {
      return '<tr' + (c.id === v.winner ? ' class="winner"' : '') + '><td>' + esc(c.id) + '</td><td>' + esc(c.fit) + '</td><td>±' + c.cap + '</td><td>' + esc(c.extra) + '</td><td>' + c.walkPct + '%</td><td>×' + c.walkFactor + '</td><td>' + c.foldsPct + '%</td><td>×' + c.foldsFactor + '</td><td>' + c.score + '%</td></tr>';
    }).join('');
    var oddsRows = model.odds.candidates.map(function (c) {
      return '<tr' + (c.id === model.odds.winner ? ' class="winner"' : '') + '><td>' + esc(c.id) + '</td><td>' + c.foldsLogLoss + '</td><td>' + c.foldsBaseLogLoss + '</td><td>' + c.walkLogLoss + '</td><td>' + c.walkBaseLogLoss + '</td><td>' + c.score + '</td></tr>';
    }).join('');
    $('view-model').innerHTML =
      '<div class="panel"><h2>Model &amp; checks — ' + esc(model.version) + '</h2>' +
      '<p>The implied value follows from the snapshot&rsquo;s own figures — a protocol&rsquo;s TVL, its seven-day growth and how long it has run with no token — never from a hand-kept list of names. The winner below was picked by the smallest mean of the walk-forward and five-fold median percentage errors; the other candidates were tried the same way and lost.</p>' +
      '<h3>Value model</h3><p><code>' + esc(equation()) + '</code></p>' +
      '<p>Fitted on ' + v.peers + ' live-token peers (market cap above zero, TVL above zero, exchanges left out). Growth is clipped to ±' + v.cap + '%; a protocol with no listing date is scored at one year for the value model.</p>' +
      '<table><thead><tr><th>Candidate</th><th>Fit</th><th>Clip</th><th>Extra</th><th>Walk fwd %</th><th>Walk fwd ×</th><th>5-fold %</th><th>5-fold ×</th><th>Score</th></tr></thead><tbody>' + candRows + '</tbody></table>' +
      '<p>Flat peer multiple for comparison: walk-forward ' + v.walkBase.pct + '% (×' + v.walkBase.factor + '), five-fold mean ' + v.foldsMeanBase.pct + '% (×' + v.foldsMeanBase.factor + '). Noise control — the winner&rsquo;s features plus one hash-derived random feature — walk-forward factor ×' + v.noiseWalkFactor + '; a lead that small would read as noise.</p>' +
      '<h3>Launch odds</h3>' +
      '<p>Logistic fit of &ldquo;records a token&rdquo; on the dated protocols. A protocol with no listing date takes the odds of the typical pre-token protocol: median age ' + model.odds.medianAgeDays + ' days, odds ' + Math.round(model.odds.unknownOdds * 100) + '%.</p>' +
      '<table><thead><tr><th>Candidate</th><th>5-fold log-loss</th><th>5-fold base</th><th>Walk fwd log-loss</th><th>Walk fwd base</th><th>Score</th></tr></thead><tbody>' + oddsRows + '</tbody></table>' +
      '<h3>What the model cannot do</h3>' +
      '<p>Valuations are noisy: the fitted value is an order of magnitude, not a price. The walk-forward test fits on protocols listed before 2024-06-01 and tests on those listed after it; the five-fold test splits by slug hash. The winner was picked on these same tests, so its reported error is a selection score, not a pristine holdout — the candidate table above shows the whole contest, not just the winner.</p>' +
      '</div>';
  }

  function show(view, slug) {
    var tabs = document.querySelectorAll('.tabs button');
    for (var i = 0; i < tabs.length; i++) tabs[i].setAttribute('aria-pressed', tabs[i].getAttribute('data-view') === view ? 'true' : 'false');
    $('view-board').hidden = view !== 'board';
    $('view-live').hidden = view !== 'live';
    $('view-model').hidden = view !== 'model';
    $('view-detail').hidden = view !== 'detail';
    if (view === 'board') renderBoard();
    if (view === 'live') renderLive();
    if (view === 'model') renderModel();
    if (view === 'detail') renderDetail(slug || '');
  }

  function route() {
    var h = location.hash || '#/';
    var parts = h.replace(/^#\//, '').split('/');
    if (parts[0] === 'live') show('live');
    else if (parts[0] === 'model') show('model');
    else if (parts[0] === 'row') show('detail', parts[1] || '');
    else show('board');
  }

  function fillFilters() {
    var cats = [];
    var chains = [];
    rows.forEach(function (r) {
      if (r.category && cats.indexOf(r.category) < 0) cats.push(r.category);
      r.chains.forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); });
    });
    cats.sort();
    chains.sort();
    $('category').innerHTML = '<option value="">All categories</option>' + cats.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('');
    $('chain').innerHTML = '<option value="">All chains</option>' + chains.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('');
  }

  function bind() {
    $('q').addEventListener('input', function () { state.q = this.value; renderBoard(); });
    $('category').addEventListener('change', function () { state.category = this.value; renderBoard(); });
    $('chain').addEventListener('change', function () { state.chain = this.value; renderBoard(); });
    $('watchonly').addEventListener('change', function () { state.watchOnly = this.checked; renderBoard(); });
    $('sort').addEventListener('change', function () { state.sort = this.value; renderBoard(); });
    var tabs = document.querySelectorAll('.tabs button');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].addEventListener('click', function () {
        location.hash = '#/' + (this.getAttribute('data-view') === 'board' ? '' : this.getAttribute('data-view'));
      });
    }
    window.addEventListener('hashchange', route);
  }

  /* The board carries the watchlist as DATA.watchlist; rows are marked from it. */
  $('method').textContent = 'Method: ' + equation() + ' · launch odds by the ' + model.odds.winner + ' curve · snapshot ' + DATA.asOf + ' · ' + DATA.source + '.';
  metaLine();
  renderStats();
  renderModelCard();
  renderIntegrity();
  fillFilters();
  bind();
  route();
})();
