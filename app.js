/* News Stack v3 (PWA) — dashboard.
 *
 * This is v3's PAGE script. The only substantive change is that
 * `fetch('/api/...')` became a call into engine.js, because there is no server
 * on the other side of it any more. Everything below the fold — the card
 * markup, the mark handling, the tab rules, the 30s poll — is the same code.
 *
 * The additions at the end (service worker, install hint, foreground refresh,
 * extraction loop) are the parts a phone needs and a localhost server does not.
 */
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g,
  m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
// Every link in a card is a string a feed chose. esc() keeps it inside the
// attribute; it says nothing about the SCHEME, and `javascript:alert(1)` needs
// no escaping to run when the headline is clicked. A feed is not a trusted
// author — several of the allowed sources syndicate whatever a submitter typed
// — so a link is rendered only if it parses as http or https, and is dropped
// rather than guessed at otherwise.
const href = s => {
  try {
    const u = new URL(String(s == null ? '' : s), location.href);
    return (u.protocol === 'https:' || u.protocol === 'http:') ? esc(u.href) : '';
  } catch (e) { return ''; }
};
let tab = 'stories', timer = null;

// Calm feed (README-v5-feed-design-addendum.md). Defaults match config.js, so
// an older config.js without FEED_DESIGN still gets the calm behaviour.
const FDC = Object.assign({
  NEW_LABEL_MAX_H: 24, HOLD_REORDER_WHILE_VISIBLE: true, SOURCE_PREVIEW_N: 3,
  SOURCE_DORMANT_DAYS: 14, BUCKET_RECOMPUTE_DAYS: 7, BUCKET_LOOKBACK_DAYS: 30,
  BUCKET_HYSTERESIS: 0.2, DIGEST_DAY: 0,
}, (window.NEWSSTACK_CONFIG || {}).FEED_DESIGN || {});
const LEVELS = [
  ['pinned', 'Always on top'], ['normal', 'Normal'],
  ['quiet', 'Only big stories'], ['digest', 'Weekly digest'],
];

// FD-1.3: `new` means first seen since your previous visit, not "unopened".
// A visit is a stretch of use; ten minutes away starts the next one.
const VISIT_GAP_S = 600;
let prevVisit = 0;
function beginVisit(){
  const nowS = Date.now()/1000;
  const seen = Number(localStorage.getItem('seenAt') || 0);
  // First launch: nothing is "new" yet, because there was no earlier visit.
  if(!seen) localStorage.setItem('prevVisit', String(nowS));
  else if(nowS - seen > VISIT_GAP_S) localStorage.setItem('prevVisit', String(seen));
  prevVisit = Number(localStorage.getItem('prevVisit') || nowS);
  localStorage.setItem('seenAt', String(nowS));
}
function touchSeen(){
  if(document.visibilityState === 'visible') localStorage.setItem('seenAt', String(Date.now()/1000));
}
function stateLabel(s){
  const nowS = Date.now()/1000, max = FDC.NEW_LABEL_MAX_H * 3600;
  if(s.first_seen && s.first_seen > prevVisit && nowS - s.first_seen < max) return 'new';
  if(s.newest_seen && (s.related || []).length && s.newest_seen > prevVisit &&
     nowS - s.newest_seen < max) return 'updated';
  return '';
}
// `stale` is a fact about the source (FD-1.3): its feed has not refreshed on
// its own schedule. Filled from the same health data the Sources view shows.
let feedStatus = {};
async function loadFeedStatus(){
  const d = await NEWSSTACK.feeds();
  feedStatus = Object.fromEntries(d.feeds.map(f => [f.name, f.status]));
  return d;
}

// FD-1.4: the list on screen does not move under you. A refresh that brings
// new stories shows one quiet line instead; tapping it re-renders.
let renderedRefresh = -1;
function markRendered(){
  renderedRefresh = NEWSSTACK.state.refresh_count;
  $('#pending').classList.add('hide');
}

