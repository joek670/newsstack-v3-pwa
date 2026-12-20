# News Stack V5 — Feed Design Addendum (calm feed)

**Status:** built in this repository (newsstack-v3-pwa), Dec 2026. See §10.
**Applies to:** `README-v5-spec.md` and `README-v5-addendum.md` (the 15-phase build order).
**Type:** additions only. Nothing here removes or weakens a V4 feature.
**Source:** Dynomight, "Feed readers have colossal screaming design issues", Dec 2026 —
<https://dynomight.net/feed-readers/>

---

## 0. Why this addendum exists

The essay names one tension that every feed has. A feed should:

1. show what is new;
2. not fill you with dread;
3. promote what you like and hide what you don't;
4. keep everything in a predictable place, so you can choose.

No single design gets all four. Unread counts get #1 and fail #2 and #3. Pure
algorithmic ranking gets #2 and #3 and fails #4. The essay's answer is to make good
trade-offs and to offer **several views with different trade-offs**.

News Stack V5 already follows much of this: it has more than one view (For You,
Trending, Important), ranking, cross-source clustering, and source diversity in
trend ranking. This addendum adds five requirements that close the remaining gaps,
mainly because Reddit and GitHub publish far more often than RSS sources.

## 1. Rules for this addendum

- **R-0 No regressions.** The spec's hard rule holds. Every V4 feature listed in §8
  must still pass its regression test after each requirement here lands.
- **R-1 Additive.** Each requirement is a new behaviour or a new screen. None of them
  replaces an existing sort, view or setting.
- **R-2 Defaults must be sane with zero setup.** A user who never opens a setting must
  get a calm, balanced feed. Settings exist to make it better, never to make it work.
- **R-3 Predictable over clever.** When a ranking change would move items the user
  is looking at, the move waits (see FD-1.4 and FD-4.5).
- **R-4 Tunables live in `config.js`.** Every number below is a starting default, not
  a constant. Put each one in `config.js` with a comment that says why it is that value.
- **R-5 Explainable.** Any item that is held back, capped or moved must say why on
  the per-source page (FD-4.6), using the same voice as the V4 "Why am I seeing this?"
  explanations.

## 2. Phase map

| ID | Requirement | Primary phase | Also touches |
|---|---|---|---|
| FD-1 | Calm "new" labels, no unread counts or badges | 11 UI | 10 Continuous refresh |
| FD-2 | Per-source caps in ranked views | 8 Ranking | 4 Reddit, 5 GitHub, 11 UI |
| FD-3 | Source levels | 8 Ranking | 2 Architecture (storage), 11 UI |
| FD-4 | Sources view (sources by last update, latest items each) | 11 UI | 13 Reliability (source health) |
| FD-5 | Short "Don't miss" view | 11 UI | 8 Ranking |
| FD-R | Regression coverage for all of the above | 14 Regression testing | 1 V4 audit (baseline) |

Phase gates: each FD item has acceptance criteria below. A phase that contains an FD
item does not pass its gate until those criteria pass **and** §8 still passes.

---

## FD-1. Calm "new" labels — no unread counts, no badges

**Essay basis:** "Thou shalt not have unread counts." A rising count turns a menu of
options into a list of chores.

**Phases:** 10 (state computation), 11 (rendering).

**Requirements**

- **FD-1.1** The app shows no unread count anywhere: not on tabs, views, sources,
  categories, the page title or the home screen icon. It never calls
  `navigator.setAppBadge()`.
- **FD-1.2** The V5 state labels stay: `new`, `updated`, `stale`. They render as small,
  muted, text-only labels. No red, no filled pill, no animation, no number.
- **FD-1.3** Label meaning:
  - `new` — first seen since the user's previous visit (previous app open or
    foreground). The label clears on the next visit after that, or after
    `NEW_LABEL_MAX_H` hours, whichever comes first. It does not depend on whether
    the item was opened.
  - `updated` — a cluster gained a new source or a changed headline since the previous
    visit. Same clearing rule.
  - `stale` — the item's source has not refreshed successfully within its expected
    interval (uses source health, phase 13). It is a fact about the source, not a
    nag about the item.
