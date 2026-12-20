// News Stack v3 (PWA) — configuration
//
// This file is the browser's equivalent of v3's environment variables. The
// defaults below are the same numbers app.py ships with, except where a phone
// cannot honour them; those are marked.
//
// PROXY_BASE is the ONLY thing you must change after deploying worker.js.
// Paste the URL Cloudflare gives you, no trailing slash. Example:
//   https://newsstack-v3.yourname.workers.dev
//
// Left empty, the app still starts and every feed reports `blocked`: browsers
// refuse cross-origin reads of feeds that send no CORS header, which is most
// of them. There is no client-only way around that.
//
// One exception: served from localhost, an empty PROXY_BASE means "same
// origin", so `python dev-proxy.py` works with no configuration at all. That
// only helps on the machine running it — a phone on cellular cannot reach your
// laptop, which is the whole reason worker.js exists.
//
// Redeploy the worker with `npx wrangler deploy`; the URL below only changes if
// the `name` in wrangler.toml does.
window.NEWSSTACK_CONFIG = {
  PROXY_BASE: (location.hostname === "localhost" || location.hostname === "127.0.0.1")
    ? location.origin
    : "https://newsstack-v3-proxy.jkileleman1.workers.dev",

  // v3: REFRESH_SECONDS=300. Same here, but a PWA only runs while it is on
  // screen — see README, "What a phone cannot do".
  REFRESH_SECONDS: 300,

  // v3: RETAIN_DAYS=30.
  RETAIN_DAYS: 30,

  // v3: FETCH_WORKERS=8. Kept: these are requests to your worker, not to 8
  // different origins, and Safari caps concurrent connections per host anyway.
  FETCH_WORKERS: 8,

  // v3: FETCH_TIMEOUT=25.
  FETCH_TIMEOUT: 25,

  // Article body extraction. v3: CONTENT_EXTRACT=1, CONTENT_BATCH=40,
  // CONTENT_WORKERS=4. The batch is smaller here because the phone pays for
  // every byte on cellular and the worker does the HTML reduction anyway.
  CONTENT_EXTRACT: true,
  CONTENT_BATCH: 12,
  CONTENT_WORKERS: 3,
  CONTENT_INTERVAL: 60,
  CONTENT_MAX_CHARS: 20000,
  CONTENT_MIN_CHARS: 400,

  // v3: RETRY_ERROR_AFTER / RETRY_BLOCKED_AFTER.
  RETRY_ERROR_AFTER: 3600,
  RETRY_ERROR_MAX: 3,
  RETRY_BLOCKED_AFTER: 86400,
  RETRY_BLOCKED_MAX: 2,

  // Calm feed — README-v5-feed-design-addendum.md. These are starting values,
  // to be tuned against a week of real reading. Setting CAP_PER_SOURCE to null
  // and every CAP_PER_FAMILY entry to null gives back v3's ranking exactly.
  FEED_DESIGN: {
    // FD-2. One phone screen-and-a-bit is about 20 cards. 3 per source keeps
    // at least seven sources in every such stretch; Reddit and GitHub are the
    // families that publish fastest, so they get a shared limit on top.
    CAP_WINDOW: 20,
    CAP_PER_SOURCE: 3,
    CAP_PER_FAMILY: { reddit: 6, github: 4, rss: null },
    // FD-3. A pin should not hold a two-day-old story on top, and three pins
    // is the most before the top of the list turns into a second inbox.
    PIN_MAX_AGE_H: 48,
    PIN_MAX_SLOTS: 3,
    // "Only big stories": shown when it would rank in the top 10 anyway, or
    // when more than one source is reporting it.
    QUIET_TOP_N: 10,
    // Weekly digest day, 0 = Sunday, in the phone's own time zone.
    DIGEST_DAY: 0,
    DIGEST_MAX_ITEMS: 10,
    // FD-1. A `new` label older than a day is no longer news.
    NEW_LABEL_MAX_H: 24,
    // FD-1.4. Do not reorder a list you are reading; offer it instead.
    HOLD_REORDER_WHILE_VISIBLE: true,
    // FD-4. Latest items shown per source (3 to 5), and how long quiet before
    // a source moves to "Quiet lately".
    SOURCE_PREVIEW_N: 3,
    SOURCE_DORMANT_DAYS: 14,
    // FD-4.5. Read buckets change at most weekly, from a month of reading, and
    // a source moves only once it is 20% past a bucket edge.
    BUCKET_RECOMPUTE_DAYS: 7,
    BUCKET_LOOKBACK_DAYS: 30,
    BUCKET_HYSTERESIS: 0.2,
    // FD-5. "A few top items only."
    DONT_MISS_N: 5,
    DONT_MISS_WINDOW_H: 24,
  },
};