function ago(sec){
  if(!sec) return '';
  const d = Math.max(0, Date.now()/1000 - sec);
  if(d < 60) return 'just now';
  if(d < 3600) return Math.floor(d/60) + 'm ago';
  if(d < 86400) return Math.floor(d/3600) + 'h ago';
  return Math.floor(d/86400) + 'd ago';
}
function clock(sec){
  return sec ? new Date(sec*1000).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) : '—';
}
// "2h ago" answers how fresh a story is and not what day it came out, which is
// the thing you need when you come back to a saved item or widen the window.
function datestamp(sec){
  if(!sec) return '';
  const d = new Date(sec*1000), p = n => String(n).padStart(2, '0');
  return `${p(d.getMonth()+1)}/${p(d.getDate())}/${d.getFullYear()}`;
}

// v3 keeps reading state on the server so it is the same list on every device.
// Here it is in IndexedDB, so it is per-device — see README. "Hide read" was
// already local in v3 and stays local.
const hideRead = () => localStorage.getItem('hideread') === '1';

async function mark(body){
  try{ return await NEWSSTACK.mark(body); }catch(e){ return false; }
}

function card(s, opts){
  const o = opts || {};
  const label = stateLabel(s);
  const stale = ['delayed', 'error'].includes(feedStatus[s.source]);
  return `<article class="${s.read ? 'read' : ''}" data-url="${esc(s.url)}">
    <div class="row">
      <input class="tick" type="checkbox" ${s.read ? 'checked' : ''}
             aria-label="Mark as read" title="Mark as read">
      <div class="body">
        <div>
          ${s.pinned ? '<span class="tag pin">pinned</span>' : ''}
          <span class="tag">${esc(s.source)}</span>
          ${label ? `<span class="tag calm">${label}</span>` : ''}
          ${stale ? '<span class="tag calm">stale</span>' : ''}
          ${(s.topics || []).map(t =>
            `<span class="tag topic" data-topic="${esc(t)}">${esc(t)}</span>`).join('')}
          ${s.corroboration > 1 ? `<span class="tag corr">${s.corroboration} sources</span>` : ''}
          ${s.trend >= 12 ? '<span class="tag hot">trending</span>' : ''}
          <span class="tag">${esc(ago(s.published_ts))}</span>
          ${s.published_ts ? `<span class="tag">${esc(datestamp(s.published_ts))}</span>` : ''}
          ${o.savedAt ? `<span class="tag">saved ${esc(ago(s.saved_ts))}</span>` : ''}
          ${o.archived === false ? '<span class="tag warn">no longer in the archive</span>' : ''}
          ${o.why ? `<span class="tag why">${esc(o.why)}</span>` : ''}
        </div>
        <h2>${href(s.url)
          ? `<a href="${href(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a>`
          : esc(s.title)}</h2>
        ${s.summary ? `<p class="sum">${esc(s.summary.slice(0,320))}${s.summary.length > 320 ? '…' : ''}</p>` : ''}
        ${(s.related || []).length ? `<details class="rel"><summary>Also reported by ${s.related.length} other ${s.related.length === 1 ? 'source' : 'sources'}</summary>
          ${s.related.filter(r => href(r.url)).map(r => `<a href="${href(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.source)} — ${esc(r.title)}</a>`).join('')}
        </details>` : ''}
      </div>
      <button class="save ${s.saved ? 'on' : ''}" title="${s.saved ? 'Remove from Saved' : 'Save for later'}"
              aria-label="Save for later">${s.saved ? '★' : '☆'}</button>
    </div>
  </article>`;
}

function wireTopics(root){
  // Clicking a topic pivots to everything sharing it, which is how related
  // stories link to each other across the feed that happened to carry them.
  root.querySelectorAll('.topic').forEach(el => {
    el.onclick = () => { $('#cat').value = el.dataset.topic; setTab('stories'); };
  });
}

