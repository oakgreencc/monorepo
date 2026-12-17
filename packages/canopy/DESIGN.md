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

<!-- impeccable:design-map -->
Name: canopy
Colors: primary: shell-teal oklch(49.3% 0.076 187); neutral: clinical-ground oklch(97.1% 0.002 165); status: ok-green oklch(52.8% 0.109 153); acuity: acuity-critical oklch(57.7% 0.200 28) (+21 more in the sidecar)
North Star: "The Tracking Board"
Rules:

- The Acuity-Only Rule. Red, orange, yellow, green and grey from the acuity scale mark one thing: how urgent an item is, on its leading edge.
- The Two Scales Rule. Loop health uses `--ok`, `--warn`, `--err`; item urgency uses `--ac-*`.
- The One Teal Rule. Teal is the shell, the action, and the loop's own activity (timeline worker spans, Status sparks and day bars).
- The Tabular Everywhere Rule. `font-variant-numeric: tabular-nums` is set on `body`.
- The Mono-for-Machines Rule. Mono is for what a machine reads back: commands, ids, branch, graph and node names.
- The System Faces Rule. System stacks only.
- The Ruled-Not-Lifted Rule. Rows, cells and panels separate by 1px `--line` rules and tone.
- The Square Edge Rule. The acuity mark is a full-height 7px cell in the row's first grid column, square, flush to the row's rules.

Don't:

- Don't use acuity hues for loop health, decoration, text or charts; health has its own ok/warn/err values.
- Don't draw the acuity mark as a bar or border on a rounded card.
- Don't build KPI tiles or a tab per subsystem; numbers live in the census line and in ruled rows such as the Status flow table.
- Don't add drop shadows or lift surfaces on hover.
- Don't load web fonts, icon fonts, CDNs or remote images; system stacks and inline SVG only.
- Don't set prose or labels in mono.

Do:

- Do put an item's urgency in its square 7px acuity edge cell and nowhere else.
- Do give every board row exactly one filled primary action; secondary actions are outline or quiet buttons.
- Do keep tabular figures on; right-align clocks and counts.
- Do separate surfaces with 1px `--line` rules and tone, and show state with a teal wash (6-7% hover, `--accent-low` selected).
- Do give every census number one definition (its `title`) and a path to its source.
- Do set Status content as ruled sections and ruled rows (a 1px top rule, no card) rather than boxed panels.
- Do define both light and dark values for any new token, switched by `prefers-color-scheme`.
- (+1 more)

Full: .impeccable/design-full.md (read a section when you need its detail)
