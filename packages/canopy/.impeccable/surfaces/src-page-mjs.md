---

version: 1
slug: "src-page-mjs"
primary_target: "src/page.mjs"
related_targets: []
---

# canopy page — surface brief

Scope: the whole canopy page (packages/canopy/src/page.mjs and the routes it calls). Mode: Operate.
Audience: solo maintainer, canopy in a browser tab beside their editor, glanced at between tasks; later, strangers running the oakgreen stack.
Jobs (equal): 1. inbox of decisions/tasks needing the human, each resolvable in place (actions via graft POST). 2. status: throughput and state of agent work, CI, backlog, worth showing a peer. 3. debugging: when something went off the rails, where and why.
Constraints: zero deps, one self-contained page, loopback only, light+dark by OS. Every number has one stated definition and its source/freshness. No full-DOM rebuilds per poll; no background prefetch storms.
Layout: Timeline spine + side rail (surface roll seed:a4ba8681f5676565, user steer "Timeline spine, but the vertical rail"). Build path: code-led; no image generation.

## Direction contract

THESIS: canopy is a tracking board: every item waiting on a human has an acuity, a waiting clock and one next action. Refuses the KPI-tile dashboard and the tab-per-subsystem console.
OWN-WORLD: cool off-white ground (#f4f6f5) / deep green-black (#0f1714) in dark; teal shell ink (#1f6f68); acuity scale red #d6342c, orange #e08a1e, yellow #e3c22b, green #3c9057, grey for none; dense ruled rows, tabular figures everywhere, system sans, mono only for commands and ids; a full-height acuity edge cell in each row (a square cell, not a bar on a rounded box).
STORY: the visitor sees in one glance whether the loop is moving or waiting on them, takes the oldest/most acute item, acts on it in place, and when numbers look wrong, follows any number to its source.
FIRST VIEWPORT: top census line (needs-you, working now/slots, ready, parked, awaiting release, CI) with the one-sentence loop verdict; below, the board: rows sorted acuity then wait, each with its waiting clock and primary action button; selected item's chart on the right.
FORM: Tracking Board, grounded candidate 4 of 7, seed:53ccb933e65d5264. Raise from Andon Board: when the loop idles because work waits on the human, the census says so in one sentence.
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