async function loadStories(){
  await loadFeedStatus();
  const d = await NEWSSTACK.stories({
    query: $('#q').value.trim() || null,
    category: $('#cat').value || null,
    hours: $('#win').value ? Number($('#win').value) : null,
    sort: $('#sort').value,
    limit: 200,
  });
  const st = await NEWSSTACK.stats();
  const shown = hideRead() ? d.items.filter(s => !s.read) : d.items;
  const readCount = d.items.length - d.items.filter(s => !s.read).length;
  const dg = $('#q').value.trim() ? '' : await digestCard();
  $('#stories').innerHTML = dg + (shown.length ? shown.map(s => card(s)).join('')
    : `<article><p class="sum">${d.items.length
        ? 'Every story in this filter is already read.'
        : 'No stories match this filter yet.'}</p></article>`);
  wireTopics($('#stories'));
  const done = $('#digestdone');
  if(done) done.onclick = () => {
    localStorage.setItem('digestDone', String(Date.now()/1000));
    done.closest('article').remove();
  };
  markRendered();
  $('#bar').innerHTML = `<span>${shown.length} clusters shown</span>
    ${readCount ? `<span>${readCount} read${hideRead() ? ' (hidden)' : ''}</span>` : ''}
    ${d.widened ? '<span class="warn">no matches in this window — showing all time</span>' : ''}
    <span>${st.stories} stories stored</span>
    <span>updated ${st.state.last_refresh ? esc(ago(st.state.last_refresh)) : 'first refresh running…'}</span>`;
}

