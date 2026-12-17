---

name: canopy
description: A tracking board for an autonomous loop. Every item waiting on a human has an acuity, a waiting clock and one next action.
colors:
clinical-ground: "#f4f6f5"
panel-white: "#ffffff"
rule-line: "#dde3e0"
board-ink: "#1b2925"
strong-ink: "#0f1a17"
muted-ink: "#3d4d48"
faint-ink: "#5a6a65"
chip-wash: "#e8eeeb"
selection-wash: "#e0eeec"
track-grey: "#c9d3cf"
shell-teal: "#1f6f68"
shell-ink: "#e6f2f0"
shell-faint: "#b4d4cf"
link-teal: "#1b6660"
ok-green: "#2f7d4c"
warn-amber: "#a2590a"
err-red: "#c2352b"
acuity-critical: "#d6342c"
acuity-high: "#e08a1e"
acuity-medium: "#e3c22b"
acuity-low: "#3c9057"
acuity-none: "#c3ccc8"
rail-lamp-ok: "#8fdba6"
rail-lamp-warn: "#f6c063"
rail-lamp-err: "#ff8a7f"
typography:
figure:
fontFamily: "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
fontSize: "24px"
fontWeight: 600
lineHeight: 1.15
fontFeature: "tnum"
flow-figure:
fontFamily: "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
fontSize: "22px"
fontWeight: 600
lineHeight: 1.5
fontFeature: "tnum"
headline:
fontFamily: "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
fontSize: "22px"
fontWeight: 600
lineHeight: 1.25
letterSpacing: "-0.015em"
verdict:
fontFamily: "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
fontSize: "19px"
fontWeight: 600
lineHeight: 1.2
letterSpacing: "-0.012em"
title:
fontFamily: "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
fontSize: "14px"
fontWeight: 600
lineHeight: 1.3
body:
fontFamily: "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
fontSize: "13.5px"
fontWeight: 400
lineHeight: 1.5
fontFeature: "tnum"
label:
fontFamily: "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
fontSize: "11.5px"
fontWeight: 400
lineHeight: 1.3
mono:
fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, Liberation Mono, monospace"
fontSize: "12px"
fontWeight: 400
rounded:
none: "0px"
track: "3px"
field: "8px"
panel: "8px"
control: "6px"
pill: "999px"
spacing:
s1: "4px"
s2: "8px"
s3: "12px"
s4: "16px"
gutter: "20px"
s5: "24px"
components:
action-primary:
backgroundColor: "{colors.shell-teal}"
textColor: "{colors.panel-white}"
rounded: "{rounded.control}"
padding: "4px 13px"
action-outline:
backgroundColor: "{colors.panel-white}"
textColor: "{colors.shell-teal}"
rounded: "{rounded.control}"
padding: "4px 13px"
action-quiet:
backgroundColor: "{colors.panel-white}"
textColor: "{colors.muted-ink}"
rounded: "{rounded.control}"
padding: "4px 13px"
action-danger:
backgroundColor: "{colors.panel-white}"
textColor: "{colors.err-red}"
rounded: "{rounded.control}"
padding: "4px 13px"
board-row:
backgroundColor: "{colors.panel-white}"
textColor: "{colors.strong-ink}"
rounded: "{rounded.none}"
height: "56px"
board-row-selected:
backgroundColor: "{colors.selection-wash}"
textColor: "{colors.strong-ink}"
rounded: "{rounded.none}"
acuity-edge:
backgroundColor: "{colors.acuity-none}"
rounded: "{rounded.none}"
width: "7px"
census-cell:
backgroundColor: "{colors.panel-white}"
textColor: "{colors.strong-ink}"
typography: "{typography.figure}"
padding: "11px 14px 10px"
flow-row:
backgroundColor: "{colors.clinical-ground}"
textColor: "{colors.strong-ink}"
rounded: "{rounded.none}"
padding: "4px 8px"
height: "46px"
rail-nav:
backgroundColor: "{colors.shell-teal}"
textColor: "{colors.shell-faint}"
rounded: "{rounded.control}"
width: "62px"
filter-chip:
backgroundColor: "{colors.selection-wash}"
textColor: "{colors.strong-ink}"
rounded: "{rounded.pill}"
padding: "1px 6px 1px 9px"
answer-field:
backgroundColor: "{colors.clinical-ground}"
textColor: "{colors.board-ink}"
rounded: "{rounded.field}"
padding: "9px 11px"
---

# Design System: canopy

## Overview

**Creative North Star: "The Tracking Board"**