- **FD-1.4** When a background refresh brings new items while a list is on screen,
  the list does not reorder or grow under the user. A single quiet line appears at
  the top: "New stories — tap to show". It has no number in it.
- **FD-1.5** Read state (the read checklist) still exists. A read item gets a subtle
  dimmed style and stays in place. "Hide read" stays available and **off by default**.
- **FD-1.6** Aggregate counts that describe the archive or source health are allowed
  (for example "1,535 stories stored", the health KPIs on the Sources view). Counts
  that describe "things you have not dealt with yet" are not.

**Defaults**

| Key | Default | Why |
|---|---|---|
| `NEW_LABEL_MAX_H` | 24 | A label older than a day is no longer news. |
| `HOLD_REORDER_WHILE_VISIBLE` | true | Predictability (essay property #4). |

**Acceptance criteria**

- [ ] Search of the built app finds no unread-count UI and no `setAppBadge` call.
- [ ] With 500 unopened items in the archive, no screen shows a number that grows
      with unopened items.
- [ ] Open app → close → refresh adds items → reopen: new items show `new`; items
      from the visit before do not.
- [ ] With a list on screen, a refresh that adds items does not move any visible card;
      the "New stories — tap to show" line appears; tapping it re-renders.
- [ ] Reading an item dims it and leaves it in place; hide-read still works when on.

---

## FD-2. Per-source caps

**Essay basis:** "Thou shalt not show a flat list of all recent posts." A source that
posts constantly should not get all of your attention just because it posts constantly.

**Phases:** 8 (ranking), with source-specific notes for 4 (Reddit) and 5 (GitHub).

**Requirements**

- **FD-2.1** In the ranked views (For You, Trending, Important, Don't miss), no single
  source may hold more than `CAP_PER_SOURCE` items in any window of `CAP_WINDOW`
  consecutive items.
- **FD-2.2** A second cap applies per platform family, so many subreddits or many
  GitHub feeds together cannot flood a view: at most `CAP_PER_FAMILY` items per
  `CAP_WINDOW`. Families: `reddit`, `github`, `rss` (rss is exempt by default because it
  is many unrelated publishers).
- **FD-2.3** Caps run **after** scoring and **after** the existing `diversify()` decay
  (0.72 per repeat). The decay stays as is; the cap is a hard limit on top of it.
- **FD-2.4** A cluster counts against the source of its head story only. Corroborating
  reports folded under it do not use up other sources' slots.
- **FD-2.5** Capped items are not deleted or hidden from the archive. They stay
  reachable by search, by the per-source page (FD-4.6, with the reason
  "over this view's limit for this source"), and by the `new`/`old` chronological sorts.
- **FD-2.6** Caps do not apply to search results, the Saved list, the Sources view or
  a per-source page. Those are places where the user asked for that content.
- **FD-2.7** Pinned sources (FD-3) do not count against the cap for their pinned slots.

**Defaults**

| Key | Default | Why |
|---|---|---|
| `CAP_WINDOW` | 20 | One phone screen-and-a-bit of cards. |
| `CAP_PER_SOURCE` | 3 | 15% of a window per source keeps at least 7 sources on screen. |
| `CAP_PER_FAMILY` | `{reddit: 6, github: 4, rss: null}` | Reddit and GitHub are the high-volume families. |

**Acceptance criteria**

- [ ] Fixture: one subreddit with 50 fresh, high-scoring posts plus 40 normal items from
      20 RSS sources. Every 20-item window of For You has ≤ 3 items from that subreddit
      and ≤ 6 from Reddit overall.
- [ ] The capped posts are found by search and listed on the subreddit's source page
      with the cap reason.
- [ ] `trend` sort ordering for uncapped items matches V4 output on the same fixture
      (diversify unchanged).
- [ ] Setting `CAP_PER_SOURCE = null` restores V4 behaviour exactly.

---

## FD-3. Source levels

**Essay basis:** "Thou shalt avoid forcing thy user to make difficult/annoying choices."
Unsubscribing is the only lever most readers give you, and it is too blunt. Subscription
levels let you turn a noisy source down without cutting it off. Keep it to 3–4 options.

**Phases:** 2 (where the setting is stored), 8 (ranking effect), 11 (UI).

**Requirements**

- **FD-3.1** Every source has exactly one level. There are four:

  | Level | Plain-English label | Effect in ranked views |
  |---|---|---|
  | `pinned` | Always on top | Its newest item shows at the top of For You until read or `PIN_MAX_AGE_H` old. |
  | `normal` | Normal (default) | Ranked as V4 ranks it; fades with age by the existing recency term. |
  | `quiet` | Only big stories | Shown only when an item would rank in the top `QUIET_TOP_N` of the view before caps, or is a corroborated cluster (≥ 2 sources). |
  | `digest` | Weekly digest | Held out of ranked views; its items since the last digest appear together in one digest card once a week. |

- **FD-3.2** Removing a source stays available as a separate action. Levels are an
  extra option, not a replacement for removal.
- **FD-3.3** All levels for all sources can be seen and changed from one screen: the
  Sources view (FD-4). Changing a level takes one tap plus one choice, and the views
  reflect it on the next render without a refresh.
- **FD-3.4** Every source starts at `normal`. The app never changes a level by itself.
  (Optional later: the app may *suggest* a level, for example "You haven't opened
  anything from r/example in 30 days. Make it weekly digest?" The suggestion needs the
  user's tap to apply.)
- **FD-3.5** At most `PIN_MAX_SLOTS` pinned items show at once; extra pinned sources
  fall back to normal ranking for that render.
- **FD-3.6** The digest card shows up to `DIGEST_MAX_ITEMS` items, ranked, grouped by
  source, on `DIGEST_DAY` in the device's local time. It shows no count of items left
  out; "See all from this week" opens the per-source pages.
- **FD-3.7** Levels never hide content from search, Saved, the Sources view or the
  per-source page. The per-source page states the level and why an item is not in a view
  ("held for weekly digest", "only big stories").
- **FD-3.8** Levels are stored with the user's other local state (IndexedDB), included
  in "Export archive", and keyed by source name so they survive feed URL changes.

**Defaults**

| Key | Default | Why |
|---|---|---|
| Level for every source | `normal` | Zero-setup users get V4 behaviour plus caps. |
| `PIN_MAX_AGE_H` | 48 | A pin should not hold a week-old item on top. |
| `PIN_MAX_SLOTS` | 3 | Keeps the top of For You from becoming a second inbox. |
| `QUIET_TOP_N` | 10 | "Only when it's one of the top stories." |
| `DIGEST_DAY` | Sunday | One predictable weekly moment. |
| `DIGEST_MAX_ITEMS` | 10 | Short enough to read in one sitting. |

**Acceptance criteria**

- [ ] Each level, set on a fixture source, produces the effect in the table above.
- [ ] A `digest` source's items do not appear in For You/Trending/Important/Don't miss,
      do appear in search and on its source page with the reason, and appear in the
      digest card on the digest day.
- [ ] A `quiet` source appears in For You only for an item that would be top 10 or is
      a corroborated cluster.
- [ ] Levels survive app restart and are present in the archive export.
- [ ] With every source at `normal`, ranked views match FD-2 output exactly (levels add
      no hidden behaviour).

---

## FD-4. Sources view

**Essay basis:** the author's favourite design. Show every source, sorted by last
publication, with the last few items from each, however old or new. Clicking a source
opens all of its items. Viewed items change colour slightly but do not disappear.
It shows what is new while stopping any one source from taking over.

**Phases:** 11 (UI), 13 (reliability: it reuses and must not lose source health).

**Requirements**

- **FD-4.1** The existing Sources tab becomes the Sources view. Each source row shows:
  name, level (FD-3), last published time ("2h ago"), health status in V3/V4's exact
  vocabulary (`online`, `idle`, `throttled`, `blocked`, `delayed`, `error`, `pending`),
  and its latest `SOURCE_PREVIEW_N` items as tappable titles.
- **FD-4.2** Default sort: by last published time, newest first. Sources that have
  published nothing in `SOURCE_DORMANT_DAYS` collect at the bottom under "Quiet lately",
  still listed.
- **FD-4.3** No unread counts on rows (FD-1). A read item is dimmed and stays listed.
- **FD-4.4** Optional sort "By how much I read": three buckets (Read often / Sometimes /
  Rarely), sources alphabetical inside each bucket. This is the essay's calm phone layout.
- **FD-4.5** Bucket membership updates slowly so the list stays predictable: recompute
  at most once every `BUCKET_RECOMPUTE_DAYS` days, from the last `BUCKET_LOOKBACK_DAYS`
  days of opens, and move a source only when it crosses a bucket edge by
  `BUCKET_HYSTERESIS` (so it does not flip back and forth).
- **FD-4.6** Tapping a source name opens its per-source page: every item from that
  source, newest first, **including** items held back by caps (FD-2) or levels (FD-3),
  each with a one-line reason. This page is where the user checks that the filters can be
  trusted.
- **FD-4.7** Source health stays fully visible. The health KPIs (online, idle,
  throttled, delayed, blocked, failing) stay at the top of the view, and a failing source
  shows its real error text on its row and its page. The view works as the source-health
  check, not instead of it.
- **FD-4.8** The level control for each source is on its row and on its page (FD-3.3).
- **FD-4.9** OPML export and "Export archive" stay on this view.

**Defaults**

| Key | Default | Why |
|---|---|---|
| `SOURCE_PREVIEW_N` | 3 (allowed 3–5) | Enough to judge a source at a glance on a phone. |
| `SOURCE_DORMANT_DAYS` | 14 | Two weeks quiet is worth separating, not removing. |
| `BUCKET_RECOMPUTE_DAYS` | 7 | "Slowly update the buckets" — weekly is slow. |
| `BUCKET_LOOKBACK_DAYS` | 30 | A month of reading habits. |
| `BUCKET_HYSTERESIS` | 20% | Stops sources jumping between buckets. |

**Acceptance criteria**

- [ ] All 70+ sources are listed, sorted by last published, each with up to 3 latest items.
- [ ] A source with `error` status shows its status and error text; the KPI counts match
      the V3/V4 health board on the same data.
- [ ] Reading a preview item dims it; it stays in the row.
- [ ] "By how much I read" sort: buckets do not change between two renders on the same
      day, even after reading habits change.
- [ ] A per-source page lists capped and digest-held items with their reasons.
- [ ] OPML and archive export still work from this view.
- [ ] No horizontal overflow at 375 px.

---

## FD-5. "Don't miss" view

**Essay basis:** a secondary "Chef's Choice" view "that doesn't try to be comprehensive,
but just shows a few things the algorithm thinks the user shouldn't miss." It is one more
view with a different trade-off (6th law).

**Phases:** 11 (UI), 8 (selection logic).

**Requirements**

- **FD-5.1** Add a "Don't miss" view next to For You / Trending / Important. It shows at
  most `DONT_MISS_N` items from the last `DONT_MISS_WINDOW_H` hours.
- **FD-5.2** Selection: highest personalized score from the V5 ranker, with at most one
  item per source and per platform family limits from FD-2. Corroborated clusters
  (≥ 2 sources) get priority on ties. `digest` sources are excluded; `quiet` sources are
  eligible only as FD-3.1 allows.
- **FD-5.3** The list is finite. No pagination, no infinite scroll, no "load more".
  It ends with a plain line such as "That's the short list. Everything else is in For You."
- **FD-5.4** The view has no count badge and no "N new" label (FD-1).
- **FD-5.5** Each item keeps the V4 "Why am I seeing this?" explanation.
- **FD-5.6** The list is stable within a visit: it is computed on open and only
  recomputed on the next visit or when the user taps the FD-1.4 refresh line.
- **FD-5.7** Important stays as it is. Don't miss is a short pick, Important is the full
  importance-ranked list.

**Defaults**

| Key | Default | Why |
|---|---|---|
| `DONT_MISS_N` | 5 | "A few top items only." |
| `DONT_MISS_WINDOW_H` | 24 | One day's worth. |
| Default tab on open | unchanged from V5 spec | This addendum does not move the landing view. |

**Acceptance criteria**

- [ ] The view never shows more than 5 items and never shows two from the same source.
- [ ] It has no scroll-to-load behaviour and ends with the closing line.
- [ ] Each item has a working "Why am I seeing this?".
- [ ] For You, Trending and Important outputs are unchanged by adding this view.

---

## 8. No-regression checklist (FD-R, phase 14)

Run after each phase that contains an FD item, and in full at phase 14. Every item here
must behave as it did before this addendum.

- RSS/Atom and API ingestion; Reddit and GitHub as first-class sources.
- Dedup and cross-source clustering (`MERGE_JACCARD` 0.30 over 7 days; "N sources" tag;
  folded reports).
- Topic classification and topic-tag pivots.
- Importance / relevance / novelty / credibility scoring and personalized ranking.
- Trend detection and `trend_score`; `diversify()` decay 0.72 per repeat.
- Sorts `new`, `old`, `trend`, `corroboration`.
- For You / Trending / Important views and "Why am I seeing this?".
- Full-text search over titles, summaries and article bodies (prefix rule on last term).
- Saved list, read checklist, hide-read, mark-page-read.
- Source health with the exact status vocabulary and real error text.
- Continuous refresh with `new` / `updated` / `stale` state labels.
- 30-day retention; saved items outlive the archive.
- OPML export and JSON archive export.
- No account, no API key, no paid services.
- Mobile layout: no horizontal overflow at 375 px.

## 9. Open questions for review

1. **Unread counts as an opt-in.** The essay says people who love unread counts should
   be able to have them. This addendum offers none in V5. Keep it that way, or add a
   hidden opt-in later?
2. **Digest timing.** Weekly on Sunday, or a user-chosen day?
3. **Cap numbers.** 3 per source and 6 per Reddit in 20 are starting guesses. Tune them
   against a week of real archive data in phase 12.
4. **Don't miss as the landing view.** Leave the landing view as the V5 spec says, or try
   Don't miss first on open?

## 10. How this repository implements it

This build is the v3 PWA, which has no For You / Trending / Important views.
So the addendum maps onto it like this:

| Addendum | Here |
|---|---|
| Ranked views (For You, Trending, Important) | The **Trending** and **Most corroborated** sorts, plus Don't miss |
| FD-1 labels and refresh hold | `card()` and `softRefresh()` in `app.js` |
| FD-2 caps | `applyCaps()` in `engine.js`, after `diversify()` |
| FD-3 levels | `setLevel()` / `shapeRanked()` in `engine.js`; stored in the `meta` store, exported with the archive |
| FD-3.6 digest | `digest()` in `engine.js`; one card at the top of Stories from Sunday until dismissed |
| FD-4 Sources view | the Sources tab (`loadSources()`, `loadSourcePage()` in `app.js`) |
| FD-5 Don't miss | the Don't miss tab (`dontMiss()` in `engine.js`) |

Not built here, because this build has no such feature to attach them to:
the "Why am I seeing this?" line on Don't miss (FD-5.5), and an Important view
for FD-5.7 to leave alone. The landing view stays Stories, newest first.