// FD-3.6: once a week, everything from "Weekly digest" sources in one card.
function lastDigestStart(){
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() - FDC.DIGEST_DAY + 7) % 7));
  return d.getTime()/1000;
}
async function digestCard(){
  const start = lastDigestStart();
  if(Number(localStorage.getItem('digestDone') || 0) >= start) return '';
  const dg = await NEWSSTACK.digest(start - 7 * 86400);
  if(!dg.count) return '';
  return `<article class="digest"><details open><summary>Your weekly digest</summary>
    ${dg.groups.map(g => `<h4>${esc(g.source)}</h4>` + g.items.map(s => href(s.url)
      ? `<a href="${href(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a>`
      : `<span>${esc(s.title)}</span>`).join('')).join('')}
    <button id="digestdone">Done for this week</button></details></article>`;
}

// FD-5: a short, finite list. No paging, no count, an end you can reach.
async function loadDontMiss(){
  await loadFeedStatus();
  const d = await NEWSSTACK.dontMiss();
  const host = $('#dontmiss');
  host.innerHTML = (d.items.length ? d.items.map(s => card(s)).join('')
    : '<article><p class="sum">Nothing stands out yet. Check back after the next refresh.</p></article>')
    + '<p class="end">That\'s the short list. Everything else is in Stories.</p>';
  wireTopics(host);
  $('#bar').innerHTML = `<span>The best of the last ${d.window_h} hours, one story per source</span>`;
  markRendered();
}

async function loadSaved(){
  const d = await NEWSSTACK.saved(500);
  // Hide read deliberately does not apply here. Opening a story marks it read,
  // so filtering this list would empty the bookmarks of everything you have
  // actually looked at, which is the opposite of what saving one is for. A read
  // bookmark is dimmed and stays put; only ★ removes it.
  const read = d.items.filter(s => s.read).length;
  $('#saved').innerHTML = d.items.length
    ? d.items.map(s => card(Object.assign({saved:true, corroboration:1, trend:0}, s),
                            {savedAt:true, archived:s.in_archive})).join('')
    : '<article><p class="sum">Nothing saved yet. Tap ☆ on a story to keep it here'
      + ' — saved stories stay even after they age out of the archive.</p></article>';
  wireTopics($('#saved'));
  $('#bar').innerHTML = `<span>${d.items.length} saved</span>
    ${read ? `<span>${read} already read</span>` : ''}`;
}

// FD-4: the Sources view. Every source, newest publisher first, with its
// latest few stories and its health. It is also where levels are set.
let srcPage = null;
const levelSelect = (name, level) => `<select class="lvl" data-src="${esc(name)}"
  aria-label="Level for ${esc(name)}">${LEVELS.map(([v, label]) =>
    `<option value="${v}"${v === level ? ' selected' : ''}>${label}</option>`).join('')}</select>`;

// FD-4.5: buckets by how much you read a source. Recomputed at most weekly,
// and a source only moves once it is clearly past an edge, so the list you
// learned stays where it was.
const OFTEN = 5, SOMETIMES = 1;
const RANK = {rarely: 0, some: 1, often: 2};
function bucketFor(c, prev){
  const raw = c >= OFTEN ? 'often' : c >= SOMETIMES ? 'some' : 'rarely';
  if(!prev || prev === raw) return raw;
  const h = FDC.BUCKET_HYSTERESIS;
  if(RANK[raw] > RANK[prev]){
    const edge = raw === 'often' ? OFTEN : SOMETIMES;
    return c >= edge * (1 + h) ? raw : prev;
  }
  const edge = prev === 'often' ? OFTEN : SOMETIMES;
  return c < edge * (1 - h) ? raw : prev;
}
async function readBuckets(names){
  let st = null;
  try{ st = JSON.parse(localStorage.getItem('readBuckets') || 'null'); }catch(e){ st = null; }
  const nowS = Date.now()/1000;
  const fresh = st && st.map && nowS - st.at <= FDC.BUCKET_RECOMPUTE_DAYS * 86400;
  const missing = names.filter(n => !(st && st.map && n in st.map));
  if(fresh && !missing.length) return st.map;
  const counts = await NEWSSTACK.readCounts(FDC.BUCKET_LOOKBACK_DAYS);
  if(fresh){
    // A source added mid-week gets a bucket now; the others wait their week.
    for(const n of missing) st.map[n] = bucketFor(counts[n] || 0, null);
  } else {
    const prev = (st && st.map) || {};
    const map = {};
    for(const n of names) map[n] = bucketFor(counts[n] || 0, prev[n]);
    st = {at: nowS, map};
  }
  localStorage.setItem('readBuckets', JSON.stringify(st));
  return st.map;
}

function srcRow(f, ov, level){
  const items = (ov && ov.items) || [];
  return `<div class="src">
    <div class="head">
      <button class="name" data-open="${esc(f.name)}">${esc(f.name)}</button>
      <span class="tag">${esc(f.category)}</span>
      ${levelSelect(f.name, level)}
    </div>
    <div class="meta"><span class="dot ${esc(f.status)}"></span>${esc(f.status)}
      · published ${ov && ov.last_ts ? esc(ago(ov.last_ts)) : 'nothing stored'}
      · last ok ${f.last_ok ? esc(ago(f.last_ok)) : '—'} · ${f.items} items</div>
    ${f.error ? `<div class="err">${esc(f.error)}</div>` : ''}
    ${items.filter(it => href(it.url)).map(it =>
      `<a class="prev${it.read ? ' read' : ''}" href="${href(it.url)}" data-url="${esc(it.url)}"
          target="_blank" rel="noopener noreferrer">${esc(it.title)}<span>${esc(ago(it.published_ts))}</span></a>`).join('')}
  </div>`;
}

async function loadSources(){
  if(srcPage) return loadSourcePage(srcPage);
  const d = await NEWSSTACK.feeds();
  feedStatus = Object.fromEntries(d.feeds.map(f => [f.name, f.status]));
  const s = d.stats;
  const counts = {online:0, idle:0, delayed:0, throttled:0, blocked:0,
                  error:0, pending:0, unknown:0};
  d.feeds.forEach(f => counts[f.status] = (counts[f.status] || 0) + 1);
  const ov = await NEWSSTACK.sourcesOverview(Math.min(5, Math.max(3, FDC.SOURCE_PREVIEW_N)));
  const lv = await NEWSSTACK.levels();
  const order = localStorage.getItem('srcsort') === 'reading' ? 'reading' : 'recent';
  const last = f => (ov[f.name] && ov[f.name].last_ts) || 0;
  const row = f => srcRow(f, ov[f.name], lv[f.name] || 'normal');
  let body = '';
  if(order === 'reading'){
    const buckets = await readBuckets(d.feeds.map(f => f.name));
    const byName = (a, b) => a.name.localeCompare(b.name);
    for(const [key, title] of [['often', 'Read often'], ['some', 'Sometimes'], ['rarely', 'Rarely']]){
      const list = d.feeds.filter(f => (buckets[f.name] || 'rarely') === key).sort(byName);
      if(list.length) body += `<h3 class="sec">${title}</h3>` + list.map(row).join('');
    }
  } else {
    const cutoff = Date.now()/1000 - FDC.SOURCE_DORMANT_DAYS * 86400;
    const sorted = d.feeds.slice().sort((a, b) => last(b) - last(a) || a.name.localeCompare(b.name));
    const active = sorted.filter(f => last(f) > cutoff);
    const quiet = sorted.filter(f => last(f) <= cutoff);
    body = active.map(row).join('') +
      (quiet.length ? '<h3 class="sec">Quiet lately</h3>' + quiet.map(row).join('') : '');
  }
  $('#sources').innerHTML = `
    <div class="grid">
      <div class="kpi"><b>${counts.online}</b><span>Online</span></div>
      <div class="kpi"><b>${counts.idle}</b><span>Idle</span></div>
      <div class="kpi"><b>${counts.throttled}</b><span>Throttled</span></div>
      <div class="kpi"><b>${counts.delayed}</b><span>Delayed</span></div>
      <div class="kpi"><b>${counts.blocked}</b><span>Blocked</span></div>
      <div class="kpi"><b>${counts.error}</b><span>Failing</span></div>
      <div class="kpi"><b>${s.stories}</b><span>Stories</span></div>
      <div class="kpi"><b>${s.corroborated_clusters}</b><span>Corroborated</span></div>
      <div class="kpi"><b>${s.state.last_duration}s</b><span>Cycle time</span></div>
    </div>
    <div class="srcbar">
      <select id="srcsort" aria-label="Order sources">
        <option value="recent"${order === 'recent' ? ' selected' : ''}>Latest update first</option>
        <option value="reading"${order === 'reading' ? ' selected' : ''}>By how much I read</option>
      </select>
    </div>
    ${body}
    <p class="sum"><b>Levels</b> — <b>Always on top</b> keeps a source's newest unread
    story above Trending for two days. <b>Only big stories</b> shows it in Trending only
    when it ranks in the top 10 or other sources report it too. <b>Weekly digest</b>
    keeps it out of Trending and gathers its week into one card on Sunday. Nothing is
    hidden from search, from the newest-first list, or from the source's own page.</p>
    <p class="sum"><b>Idle</b> — the feed answered correctly but published nothing
    (arXiv does this at weekends). <b>Throttled</b> — the source returned 429; stored
    stories are still current, Reddit is polled a few subreddits per cycle for this
    reason. <b>Blocked</b> — the server answered but sent no feed, which is bot
    mitigation rather than a bug at this end. <b>Delayed</b> — no successful fetch
    for three of that feed's own cycles.
    <a href="#" id="opml" style="color:var(--accent)">Export OPML</a> ·
    <a href="#" id="dump" style="color:var(--accent)">Export archive</a></p>`;
  $('#srcsort').onchange = ev => { localStorage.setItem('srcsort', ev.target.value); loadSources(); };
  $('#opml').onclick = ev => { ev.preventDefault(); download('newsstack.opml', NEWSSTACK.opml(), 'text/xml'); };
  $('#dump').onclick = async ev => {
    ev.preventDefault();
    const data = await NEWSSTACK.exportAll();
    download('newsstack-archive.json', JSON.stringify(data), 'application/json');
  };
  const healthy = counts.online + counts.idle;
  $('#sub').textContent = `${healthy}/${d.feeds.length} sources healthy`;
}

// FD-4.6: one source's page. Every stored story, including the ones that
// levels or caps keep out of Trending, each saying why. This is where you
// check that the filters can be trusted.
async function loadSourcePage(name){
  await loadFeedStatus();
  const d = await NEWSSTACK.sourceStories(name, 200);
  const lv = await NEWSSTACK.levels();
  const hours = $('#win').value ? Number($('#win').value) : null;
  const ranked = await NEWSSTACK.stories({sort: 'trend', hours, limit: 1});
  const why = new Map(ranked.held.filter(h => h.source === name).map(h => [h.url, h.reason]));
  const win = hours ? `last ${hours < 48 ? hours + ' hours' : hours / 24 + ' days'}` : 'any time';
  $('#sources').innerHTML = `
    <div class="srcbar">
      <button id="srcback">← All sources</button>
      <b>${esc(name)}</b>
      ${levelSelect(name, lv[name] || 'normal')}
    </div>
    <p class="sum">Every stored story from this source, newest first. A story that
    Trending (${esc(win)}) leaves out says why.</p>
    ${d.items.length ? d.items.map(s => card(s, {why: why.has(s.url) ? 'not in Trending: ' + why.get(s.url) : ''})).join('')
      : '<article><p class="sum">Nothing stored from this source yet.</p></article>'}`;
  wireTopics($('#sources'));
  $('#srcback').onclick = () => { srcPage = null; loadSources(); window.scrollTo(0, 0); };
}

function download(name, text, type){
  const url = URL.createObjectURL(new Blob([text], {type}));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function updateSub(){
  const d = await NEWSSTACK.feeds();
  // idle and throttled are expected states and recover on their own.
  // blocked means you are silently not receiving that source, so it counts.
  const bad = d.feeds.filter(f => ['error', 'delayed', 'blocked'].includes(f.status)).length;
  const late = d.feeds.filter(f => f.status === 'delayed');
  // Every feed going delayed at once is one gap - the host slept, or the
  // network dropped - not dozens of broken sources. Say which it is.
  if (late.length > d.feeds.length / 2) {
    const newest = Math.max(...late.map(f => f.last_ok || 0));
    const mins = Math.round((Date.now() / 1000 - newest) / 60);
    $('#sub').textContent = `catching up after a ${mins} min gap`;
  } else {
    $('#sub').textContent = bad ? `${bad} source${bad === 1 ? '' : 's'} need attention`
                                : 'all sources healthy';
  }
}

async function refreshView(){
  try{
    if(tab === 'stories'){ await loadStories(); }
    else if(tab === 'dontmiss'){ await loadDontMiss(); }
    else if(tab === 'saved'){ await loadSaved(); }
    else { await loadSources(); }
    if(tab === 'stories' || tab === 'dontmiss') await updateSub();
  }catch(e){ $('#sub').textContent = 'connection lost'; }
}

/**
 * What the timers, the refresh cycle and article extraction call. A list you
 * are reading is not re-rendered under you (FD-1.4): if a refresh brought new
 * stories, one quiet line offers them. Anything you do yourself — a tab, a
 * filter, "Refresh now", that line — still renders straight away.
 */
async function softRefresh(){
  try{
    if((tab === 'stories' || tab === 'dontmiss') && FDC.HOLD_REORDER_WHILE_VISIBLE !== false &&
       $('#' + tab).querySelector('article[data-url]')){
      if(NEWSSTACK.state.refresh_count !== renderedRefresh) $('#pending').classList.remove('hide');
      await updateSub();
      return;
    }
    // A source page, or a level menu you are using, is not pulled away either.
    if(tab === 'sources' && (srcPage || $('#sources').contains(document.activeElement))) return;
  }catch(e){ $('#sub').textContent = 'connection lost'; return; }
  return refreshView();
}

function setTab(name){
  tab = name;
  if(name === 'sources') srcPage = null;
  $('#pending').classList.add('hide');
  ['stories', 'dontmiss', 'saved', 'sources'].forEach(t => {
    $('#tab-' + t).classList.toggle('on', name === t);
    $('#' + t).classList.toggle('hide', name !== t);
  });
  $('#bar').classList.toggle('hide', name === 'sources');
  $('#acts').classList.toggle('hide', name === 'sources');
  // Hide read applies to the story list only, so do not offer it where it has
  // no effect.
  $('#hideread').classList.toggle('hide', name !== 'stories');
  $('#markpage').textContent = name === 'saved' ? 'Mark saved read' : 'Mark page read';
  refreshView();
}

function dropCard(art){
  const host = art.parentElement;
  art.remove();
  // Taking the last card out would otherwise leave a blank panel with nothing
  // saying why it is empty, so re-render to get the empty state and the counts.
  if(!host.querySelector('article[data-url]')) refreshView();
}

// One delegated listener per container rather than handlers rebound on every
// render: the list is replaced wholesale on every render.
function wireMarks(root){
  root.addEventListener('click', ev => {
    // A preview line on the Sources view: opening it is reading it, and the
    // line dims but stays where it was (FD-4.3).
    const prev = ev.target.closest('a.prev');
    if(prev){
      if(!prev.classList.contains('read')){
        prev.classList.add('read');
        mark({url: prev.dataset.url, read: true});
      }
      return;
    }
    const open = ev.target.closest('button[data-open]');
    if(open){
      srcPage = open.dataset.open;
      loadSourcePage(srcPage).then(() => window.scrollTo(0, 0));
      return;
    }
    const art = ev.target.closest('article[data-url]');
    if(!art) return;
    const url = art.dataset.url;
    if(ev.target.classList.contains('tick')){
      const on = ev.target.checked;
      art.classList.toggle('read', on);
      mark({url, read: on}).then(ok => { if(!ok) refreshView(); });
      // Never thin the Saved tab: a bookmark leaves it only when unsaved.
      if(on && hideRead() && tab !== 'saved') dropCard(art);
      return;
    }
    if(ev.target.classList.contains('save')){
      const on = !ev.target.classList.contains('on');
      ev.target.classList.toggle('on', on);
      ev.target.textContent = on ? '★' : '☆';
      ev.target.title = on ? 'Remove from Saved' : 'Save for later';
      mark({url, saved: on}).then(ok => { if(!ok) refreshView(); });
      if(!on && tab === 'saved') dropCard(art);
      return;
    }
    // Opening the story is the strongest signal that it has been read, and
    // ticking it by hand afterwards is friction nobody keeps up.
    if(ev.target.closest('h2 a') && !art.classList.contains('read')){
      art.classList.add('read');
      const t = art.querySelector('.tick');
      if(t) t.checked = true;
      mark({url, read: true});
    }
  });
}
wireMarks($('#stories'));
wireMarks($('#dontmiss'));
wireMarks($('#saved'));
wireMarks($('#sources'));
// FD-3.3: a level changes with one tap and one choice, from the Sources view
// or a source's page, and every view follows on its next render.
$('#sources').addEventListener('change', async ev => {
  const sel = ev.target.closest('select.lvl');
  if(!sel) return;
  sel.disabled = true;
  try{ await NEWSSTACK.setLevel(sel.dataset.src, sel.value); }
  finally { sel.disabled = false; }
  renderedRefresh = -1;
  if(srcPage) await loadSourcePage(srcPage);
});
$('#pending').onclick = () => refreshView();

$('#hideread').classList.toggle('on', hideRead());
$('#hideread').onclick = () => {
  localStorage.setItem('hideread', hideRead() ? '0' : '1');
  $('#hideread').classList.toggle('on', hideRead());
  refreshView();
};
$('#markpage').onclick = async () => {
  const b = $('#markpage');
  const urls = [...document.querySelectorAll(
    ({saved: '#saved', dontmiss: '#dontmiss'}[tab] || '#stories') + ' article[data-url]')]
    .filter(a => !a.classList.contains('read'))
    .map(a => a.dataset.url);
  if(!urls.length) return;
  b.disabled = true;
  // MARK_URLS_MAX is 500 and a page is at most 200, so one call.
  await mark({urls, read: true});
  b.disabled = false;
  refreshView();
};

$('#tab-stories').onclick = () => setTab('stories');
$('#tab-dontmiss').onclick = () => setTab('dontmiss');
$('#tab-saved').onclick = () => setTab('saved');
$('#tab-sources').onclick = () => setTab('sources');
$('#sort').onchange = () => {
  // "Oldest first" inside the default 24h window means the oldest story of
  // today, which is not what anyone picking it wants. Open the window once,
  // on the switch, and leave it under manual control after that.
  if($('#sort').value === 'old' && $('#win').value) $('#win').value = '';
  refreshView();
};
$('#cat').onchange = refreshView;
$('#win').onchange = refreshView;
$('#q').oninput = () => { clearTimeout(timer); timer = setTimeout(refreshView, 250); };
$('#force').onclick = async () => {
  const b = $('#force'); b.disabled = true; b.textContent = 'Refreshing…';
  try{ await NEWSSTACK.refresh(); }
  finally { b.disabled = false; b.textContent = 'Refresh now'; refreshView(); }
};

// --------------------------------------------------------------------------
// Phone-specific wiring. None of this exists in v3.
// --------------------------------------------------------------------------

/** v3 runs a refresh thread forever. A PWA only runs while it is on screen. */
let lastCycle = 0;
async function maybeCycle(force){
  if(NEWSSTACK.state.running) return;
  const due = Date.now()/1000 - lastCycle > NEWSSTACK_CONFIG.REFRESH_SECONDS;
  if(!force && !due) return;
  lastCycle = Date.now()/1000;
  $('#sub').textContent = 'refreshing…';
  await NEWSSTACK.refresh();
  await softRefresh();
}

/** Extraction runs between cycles, as v3's content_loop does. */
async function contentTick(){
  try{ if(await NEWSSTACK.contentBatch()) softRefresh(); }
  catch(e){ /* an extraction failure costs an article, not the app */ }
}

function setupNotice(){
  if(NEWSSTACK_CONFIG.PROXY_BASE) return false;
  $('#setup').classList.remove('hide');
  $('#setup').innerHTML = `<b>One step left.</b> Every source will report
    <i>blocked</i> until you deploy the proxy and set <code>PROXY_BASE</code> in
    <code>config.js</code>. A browser cannot read a feed that sends no CORS
    header, and almost none of these do — this is not a bug you can configure
    around. See <b>DEPLOY.md</b>.`;
  return true;
}

/** Safari has no beforeinstallprompt; the only install path is the Share menu. */
function installHint(){
  const standalone = window.navigator.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if(standalone || !ios || localStorage.getItem('installhint') === 'off') return;
  $('#install').classList.remove('hide');
  $('#install').innerHTML = `<b>Add to Home Screen.</b> Tap the Share button,
    then <b>Add to Home Screen</b>. It opens full screen after that and keeps
    its own archive. <button id="hintoff">Got it</button>`;
  $('#hintoff').onclick = () => {
    localStorage.setItem('installhint', 'off');
    $('#install').classList.add('hide');
  };
}

async function boot(){
  await NEWSSTACK.ready();
  beginVisit();
  const blocked = setupNotice();
  installHint();

  const s = await NEWSSTACK.stats();
  $('#cat').insertAdjacentHTML('beforeend',
    Object.keys(s.by_category).sort().map(c => `<option>${esc(c)}</option>`).join(''));
  await refreshView();

  if(!blocked){
    // An empty archive means this is the first run: fetch before the timer.
    await maybeCycle(s.stories === 0);
    setInterval(maybeCycle, 30000);
    setInterval(contentTick, NEWSSTACK_CONFIG.CONTENT_INTERVAL * 1000);
    // iOS suspends timers the moment the app leaves the screen, so coming back
    // is the only reliable moment to catch up.
    document.addEventListener('visibilitychange', () => {
      if(document.visibilityState === 'visible') maybeCycle();
    });
  }
  // A return after a break starts a new visit, which is what `new` is measured
  // from; while the app is on screen the visit is kept alive.
  document.addEventListener('visibilitychange', () => {
    if(document.visibilityState === 'visible') beginVisit();
    else localStorage.setItem('seenAt', String(Date.now()/1000));
  });
  setInterval(touchSeen, 30000);
  setInterval(softRefresh, 30000);
}

if('serviceWorker' in navigator){
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
boot();