canopy is the board on the ward wall, not a dashboard. Everything that waits on the human is a ruled row with an acuity cell on its leading edge, a waiting clock, and the one action that resolves it. Above the board sits the census: one sentence that says whether the loop is moving or waiting on you, then one cell per number, each with a single definition and a click through to its source. Below the census, a 24-hour timeline of canopy's own record. The view it refuses is the KPI-tile dashboard and the tab-per-subsystem console.

The ground is cool and clinical: an off-white (#f4f6f5) by day beside an editor, a deep green-black (#0f1714) when the OS goes dark. A teal shell (the rail) frames the three jobs, Inbox, Status and Debug, and the same teal is the colour of acting. The density is high and calm: 13.5px system sans, tabular figures everywhere, 1px rules instead of cards, so a glance from peripheral vision reads state before text.

Colour is rationed by meaning. The acuity scale (red, orange, yellow, green, grey) marks only an item's urgency. Loop health speaks in its own ok/warn/err set. Teal means the shell, acting, and the loop's own activity. Nothing is coloured for decoration.

**Key Characteristics:**

- Dense, ruled rows; square acuity edge cells, never bars on rounded cards.
- Census line with a one-sentence verdict over every view.
- Tabular figures on the whole page; mono only for commands, ids and machine names.
- Flat: depth by ground/panel tone and 1px rules, no drop shadows.
- System font stacks only; nothing is fetched from outside the page.
- Light and dark follow the OS, with no in-page toggle.

## Colors

A cool grey-green clinical ground, one teal for shell and action, and two strictly separated signal scales: acuity for items, health for the loop. Light values are normative in the frontmatter; each token has a dark counterpart under `prefers-color-scheme: dark` (listed in parens).

### Primary

- **Shell Teal** (#1f6f68; dark #3fa79b as `--brand`, #123f3b as `--shell`): the rail's ground, the filled primary action, focus outlines, checkbox fills, the selected timeline window. In light mode `--brand`, `--accent`, `--label` and `--shell` all resolve to it.
- **Link Teal** (#1b6660; dark #7fd0c5): inline links and `.linkish` buttons.
- **Shell Ink / Shell Faint** (#e6f2f0 / #b4d4cf; dark faint #94bab4): text on the rail; the active rail item lifts to white on a 16% white wash.

### Acuity scale (item urgency only)

- **Acuity Critical** (#d6342c; dark #ef5a50): `priority:critical` items.
- **Acuity High** (#e08a1e; dark #f0a23a): high urgency.
- **Acuity Medium** (#e3c22b; dark #e8cd45): medium urgency.
- **Acuity Low** (#3c9057; dark #5cb37a): low urgency.
- **Acuity None** (#c3ccc8; dark #4a5853): no acuity assigned.

### Loop health and state

- **OK Green** (#2f7d4c; dark #5cb37a): verdict "working", merged marks, sent confirmations.
- **Warn Amber** (#a2590a; dark #f0a23a): verdict "waiting on you", amber clocks, why pills, the "Asked you" timeline mark, the hot "Needs you" flow row.
- **Err Red** (#c2352b; dark #ef6a5f): down/failing verdicts, the "needs you" figure, red clocks, error marks, the Close action.
- **Rail Lamps** (#8fdba6 / #f6c063 / #ff8a7f): the same three states, lightened to read on the teal rail (Status lamp, the ring mark, an attention count).

### Neutral

- **Clinical Ground** (#f4f6f5; dark #0f1714): page ground, group bands, answer fields, code blocks.
- **Panel White** (#ffffff; dark #141f1b): the board list, census, timeline and panels.
- **Rule Line** (#dde3e0; dark #24332e): every 1px divider; rows, cells and panels are separated by it.
- **Board Ink** (#1b2925; dark #d7e2de): body text.
- **Strong Ink** (#0f1a17; dark #eef4f1): titles and figures.
- **Muted Ink** (#3d4d48; dark #b0bfba): meta lines, census keys.
- **Faint Ink** (#5a6a65; dark #8b9b96): sub-captions, zero values, axis labels.
- **Chip Wash** (#e8eeeb; dark #1c2a26): counts and neutral pills.
- **Selection Wash** (#e0eeec; dark #16332f): selected row, active chips and filters.
- **Track Grey** (#c9d3cf; dark #2c3c37): timeline tracks (at 30%), bar tracks, scrollbars.

### Named Rules

**The Acuity-Only Rule.** Red, orange, yellow, green and grey from the acuity scale mark one thing: how urgent an item is, on its leading edge. They never decorate, never report loop health, and never colour text.

**The Two Scales Rule.** Loop health uses `--ok`, `--warn`, `--err`; item urgency uses `--ac-*`. The two sets are distinct values and stay distinct in use.

**The One Teal Rule.** Teal is the shell, the action, and the loop's own activity (timeline worker spans, Status sparks and day bars). Multi-series data in the Debug views uses the `--flow-*` ramp and `--fam-*` span families, never a second brand hue.

## Typography

**Body Font (all roles):** the system sans stack (`ui-sans-serif, system-ui, -apple-system, …`)
**Mono Font:** the system mono stack (`ui-monospace, SFMono-Regular, Menlo, …`)

**Character:** one neutral system face doing all the work, set firmly (500-600 for anything that is a title or figure) with tabular numerals across the whole page, so clocks and counts line up like a ward board.

### Hierarchy

There is no display size: the largest type on any view is a figure. The verdict sentence lives once, in the census.

- **Flow figure** (600, 22px): the count in each "Where work is" row; the row's stage name is 13.5px/600.
- **Figure** (600, 24px, 1.15): census values; a `small` suffix at 12px/400 muted ("of 10").
- **Headline** (600, 22px, 1.25, -0.015em): the selected item's title in the pane.
- **Verdict** (600, 19px, 1.2, -0.012em): the census sentence, tinted by tone.
- **Title** (500-600, 14px, 1.3): panel h2, the act block's h3.
- **Body** (400, 13.5px, 1.5): everything else; markdown bodies at 13.5px/1.65 with a 78ch measure.
- **Row clock** (600, 13.5px): the waiting clock, right-aligned, tabular.
- **Label** (400, 11.5-12.5px): census keys and subs, group headers (12px/600 in `--label`), meta lines.
- **Mono** (12px): commands, issue ids in briefs, graph and node names, span frames. `kbd` at 11px mono.

### Named Rules

**The Tabular Everywhere Rule.** `font-variant-numeric: tabular-nums` is set on `body`. Every figure on the page aligns.

**The Mono-for-Machines Rule.** Mono is for what a machine reads back: commands, ids, branch, graph and node names. Prose and labels are sans.

**The System Faces Rule.** System stacks only. No web fonts: the page makes zero external requests.

## Layout

A fixed shell: a 76px teal rail on the left, then a stack of census, truth banners, timeline, and the open view filling the rest of a 100vh grid; only the view scrolls. Inbox is a two-pane board: the list at `minmax(380px, 46%)` with a right rule, the selected item's pane beside it (22px 28px 32px padding). Status is a single scrolling column with no heading of its own: a full-width ruled "Where work is" table, then ruled sections (Merged per day, CI, Backlog age, Spend) in a two-column grid with a 40px column gap. Debug keeps its drill-downs under a pill subnav.

Spacing runs on 4/8/12/16/24 (`--s1`…`--s5`) with a 20px gutter for the census, banners, timeline and main padding. Rows are at least 56px with 8px/12px internal padding; census cells 11px 14px.

Responsive: at 1280px the census drops its optional cells to four; at 1100px the flow table drops its definition column; at 900px the board becomes list-or-pane (a Back button returns) and the Status grid goes to one column; at 760px the rail moves to a 58px bottom bar, the census becomes two columns under a full-width verdict, the timeline hides, a row's action drops under its text, and flow rows keep only stage and count; at 480px main padding tightens to 12px.

## Elevation & Depth

Flat. Depth is tonal: a ground, white (or slightly lifted dark) panels, and 1px rules. There are no drop shadows on any surface; the one overlay scrim is `rgb(7 17 10 / .6)` behind the mobile graph drawer. State is shown by wash, not lift: hover at 6-7% teal, selection in `--accent-low`.

### Named Rules

**The Ruled-Not-Lifted Rule.** Rows, cells and panels separate by 1px `--line` rules and tone. A surface never rises to show state.

## Shapes

Square where data lives, round where hands go. Board rows, census cells, flow rows, Status sections and the acuity edge cell have no radius and run edge to edge. Panels and the act block take 12px; the answer field 8px; timeline tracks and bars 3px; every button, chip and filter is a full pill (999px). Status lamps and health dots are circles.

**The Square Edge Rule.** The acuity mark is a full-height 7px cell in the row's first grid column, square, flush to the row's rules. It is never a bar inset on a rounded card.

## Components

### Actions (buttons)

Firm, 6px corners, one weight (600, 12.5px), 4px 13px padding, 1px border.

- **Primary** (`.act.pri`): teal fill, `--on-brand` text; hover darkens 15% toward black. One per row (the row's next action) and the first action in the pane.
- **Outline** (`.act`): panel fill, teal border and text; hover a 10% teal wash.
- **Quiet** (`.act.quiet`): rule-line border, muted text; for Open on GitHub, Requeue.
- **Danger** (`.act.danger`): err-tinted border, err text; Close only.
- **Pending:** `disabled` at 55% opacity with a progress cursor. A sent row dims to 55% and appends " · sent" in ok green.

### Board row (signature)

Grid `7px | 1fr | auto | auto`: acuity edge cell, the item (title clamped to one line at 500, a 12px meta line that carries a why pill only when it adds to the group header, worded in product terms such as "budget spent" or "decision", with the raw label on hover), the waiting clock (600, amber or red when it runs long), and the action. 56px minimum, a 1px bottom rule, 7% teal hover, selection wash when chosen. Groups are sticky 12px/600 teal headers on the ground tone with their count right-aligned.

### Census (signature)

A verdict cell (19px/600 sentence tinted ok/warn/err, a muted 12.5px reason) then seven buttons, each a key (11.5px muted), a figure (24px/600), and a sub (11.5px faint). Zero values drop to faint/400; a figure needing the human is err red; an amber figure is warn. Each cell carries its definition as a `title` and navigates to its source.

### Timeline

Six 19px lanes (96px label column) on 13px tracks of 30% track-grey; ticks, spans and 3px markers in health colours. Unrecorded time is a 135° hatch. Drag sets a window drawn as a 2px teal outline with a 9% teal fill.

### Rail

76px teal column: the tree-ring mark (28px, taking the health colour via rail lamps), three 62px nav items (6px corners), each a figure or lamp over an 11px label: Inbox counts what needs you, Debug counts errors in the last hour (both turn attention amber when non-zero), and Status alone carries a lamp. A footer with tick and age. Hover is an 8% white wash, current page 16% white; focus is a white 2px inset outline.

### Where work is (signature, Status)

A ruled table of buttons, one row per stage (`.flowr`, at least 46px): stage name (13.5px/600, 150px), count (22px/600, 90px), "oldest opened … ago" (12.5px muted), a 24-bin hourly-peak spark (26px, 55% teal bars that appear only once an hour has been recorded), and the stage's definition (12px faint). Rows are separated by 1px rules; hover is a 5% teal wash, and the "Needs you" row runs hot with an 8% amber wash and an amber count. Each row navigates to where that work is.

### Status section

`section.st-sec`: no card, no fill, no radius. A 1px top rule, padding 14px 0 18px, an h2 title with a faint count beside it, and a 12px faint note saying where its number comes from.

### Chips and filters

The Debug views switch by underlined tabs on one 1px rule: the chosen one takes a 2px teal underline and 500 weight, no fill. Status pills (passing, read, stopped) are 4px-corner badges; only removable filter chips stay round. Last tick lists its steps as plain text and tints only a slow or failed one. Filter disclosures are outlined buttons (6px corners) (12px muted text, rule border) with a CSS chevron; active ones take the selection wash and a 60% teal border. Removable chips are selection-wash pills with a CSS-drawn ×. Why pills are 12px/600 amber text on a 14% amber wash.

### Act block and inputs

An 8px-radius panel with a 14px/600 title, a muted line of instruction, a textarea (ground fill, 8px radius, 9px 11px padding; focus is a 2px teal outline replacing the border), then an action row with a keyboard hint right-aligned in faint 12px and `kbd` keys.

### Truth banners

Full-width rows under the census, 12.5px, tinted 9% amber or 10% red over the panel (neutral info rows plain), with a bold lead phrase. Stale or failed data is said here, plainly.

## Do's and Don'ts

### Do:

- **Do** put an item's urgency in its square 7px acuity edge cell and nowhere else.
- **Do** give every board row exactly one filled primary action; secondary actions are outline or quiet buttons.
- **Do** keep tabular figures on; right-align clocks and counts.
- **Do** separate surfaces with 1px `--line` rules and tone, and show state with a teal wash (6-7% hover, `--accent-low` selected).
- **Do** give every census number one definition (its `title`) and a path to its source.
- **Do** set Status content as ruled sections and ruled rows (a 1px top rule, no card) rather than boxed panels.
- **Do** define both light and dark values for any new token, switched by `prefers-color-scheme`.
- **Do** respect `prefers-reduced-motion`: state transitions are .15s ease-out, health colour .4s, and the sheen/breathe loops stop.

### Don't:

- **Don't** use acuity hues for loop health, decoration, text or charts; health has its own ok/warn/err values.
- **Don't** draw the acuity mark as a bar or border on a rounded card.
- **Don't** build KPI tiles or a tab per subsystem; numbers live in the census line and in ruled rows such as the Status flow table.
- **Don't** add drop shadows or lift surfaces on hover.
- **Don't** load web fonts, icon fonts, CDNs or remote images; system stacks and inline SVG only.
- **Don't** set prose or labels in mono.
