// @ts-check
import { decidePart, decideStatus } from './decide.mjs'
import { facetsOf, groupOf, inboxGroups, inboxItems, inboxStats, priorityRank, viewOf } from './inbox.mjs'
import { autoApproved, flameFrames, flameTree } from './flame.mjs'
import { markdown } from './markdown.mjs'
import { layoutGraph } from './graph-layout.mjs'
import { liveModel } from './live.mjs'
import * as format from './format.mjs'
import * as healthView from './health-view.mjs'
import * as queueView from './queue-view.mjs'
import * as inboxView from './inbox-view.mjs'
import * as intakeView from './intake-view.mjs'
import * as tracesView from './traces-view.mjs'
import * as graphsView from './graphs-view.mjs'
import * as boardView from './board-view.mjs'
import * as censusView from './census.mjs'

/**
 * The page's pure parts, inlined into its script: the tested functions by their source (`String(fn)`), and the
 * view modules' constants as JSON. Each view module's functions use nothing but their arguments and each other.
 */
const VIEWS = [format, healthView, queueView, inboxView, intakeView, tracesView, graphsView, boardView, censusView]
export const INLINED = [
  ...[
    inboxItems,
    decideStatus,
    decidePart,
    priorityRank,
    groupOf,
    inboxGroups,
    facetsOf,
    viewOf,
    inboxStats,
    markdown,
    autoApproved,
    flameTree,
    flameFrames,
    layoutGraph,
    liveModel,
  ].map(String),
  ...VIEWS.flatMap((m) =>
    Object.entries(m).map(([k, v]) => (typeof v === 'function' ? String(v) : 'const ' + k + ' = ' + JSON.stringify(v))),
  ),
].join('\n')

/** The oakgreen tree ring (docs' Ring.astro), stroked in currentColor so each placement sets its colour. */
const RING =
  '<svg viewBox="0 0 500 500" fill="none" stroke="currentColor" stroke-width="38" stroke-linecap="round" stroke-linejoin="round" focusable="false">' +
  '<circle cx="250" cy="250" r="230"/><path d="M430 250A180 180 0 0 1 262.008 429.599 180 180 0 0 1 71.602 273.962 180 180 0 0 1 214.191 73.598 180 180 0 0 1 423.62 202.503"/>' +
  '<path d="M330 250H430"/><path d="M370.161 299.613A130 130 0 0 1 224.154 377.405 130 130 0 0 1 120.005 248.866 130 130 0 0 1 226.382 122.163 130 130 0 0 1 371.008 202.492"/>' +
  '<path d="M314.416 297.44A80 80 0 0 1 225.033 326.004 80 80 0 0 1 170 250a80 80 0 0 1 55.033-76.004 80 80 0 0 1 89.383 28.565"/></svg>'

const CSS = `
/* The tracking board: a cool clinical ground, a teal shell, and an acuity scale (red, orange, yellow, green, grey) that
   only ever marks urgency on an item's leading edge. Every number is tabular; mono is for commands and ids only. Light
   by day beside an editor, dark by the OS. --flow-* and --fam-* stay data series for the Debug views. */
:root{color-scheme:light dark;--bg:#f4f6f5;--panel:#ffffff;--raised:#ffffff;--line:#dde3e0;--strong:#0f1a17;--text:#1b2925;
--muted:#3d4d48;--faint:#5a6a65;--chip:#e8eeeb;--accent-low:#e0eeec;--bar:#c9d3cf;--ring:#d5e2df;
--brand:#1f6f68;--accent:#1f6f68;--link:#1b6660;--label:#1f6f68;--on-brand:#ffffff;
--ok:#2f7d4c;--warn:#a2590a;--err:#c2352b;
--shell:#1f6f68;--shell-ink:#e6f2f0;--shell-faint:#b4d4cf;
--ac-critical:#d6342c;--ac-high:#e08a1e;--ac-medium:#e3c22b;--ac-low:#3c9057;--ac-none:#c3ccc8;
--flow-1:#a6cdc6;--flow-2:#5ea99f;--flow-3:#1f6f68;--flow-4:#124741;
--fam-cambium:#2e8a80;--fam-claude:#3d6db3;--fam-mycelium:#93774a;--health:var(--faint);
--sans:ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
--mono:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,"Liberation Mono",monospace;
--s1:4px;--s2:8px;--s3:12px;--s4:16px;--s5:24px}
@media (prefers-color-scheme:dark){:root{--bg:#0f1714;--panel:#141f1b;--raised:#182521;--line:#24332e;--strong:#eef4f1;--text:#d7e2de;
--muted:#b0bfba;--faint:#8b9b96;--chip:#1c2a26;--accent-low:#16332f;--bar:#2c3c37;--ring:#1d302c;
--brand:#3fa79b;--accent:#3fa79b;--link:#7fd0c5;--label:#5fbcb0;--on-brand:#0b1512;
--ok:#5cb37a;--warn:#f0a23a;--err:#ef6a5f;
--shell:#123f3b;--shell-ink:#e6f2f0;--shell-faint:#94bab4;
--ac-critical:#ef5a50;--ac-high:#f0a23a;--ac-medium:#e8cd45;--ac-low:#5cb37a;--ac-none:#4a5853;
--flow-1:#24504a;--flow-2:#2e8a80;--flow-3:#3fa79b;--flow-4:#8fd8cd;
--fam-cambium:#5fbcb0;--fam-claude:#7ea6dc;--fam-mycelium:#c2a874}}
body[data-health=ok]{--health:var(--ok)}body[data-health=warn]{--health:var(--warn)}body[data-health=err]{--health:var(--err)}body.down{--health:var(--faint)}
*{box-sizing:border-box}
html{scrollbar-color:var(--bar) transparent;caret-color:var(--brand);accent-color:var(--brand)}
body{margin:0;background:var(--bg);color:var(--text);font:13px/1.5 var(--sans);font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased}
::selection{background:color-mix(in srgb,var(--brand) 45%,transparent);color:var(--strong)}
a{color:var(--link);text-decoration:none;text-underline-offset:.2em;text-decoration-thickness:1px}a:hover{text-decoration:underline}
:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
a:focus-visible{border-radius:2px}
code,.mono{font-family:var(--mono);font-size:12px}
#top{position:sticky;top:0;z-index:1;border-top:2px solid var(--health);transition:border-color .4s ease-out}
header{display:flex;flex-wrap:wrap;align-items:center;gap:6px var(--s4);padding:10px var(--s4);border-bottom:1px solid var(--line);background:var(--bg)}
header h1{display:inline-flex;align-items:center;gap:10px;margin:0 var(--s2) 0 0;font-size:13px;font-weight:300;letter-spacing:.28em;text-transform:uppercase;color:var(--strong)}
/* The tree ring, the oakgreen mark, worn in the health colour: the tab's state reads before its text does. */
.mark{flex:none;display:block;width:22px;height:22px;color:var(--health);transition:color .4s ease-out}.mark svg,.wm svg{display:block;width:100%;height:100%}
.tabs{display:flex;gap:2px;padding:6px var(--s3);border-bottom:1px solid var(--line);background:var(--bg);overflow-x:auto;scrollbar-width:none}
.tab{appearance:none;background:none;border:0;border-radius:6px;padding:5px 12px;font:inherit;font-weight:400;color:var(--muted);cursor:pointer;display:inline-flex;align-items:center;gap:7px;white-space:nowrap;transition:background-color .15s ease-out,color .15s ease-out}
.tab:hover{color:var(--strong);background:color-mix(in srgb,var(--brand) 12%,transparent)}
.tab[aria-selected=true]{color:var(--strong);background:var(--accent-low);font-weight:500}
.tab:focus-visible{outline-offset:0}
.tab .count{min-width:20px;padding:0 6px;border-radius:999rem;background:var(--chip);color:var(--muted);font-size:12px;font-weight:500;text-align:center}
.tab[aria-selected=true] .count{background:color-mix(in srgb,var(--bg) 45%,transparent)}
.tab .count.attn{background:color-mix(in srgb,var(--warn) 20%,transparent);color:var(--warn);font-weight:600}
.tab .dot{margin:0}
main{padding:var(--s4) var(--s4) var(--s5);display:grid;gap:var(--s4);max-width:1600px}
.ib{display:grid;grid-template-columns:minmax(320px,440px) minmax(0,1fr);gap:var(--s3) var(--s4);align-items:start}
/* Figures: the stats bands over the Inbox and Queue tabs. Parts keep a fixed order and color as counts move;
   labels and values wear text colors, the swatch beside them carries identity. */
.figs{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:var(--s3) var(--s5);padding:var(--s3) var(--s4) var(--s4)}
.fig{flex:1 1 200px;min-width:0;display:grid;align-content:start;gap:6px}
.fig>h3,.ranked-h{font-size:12.5px;color:var(--text);margin:0;font-weight:500;display:flex;flex-wrap:wrap;gap:0 var(--s2);align-items:baseline}
.fig>h3 span{font-weight:400;color:var(--faint)}
.fig-total{flex:0 1 auto;min-width:120px}.fig-total .big{font-size:34px;font-weight:300;line-height:1.1;letter-spacing:-.015em;color:var(--strong)}
.fig-total .big.attn{color:var(--warn)}.fig-sub{font-size:12px;color:var(--muted)}.fig-sub+.fig-sub{margin-top:-4px}
.stack{display:flex;gap:2px;height:8px;margin-top:4px}.stack i{flex:var(--n) 1 0;min-width:3px;background:var(--c);border-radius:2px}
.stack i:first-child{border-radius:4px 2px 2px 4px}.stack i:last-child{border-radius:2px 4px 4px 2px}.stack i:only-child{border-radius:4px}
.stack.none{background:var(--chip);border-radius:4px}
.key{display:flex;flex-wrap:wrap;gap:2px var(--s3);font-size:12px;color:var(--muted)}
.key>span{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}.key i{width:8px;height:8px;border-radius:2px;background:var(--c)}
.key b{font-weight:600;color:var(--strong)}
.hist{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;font-size:11px;text-align:center}
.hcol{display:grid;gap:2px;min-width:0}.hcol b{font-size:12px;font-weight:600}.hcol b.zero{color:var(--faint);font-weight:400}
.hb{height:30px;display:flex;align-items:flex-end;border-bottom:1px solid var(--line)}
.hb i{flex:1;border-radius:3px 3px 0 0;background:color-mix(in oklch,var(--faint) 45%,var(--panel))}
.hcol span{color:var(--faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* Queue figures: where every issue in the loop sits, then what the loop did in the last day. */
.stage-cells{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:var(--s2) var(--s3);margin-top:2px}
.stage-cell{display:grid;gap:1px;min-width:0;font-size:12px;color:var(--muted)}
.stage-cell .nm{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.stage-cell .nm i{display:inline-block;width:8px;height:8px;margin-right:5px;border-radius:2px;background:var(--c)}
.stage-cell b{font-size:20px;font-weight:400;color:var(--strong);line-height:1.25}.stage-cell b.zero{color:var(--faint);font-weight:300}
.stage-cell .sub{color:var(--faint);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.stage-cell.go{appearance:none;background:none;border:0;padding:0;margin:0;font:inherit;text-align:left;cursor:pointer;border-radius:6px}
.stage-cell.go:hover b{color:var(--warn)}.stage-cell.go:hover .nm{color:var(--text)}.stage-cell.go:focus-visible{outline-offset:3px}
.fig-flow{flex:3 1 420px}.fig-day{flex:2 1 260px}.fig-cost{flex:2 1 260px}
.cost-hist{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;font-size:11px;text-align:center}
.hb.stk{flex-direction:column;justify-content:flex-end;align-items:stretch}.hb.stk i{flex:none;border-radius:0;background:var(--c)}
.hb.stk i:first-child{border-radius:3px 3px 0 0}
.cost{font-variant-numeric:tabular-nums}
.ranked{list-style:none;margin:2px 0 0;padding:0;display:grid;gap:3px;font-size:12px}
.ranked li{display:grid;grid-template-columns:minmax(0,9.5em) minmax(0,1fr) 3.5ch;gap:var(--s2);align-items:center}
.ranked .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}
.ranked .tr{height:6px}.ranked .tr i{display:block;height:100%;min-width:3px;border-radius:0 3px 3px 0;background:var(--flow-3)}
.ranked b{text-align:right;font-weight:600}
.day-foot{display:flex;flex-wrap:wrap;gap:2px var(--s3);font-size:12px;color:var(--muted)}
/* Inbox toolbar: filters and sort sit on the list they change. Each facet is a disclosure holding its tags. */
.ib-tools{position:relative;display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:var(--s2) var(--s3);border-bottom:1px solid var(--line)}
.ib-tools .sep-sort{margin-left:auto}
.dd{position:relative}
.dd-btn{appearance:none;font:inherit;font-size:12px;color:var(--muted);background:color-mix(in srgb,var(--raised) 70%,transparent);border:1px solid var(--line);border-radius:6px;padding:3px 10px 3px 12px;transition:color .15s ease-out,border-color .15s ease-out,background-color .15s ease-out;cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
.dd-btn::after{content:"";width:5px;height:5px;margin:-3px 1px 0 2px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg);opacity:.7;transition:transform .15s ease-out}
.dd-btn[aria-expanded=true]::after{transform:translateY(3px) rotate(-135deg)}
.dd-btn:hover{color:var(--strong);border-color:var(--label)}
.dd-btn[aria-expanded=true]{color:var(--strong);background:var(--chip)}
.dd-btn.on{color:var(--strong);border-color:color-mix(in srgb,var(--brand) 60%,var(--line));background:var(--accent-low)}
.dd-btn b{font-weight:600;color:var(--strong);max-width:12ch;overflow:hidden;text-overflow:ellipsis}.dd-btn .q{color:var(--faint)}
.menu{position:absolute;z-index:3;top:calc(100% + 4px);left:0;min-width:220px;max-width:min(320px,calc(100vw - 32px));max-height:min(340px,60vh);overflow:auto;padding:5px;
background:var(--raised);border:1px solid var(--line);border-radius:8px;scrollbar-width:thin;scrollbar-color:var(--bar) transparent}
.dd-sort .menu{left:auto;right:0;min-width:150px}
.opt{appearance:none;width:100%;display:grid;grid-template-columns:14px minmax(0,1fr) auto;gap:8px;align-items:center;padding:4px 10px 4px 8px;border:0;border-radius:6px;background:none;font:inherit;font-size:12.5px;color:var(--text);text-align:left;cursor:pointer}
.opt:hover{background:color-mix(in srgb,var(--brand) 12%,transparent);color:var(--strong)}.opt:focus-visible{outline-offset:-2px}
.opt .bx{width:13px;height:13px;border:1px solid color-mix(in srgb,var(--text) 35%,var(--line));border-radius:3px;display:grid;place-items:center}
.opt[aria-pressed=true] .bx{background:var(--brand);border-color:var(--brand)}
.opt[aria-pressed=true] .bx::after{content:"";width:3px;height:7px;margin-top:-2px;border:solid var(--on-brand);border-width:0 1.5px 1.5px 0;transform:rotate(45deg)}
.opt.radio .bx{border-radius:50%}.opt.radio[aria-pressed=true] .bx{background:var(--raised);border:4px solid var(--brand)}.opt.radio[aria-pressed=true] .bx::after{content:none}
.opt .lb{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.opt .n{color:var(--faint)}
.ib-active{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px var(--s3);border-bottom:1px solid var(--line);background:color-mix(in srgb,var(--brand) 6%,var(--panel));font-size:12px}
.chip{appearance:none;font:inherit;font-size:12px;display:inline-flex;align-items:center;gap:6px;padding:1px 6px 1px 9px;border-radius:999px;cursor:pointer;white-space:nowrap;
color:var(--strong);font-weight:500;border:1px solid color-mix(in srgb,var(--brand) 60%,var(--line));background:var(--accent-low)}
.chip .x{position:relative;width:10px;height:10px;opacity:.6}.chip .x::before,.chip .x::after{content:"";position:absolute;left:4px;top:0;width:1.5px;height:10px;background:currentColor;transform:rotate(45deg)}.chip .x::after{transform:rotate(-45deg)}
.chip:hover .x{opacity:1}.chip:hover{border-color:var(--label)}
.dd-btn:focus-visible,.chip:focus-visible,.btn:focus-visible{outline-offset:2px}
.ib-count{margin-left:auto;color:var(--muted);white-space:nowrap}
.ib-side{min-width:0}
.ib-list{padding:0}
.ib-list .row:last-child{border-radius:0 0 8px 8px}
.ib-list ul{list-style:none;margin:0;padding:0}
.ib-group{display:flex;justify-content:space-between;gap:var(--s2);padding:6px var(--s3) 5px;border-top:1px solid var(--line);background:color-mix(in srgb,var(--bg) 55%,var(--panel));font-size:12px;font-weight:500;color:var(--label)}
.ib-group .n{font-weight:400;color:var(--faint)}
.row{display:grid;gap:4px;padding:11px var(--s3);border-top:1px solid var(--line);cursor:pointer;transition:background-color .15s ease-out}

.row:hover{background:color-mix(in srgb,var(--brand) 7%,transparent)}
.row[aria-selected=true]{background:var(--accent-low)}
.row:focus-visible{outline-offset:-2px}
.row-t{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;font-weight:500;color:var(--strong)}
.row[aria-selected=true] .row-t{font-weight:600}
.row .meta{align-items:center}.row .age{margin-left:auto}
.why{display:inline-block;padding:0 8px;border-radius:999rem;font-size:12px;font-weight:600;color:var(--warn);background:color-mix(in srgb,var(--warn) 14%,transparent)}
.prio-critical{color:var(--err);font-weight:600}.prio-high{color:var(--warn);font-weight:600}
.keys{margin-top:var(--s2);font-size:12px;color:var(--faint)}
kbd{font:11px var(--mono);padding:0 5px;border:1px solid var(--line);border-bottom-width:2px;border-radius:4px;color:var(--muted);background:var(--raised)}
.ib-pane{position:sticky;top:calc(var(--top-h,90px) + var(--s4));max-height:calc(100vh - var(--top-h,90px) - var(--s4) * 2);overflow:auto;padding:var(--s4) var(--s5) var(--s5);scrollbar-width:thin;scrollbar-color:var(--bar) transparent;outline:none}
.ib-pane:focus-visible{outline-offset:-2px}
.pane-head{display:grid;gap:10px;padding-bottom:var(--s4);border-bottom:1px solid var(--line)}
h2.pane-title{font-size:22px;font-weight:300;line-height:1.25;letter-spacing:-.015em;color:var(--strong);margin:0;overflow-wrap:anywhere;text-wrap:balance}
.pane-title .faint{font-weight:300}
.actions{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s1) var(--s3)}
.btn{display:inline-block;padding:4px 14px;border-radius:6px;border:1px solid var(--brand);background:var(--brand);color:var(--on-brand);font:inherit;font-weight:500;cursor:pointer;transition:background-color .15s ease-out,border-color .15s ease-out,color .15s ease-out}
.btn:hover{text-decoration:none;background:color-mix(in srgb,var(--brand) 85%,#eef5ef);border-color:color-mix(in srgb,var(--brand) 85%,#eef5ef)}
button.btn{background:none;border-color:var(--line);color:var(--strong)}button.btn:hover{background:none;border-color:var(--label);color:var(--label)}
.back{display:none;justify-self:start}
.part{margin-top:var(--s5)}.part>h3,.part>summary>h3{font-size:12.5px;color:var(--label);margin:0 0 var(--s2);font-weight:500;display:flex;gap:var(--s2);align-items:baseline}
.part>h3 span,.part>summary>h3 span{font-weight:400;color:var(--faint)}
/* A collapsible part (cambium's status log): the whole header toggles it, with a caret in place of the list marker. */
.part>summary{list-style:none;cursor:pointer}.part>summary::-webkit-details-marker{display:none}
.part>summary>h3{align-items:center}.part>summary>h3::before{content:'';flex:none;width:5px;height:5px;margin:0 2px 0 1px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg);transition:transform .15s ease-out}.part[open]>summary>h3::before{transform:translateY(-2px) rotate(45deg)}
.part>summary:hover>h3{color:var(--strong)}.part>summary:focus-visible{border-radius:2px}
.part:not([open])>summary>h3{margin-bottom:0}
.part .banner{margin-bottom:var(--s2)}
.cmt{padding:var(--s3) 0;border-top:1px solid var(--line)}.cmt:first-of-type{border-top:0;padding-top:0}
.cmt-head{display:flex;flex-wrap:wrap;gap:2px 8px;align-items:baseline;font-size:12px;margin-bottom:var(--s1)}.cmt-head b{font-size:13px;font-weight:500;color:var(--strong)}
.status{padding:var(--s3) var(--s4);border-radius:8px;border:1px solid var(--line);background:color-mix(in srgb,var(--bg) 40%,var(--panel))}
/* cambium's status comment: its "Last failure" is prose in a code fence, and its history table carries long reasons.
   Both fill the pane and wrap instead of scrolling sideways. */
.status .md{max-width:none}.status .md pre{max-height:40vh}.status .md pre code{white-space:pre-wrap;overflow-wrap:anywhere}
.status .md table{width:100%}.status .md th:last-child,.status .md td:last-child{width:100%;min-width:24ch}
.status .md td code{overflow-wrap:anywhere}
.md{font-size:13.5px;line-height:1.65;overflow-wrap:anywhere;max-width:78ch}
.md>:first-child{margin-top:0}.md>:last-child{margin-bottom:0}
.md p,.md ul,.md ol,.md pre,.md blockquote,.md .md-table,.md details{margin:0 0 var(--s2)}
.md h3,.md h4,.md h5,.md h6{margin:var(--s4) 0 var(--s1);font-weight:500;line-height:1.3;color:var(--strong);text-wrap:balance}.md h3{font-size:15px}.md h4{font-size:14px}.md h5,.md h6{font-size:13px}
.md ul,.md ol{padding-left:22px}.md li>p{margin:0}.md li+li{margin-top:2px}.md li>ul,.md li>ol{margin:2px 0 0}
.md li.task{list-style:none}.md li.task>input{margin:0 6px 0 -20px;vertical-align:-1px;accent-color:var(--ok)}.md li.task>p:first-of-type{display:inline}
.md code{font-size:12px;background:var(--accent-low);color:var(--strong);padding:.1em .35em;border-radius:.3em}
.md pre{background:var(--bg);border:1px solid var(--line);padding:var(--s2) var(--s3);border-radius:.625rem;overflow:auto;scrollbar-width:thin}
.md pre code{background:none;color:var(--text);padding:0;white-space:pre;overflow-wrap:normal}
.md blockquote{margin-left:0;padding-left:var(--s3);border-left:2px solid var(--bar);color:var(--muted)}
.md hr{border:0;border-top:1px solid var(--line);margin:var(--s3) 0}
.md .md-table{overflow-x:auto;scrollbar-width:thin}.md a{text-decoration:underline;text-decoration-color:color-mix(in srgb,currentColor 40%,transparent)}.md a:hover{text-decoration-color:currentColor}.md table{width:auto;overflow-wrap:normal}.md th,.md td{font-size:12px;padding:3px 12px 3px 0}
.md td:last-child{white-space:normal;min-width:18ch;overflow-wrap:anywhere}
.md summary{cursor:pointer;color:var(--muted)}.md summary:hover{color:var(--text)}.md details[open]>summary{margin-bottom:var(--s1)}
.md summary:focus-visible{border-radius:2px}
.calm{padding:var(--s5) 0;text-align:center}.calm p{margin:0}.calm p+p{margin-top:6px}.calm b{font-size:17px;font-weight:300;letter-spacing:-.01em;color:var(--strong)}
section.calm{position:relative;overflow:hidden;padding:52px var(--s4)}section.calm>*{position:relative}
section.calm>.wm{position:absolute;top:-7rem;right:-4rem;width:17rem;height:17rem;color:var(--ring);pointer-events:none}
.lane-label{font-weight:400;color:var(--faint);margin-left:6px}
.linkish{appearance:none;background:none;border:0;padding:0;font:inherit;color:var(--link);cursor:pointer;text-underline-offset:.2em}.linkish:hover{text-decoration:underline}
.linkish:focus-visible{border-radius:2px}
section{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:14px var(--s4) var(--s4);min-width:0}
section.attn{border-color:color-mix(in srgb,var(--warn) 45%,var(--line))}section.attn>h2 .n{color:var(--warn)}
h2{font-size:14px;letter-spacing:-.005em;line-height:1.3;color:var(--strong);margin:0 0 10px;font-weight:500;text-wrap:balance}
h2 .n{color:var(--faint);font-weight:400;margin-left:6px}
.muted{color:var(--muted)}.faint{color:var(--faint)}.ok{color:var(--ok)}.warn{color:var(--warn)}.err{color:var(--err)}
.pill{display:inline-block;padding:0 6px;border-radius:4px;background:var(--chip);font-size:12px}
.pill.ok{background:color-mix(in srgb,var(--ok) 16%,transparent)}.pill.warn{background:color-mix(in srgb,var(--warn) 18%,transparent)}
.pill.err{background:color-mix(in srgb,var(--err) 16%,transparent)}.pill .faint{color:var(--muted)}
.session .cmd{display:flex;align-items:flex-start;gap:var(--s2)}.session code{flex:1;padding:5px 10px;border:1px solid var(--line);border-radius:.625rem;background:var(--bg);overflow-wrap:anywhere;user-select:all}
.banner{padding:10px var(--s4);border-radius:8px;border:1px solid var(--line);background:var(--panel)}
.banner.err{border-color:color-mix(in srgb,var(--err) 45%,var(--line))}.banner.warn{border-color:color-mix(in srgb,var(--warn) 45%,var(--line))}
.watch{list-style:none;margin:0;padding:0}.watch li+li{margin-top:2px}
.detail{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:var(--s4);align-items:start}
.stats{display:flex;flex-wrap:wrap;gap:var(--s1) var(--s4);margin-top:var(--s3);padding-top:var(--s3);border-top:1px solid var(--line)}.stat b{font-size:18px;font-weight:400;color:var(--strong);margin-right:5px}
.steps{display:flex;flex-wrap:wrap;gap:var(--s1) var(--s3)}.steps .pill.ok{background:none;padding:0;color:var(--text)}.steps+.err{margin-top:var(--s1)}
/* Queue tab: work in hand over the queues it came from. One column template for both rows, so Triage sits over Intake,
   Running over Task and Pull requests over Promote. The queues sit on the page, the active row is lifted onto a panel. */
.grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.15fr) minmax(0,1.3fr);gap:var(--s4) var(--s5)}
.active:not(.has-triage)>.l-running{grid-column:span 2}
section.lanes{background:none;border-color:transparent}
.col{min-width:0}.col ul{list-style:none;margin:0;padding:0}
.col>h2{display:flex;flex-wrap:wrap;align-items:baseline;padding-top:10px;border-top:2px solid var(--line)}.col>h2 .lane-label:first-of-type{margin-left:auto}
.col.l-intake>h2,.col.l-triage>h2{border-top-color:var(--flow-1)}.col.l-task>h2{border-top-color:var(--flow-2)}.col.l-running>h2{border-top-color:var(--flow-3)}
.col.l-prs>h2{border-top-color:color-mix(in oklch,var(--flow-3),var(--flow-4))}.col.l-promote>h2{border-top-color:var(--flow-4)}
.col li.work{display:grid;gap:5px;padding:10px 0}.col li.work:first-child{padding-top:var(--s1)}
.work-head{display:flex;align-items:baseline;gap:var(--s3)}.work-head>a{min-width:0;flex:1}
.closes{flex:none;font-size:12px}
.trail{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 6px;font-size:12px;overflow-wrap:anywhere}.trail b{font-weight:600;color:var(--strong)}.trail .sep{color:var(--faint)}
.prog{display:flex;align-items:center;gap:6px;font-size:12px}.prog .muted{margin-left:auto;padding-left:var(--s2)}
.prog .bar{flex:1;width:auto;min-width:48px;margin:0}
.stages{list-style:none;margin:3px 0 1px;padding:0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:3px}
.col li.stg{padding:0;border-top:0;display:grid;gap:3px;min-width:0;font-size:11px;color:var(--faint)}
.stg span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.stg i{display:block;height:4px;border-radius:2px;background:var(--bar)}
.stg.done{color:var(--muted)}.stg.done i{background:var(--ok)}
.stg.now{color:var(--text);font-weight:600}.stg.fail{color:var(--err);font-weight:600}.stg.fail i{background:var(--err)}
.work.draft .stg i{opacity:.5}
/* In flight: a slow sheen runs along a stage in progress and a running worker's clock. The page re-renders on every poll,
   so each one is started at the shared clock's phase (inline animation-delay) and the motion never jumps. */
.stg.now i,.prog .bar i.moving{background:var(--flow-3)}
@media (prefers-reduced-motion:no-preference){.stg.now i,.prog .bar i.moving{animation:sheen 2.4s ease-in-out infinite}}
@keyframes sheen{0%,100%{opacity:1}50%{opacity:.45}}
.col li>a,.work-head>a{color:var(--strong)}.col li>a:hover,.work-head>a:hover{color:var(--link);text-decoration:none}.col li>a:hover .t,.work-head>a:hover .t{text-decoration:underline}
.col li{padding:6px 0;border-top:1px solid var(--line)}.col li:first-child{border-top:0}
.t{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.col .t{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere}
.meta{font-size:12px;color:var(--muted);display:flex;flex-wrap:wrap;gap:2px 8px}
.empty{color:var(--faint);font-size:12px}
.col>h3.sub{display:flex;align-items:baseline;gap:6px;margin:var(--s3) 0 0;padding-top:var(--s2);border-top:1px dashed var(--line);font-size:12.5px;font-weight:500;color:var(--label)}
.col li .why-wait{font-size:12px;color:var(--muted);overflow-wrap:anywhere}
table{border-collapse:collapse;width:100%}th{text-align:left;font-weight:500;color:var(--text);font-size:12px;letter-spacing:.04em}thead th{border-bottom:1px solid var(--bar)}
td,th{padding:4px 10px 4px 0;border-top:1px solid var(--line);vertical-align:top;white-space:nowrap}tr.logs td{border-top:0;padding-top:0;white-space:normal;overflow-wrap:anywhere}td.br{white-space:normal;overflow-wrap:anywhere;min-width:16ch}.scroll{overflow-x:auto}thead th{border-top:0}
.bar{display:inline-block;width:80px;height:6px;background:var(--bar);border-radius:3px;vertical-align:middle;overflow:hidden;margin-right:6px}
.bar i{display:block;height:100%;background:var(--ok)}.bar i.warn{background:var(--warn)}.bar i.err{background:var(--err)}
.events,.scroll{scrollbar-width:thin;scrollbar-color:var(--bar) transparent}
.events:focus-visible,.scroll:focus-visible{border-radius:2px}
body.down #top,body.down main>:not(#down){opacity:.5;transition:opacity .3s ease-out}
.events{max-height:320px;overflow:auto}.events div{display:grid;grid-template-columns:62px 40px minmax(0,1fr);gap:8px;padding:2px 0}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--faint);margin-right:5px}
.dot.ok{background:var(--ok)}.dot.warn{background:var(--warn)}.dot.err{background:var(--err)}
a.row-link{color:var(--strong)}a.row-link:hover{text-decoration:none;color:var(--link)}tr.run td{transition:background-color .15s ease-out}tr.run:hover td{background:color-mix(in srgb,var(--brand) 7%,transparent)}
.trace-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:var(--s1) var(--s3)}.trace-head .title{font-size:18px;font-weight:300;letter-spacing:-.01em;color:var(--strong)}.trace-head .mono{overflow-wrap:anywhere}
.wf{margin-top:var(--s3)}
.wf-axis{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr) 64px;gap:var(--s3);font-size:12px;color:var(--faint);padding-bottom:2px}
.wf-axis .ticks{display:flex;justify-content:space-between}
.sp{appearance:none;background:none;border:0;border-top:1px solid var(--line);width:100%;display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr) 64px;gap:var(--s3);align-items:center;padding:3px 0;font:inherit;color:inherit;text-align:left;cursor:pointer}
.sp:hover{background:color-mix(in srgb,var(--brand) 7%,transparent)}.sp:focus-visible{outline-offset:-2px;border-radius:3px}
.sp .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sp .nm .faint{margin-left:6px}
.sp .track{position:relative;height:12px;background:color-mix(in srgb,var(--bar) 35%,transparent);border-radius:2px}
.sp .track i{position:absolute;top:2px;height:8px;border-radius:2px;background:var(--fam,var(--muted));min-width:2px}
.f-cambium{--fam:var(--fam-cambium)}.f-claude{--fam:var(--fam-claude)}.f-mycelium{--fam:var(--fam-mycelium)}
.sp .track i.wait{background:repeating-linear-gradient(135deg,var(--bar) 0 3px,transparent 3px 6px);box-shadow:inset 0 0 0 1px var(--bar)}.sp .track i.err{background:var(--err)}
.legend{display:flex;flex-wrap:wrap;gap:2px var(--s3);margin-bottom:var(--s3);font-size:12px;color:var(--muted)}.legend span{display:inline-flex;align-items:center;gap:5px}
.legend i{width:10px;height:8px;border-radius:2px;background:var(--fam,var(--muted))}.legend i.wait{background:repeating-linear-gradient(135deg,var(--bar) 0 3px,transparent 3px 6px);box-shadow:inset 0 0 0 1px var(--bar)}.legend i.err{background:var(--err)}
.sp .d{text-align:right;color:var(--muted)}
.sp .nm .pill{margin-left:6px}
main:has(.flame){max-width:none}
.quiet-note{display:flex;flex-wrap:wrap;gap:2px var(--s2);margin-bottom:var(--s2);font-size:12px;color:var(--faint)}
.flame{margin-top:var(--s3);padding-bottom:var(--s3);border-bottom:1px solid var(--line);max-height:60vh;overflow:hidden auto;scrollbar-width:thin;scrollbar-color:var(--bar) transparent}
.flame h2{margin-bottom:var(--s1)}.crumbs{display:flex;flex-wrap:wrap;gap:2px 6px;font-size:12px;color:var(--faint);margin-bottom:var(--s2);overflow-wrap:anywhere}
.fl{position:relative}
.fr{appearance:none;position:absolute;height:18px;min-width:0;padding:0;border:0;border-radius:2px;box-shadow:inset 0 0 0 1px var(--panel);font:11px/18px var(--mono);text-align:left;overflow:hidden;cursor:pointer;
color:var(--text);background:color-mix(in srgb,var(--fam,var(--muted)) 32%,var(--panel))}
.fr:hover{background:color-mix(in srgb,var(--fam,var(--muted)) 55%,var(--panel))}.fr:focus-visible{outline-offset:-2px}
.fr.err{box-shadow:inset 0 -2px 0 var(--err),inset 0 0 0 1px var(--panel)}
.fr>span{display:block;padding:0 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fl-note{font-size:12px;color:var(--faint);margin-top:var(--s2)}
.ses{margin-top:var(--s3)}.ses-row{appearance:none;background:none;border:0;border-top:1px solid var(--line);width:100%;display:flex;flex-wrap:wrap;align-items:baseline;gap:2px var(--s3);padding:5px 0;font:inherit;color:inherit;text-align:left;cursor:pointer}
.ses-row:hover{background:color-mix(in srgb,var(--brand) 7%,transparent)}.ses-row:focus-visible{outline-offset:-2px;border-radius:3px}.ses-row .caret{width:1ch;color:var(--faint)}.ses-row b{font-weight:500;color:var(--strong)}
.tx{margin:0 0 var(--s3) 1ch;padding-left:var(--s3);border-left:2px solid var(--fam-claude);font-size:13px}
.tx-e{display:grid;grid-template-columns:52px minmax(0,1fr);gap:var(--s2);padding:3px 0}.tx-e>.at{color:var(--faint);font:11px/20px var(--mono);text-align:right}
.tx-e.sub>div{border-left:2px dashed var(--line);padding-left:var(--s2)}
.tx-e .lbl{font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:var(--faint);margin-right:6px}
.tx-e.thinking .body{color:var(--muted);font-style:italic}
.tx pre{margin:2px 0 0;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.45 var(--mono);color:var(--text)}
.tx-tool .nm{font:500 12px var(--mono);color:var(--strong)}.tx-tool .in{color:var(--muted)}
.tx-tool .out{margin-top:2px;padding:2px 0 2px var(--s2);border-left:2px solid var(--line)}.tx-tool .out.err{border-left-color:var(--err)}.tx-tool .out.err pre{color:var(--err)}
.tx .md>:first-child{margin-top:0}.tx .md>:last-child{margin-bottom:0}
.tx-note{color:var(--faint);font-size:12px;padding:var(--s2) 0}
.attrs{margin:0;padding:var(--s2) 0 var(--s3) var(--s4);display:grid;grid-template-columns:max-content minmax(0,1fr);gap:2px var(--s3);font-size:12px}
.attrs dt{color:var(--muted)}.attrs dd{margin:0;overflow-wrap:anywhere;white-space:pre-wrap}
/* Intake tab: mycelium's sources. Configured sources are a table whose dots carry each one's state; the rest are a
   quiet ruled list naming what each lacks. What mycelium filed wears bark, its span family colour on the Traces tab. */
.fig-into{flex:2 1 260px}.fig-into p{margin:0}.into-repo{font-size:15px;color:var(--strong)}
.ranked.bark .tr i{background:var(--fam-mycelium)}
.src-name{display:inline-flex;align-items:baseline;gap:6px}.src-name b{font-weight:500;color:var(--strong)}
td.wrap{white-space:normal;min-width:16ch;overflow-wrap:anywhere}
tr.src-err td{border-top:0;padding-top:0;white-space:normal;overflow-wrap:anywhere}
.subhead{display:flex;align-items:baseline;gap:6px;margin:var(--s5) 0 0;font-size:12.5px;font-weight:500;color:var(--label)}.subhead .n{color:var(--faint);font-weight:400}
.off-list{list-style:none;margin:var(--s1) 0 0;padding:0}
.off-list li{display:grid;grid-template-columns:minmax(0,15em) minmax(0,1fr);gap:2px var(--s3);padding:6px 0;border-top:1px solid var(--line);font-size:12px;color:var(--muted)}
.off-list li:first-child{border-top:0}.off-list .src-name b{color:var(--text);font-weight:400}.off-list .mono{overflow-wrap:anywhere}
table.fit{width:auto}table.fit td,table.fit th{padding-right:var(--s5)}
/* Phone: each table row stacks into a block (the header row hidden, cells labelled), so state never scrolls offscreen. */
@media (max-width:640px){.off-list li{grid-template-columns:minmax(0,1fr)}.fig-into{flex-basis:100%}
table.stack-sm,table.stack-sm tbody,table.filings,table.filings tbody{display:block}table.stack-sm thead,table.filings thead{display:none}
tr.src-row,table.filings tr{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px var(--s3);padding:10px 0;border-top:1px solid var(--line)}
tbody>tr.src-row:first-child,table.filings tr:first-child{border-top:0}
tr.src-row td,table.filings td{border:0;padding:0;white-space:normal;min-width:0}
tr.src-row .c-name{display:flex;align-items:flex-start}tr.src-row .c-name .dot{flex:none;margin-top:6px}tr.src-row .src-name{flex-wrap:wrap;column-gap:6px}
tr.src-row .c-state{grid-column:2;grid-row:1;justify-self:end}tr.src-row .c-reads,tr.src-row .c-last{grid-column:1/-1}
tr.src-row td[data-k]::before{content:attr(data-k) " ";color:var(--faint)}
table.stack-sm tr.src-err{display:block}table.stack-sm tr.src-err td{display:block;padding:0 0 10px}
.filings .c-src{grid-row:1;color:var(--strong)}.filings .c-act{grid-column:2;grid-row:1;justify-self:end}
.filings .c-when{grid-row:2;color:var(--muted)}.filings .c-issue{grid-column:2;grid-row:2;justify-self:end}.filings .c-ext{grid-column:1/-1}}
@media (max-width:1100px){.flowr{grid-template-columns:130px 70px minmax(0,1fr) 160px}.fl-d{display:none}}
@media (max-width:900px){.ib{grid-template-columns:minmax(0,1fr)}.ib.open>.figs,.ib.open>.ib-side,.ib:not(.open)>.ib-pane{display:none}
.ib-pane{position:static;max-height:none;padding:var(--s3) var(--s4) var(--s4)}.back{display:inline-block}
.dd{position:static}.menu{left:var(--s3);right:var(--s3);max-width:none}.dd-sort .menu{left:auto}}
@media (max-width:640px){.stage-cells{grid-template-columns:repeat(3,minmax(0,1fr))}.fig-total{flex-basis:100%}.fig{flex-basis:140px}.fig:has(.hist),.fig-flow,.fig-day,.fig-cost{flex-basis:100%}}
@media (max-width:1100px){.active{grid-template-columns:repeat(2,minmax(0,1fr))}.active>.col{grid-column:auto}.active.has-triage>.l-prs{grid-column:1/-1}.detail{grid-template-columns:1fr}}
/* Narrow: the status header wraps to three lines, so it scrolls away and only the tabs (which carry the health dot) stay put. */
@media (max-width:760px){#top{display:contents}header{border-top:2px solid var(--health);transition:border-color .4s ease-out}
.tabs{position:sticky;top:0;z-index:1}body.down header,body.down .tabs{opacity:.5;transition:opacity .3s ease-out}
td.br{white-space:nowrap}.grid,.active{grid-template-columns:minmax(0,1fr)}.active>.col,.active.has-triage>.l-prs{grid-column:auto}
.sp,.wf-axis{grid-template-columns:minmax(0,1fr) 56px}.sp .track,.wf-axis .ticks{grid-column:1/-1;order:3}.wf-axis>span:not(.ticks){display:none}}
@media (max-width:480px){main{padding:var(--s3) var(--s3) var(--s5);gap:var(--s3)}section{padding:var(--s3)}
.tabs{padding:6px var(--s1);gap:0}.tab{padding:5px 8px;gap:5px}}
/* Graphs tab: cambium's graphs in a drawer beside the drawing of the one chosen. The drawing persists across polls
   (only its figures are patched), so the replay of the day's moves never restarts. Pulses wear the flow hue;
   a node's queue label is a swatch in its meta line, colored like the Queue tab's lanes. */
main:has(.gx){max-width:none}
.gx{display:grid;grid-template-columns:264px minmax(0,1fr);gap:var(--s4);align-items:start}
.gx.undocked{grid-template-columns:minmax(0,1fr)}.gx.undocked>.gx-drawer{display:none}
.gx-drawer{background:var(--panel);border:1px solid var(--line);border-radius:8px;position:sticky;top:calc(var(--top-h,90px) + var(--s4));max-height:calc(100vh - var(--top-h,90px) - var(--s4) * 2);overflow:auto;padding:var(--s3) 0 var(--s3);scrollbar-width:thin;scrollbar-color:var(--bar) transparent}
.gx-dh{display:flex;align-items:center;gap:var(--s2);padding:0 var(--s4) var(--s2)}.gx-dh h2{margin:0}.gx-dh .icon-btn{margin-left:auto;display:none}
.gx-list{list-style:none;margin:0;padding:0}
.gx-item{appearance:none;width:100%;display:grid;gap:3px;padding:10px var(--s4);border:0;border-top:1px solid var(--line);background:none;font:inherit;color:inherit;text-align:left;cursor:pointer;transition:background-color .15s ease-out}
.gx-item:hover{background:color-mix(in srgb,var(--brand) 7%,transparent)}
.gx-item[aria-current=true]{background:var(--accent-low)}
.gx-item:focus-visible{outline-offset:-2px}
.gx-nm{display:flex;align-items:baseline;gap:var(--s2)}.gx-nm b{font:600 13px var(--mono);color:var(--strong)}
.gx-item[aria-current=true] .gx-nm b{color:var(--label)}
.gx-about{font-size:12px;color:var(--muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.gx-item .meta b{font-weight:600;color:var(--strong)}
.gx-src{margin:0;padding:var(--s3) var(--s4) 0;border-top:1px solid var(--line);font-size:12px;color:var(--faint)}
.gx-stage{position:relative;padding:0}
.gx-head{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s2) var(--s3);padding:var(--s3) var(--s4);border-bottom:1px solid var(--line)}
.gx-title{margin:0;font:600 15px/1.3 var(--mono);color:var(--strong)}
.gx-head .gx-about{flex-basis:100%;margin:0;font-size:13px;-webkit-line-clamp:3;max-width:90ch}
.gx-legend{margin-left:auto;display:flex;flex-wrap:wrap;gap:2px var(--s3);font-size:12px;color:var(--muted)}
.gx-legend span{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}.gx-legend svg{overflow:visible}
.lg-step,.lg-wait{fill:var(--panel);stroke:color-mix(in oklch,var(--text) 30%,var(--line))}.lg-wait{fill:var(--chip)}
.lg-end{fill:var(--panel);stroke:var(--muted)}.lg-end-dot{fill:var(--muted)}.lg-pulse{stroke:var(--flow-3);stroke-width:2.5;stroke-linecap:round}.lg-head{fill:var(--flow-3)}
.gx-legend .sw{width:8px;height:8px;border-radius:50%;background:var(--c)}
.icon-btn{appearance:none;display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border:1px solid var(--line);border-radius:6px;background:color-mix(in srgb,var(--raised) 70%,transparent);color:var(--muted);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap;transition:color .15s ease-out,border-color .15s ease-out}
.icon-btn:hover{color:var(--strong);border-color:var(--label)}
.icon-btn:focus-visible{outline-offset:2px}
.icon-btn[aria-pressed=true]{color:var(--strong);background:var(--accent-low)}
.icon-btn svg{width:14px;height:14px;flex:none;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.gx-canvas{padding:var(--s5) var(--s4) var(--s4);overflow-x:auto;scrollbar-width:thin;scrollbar-color:var(--bar) transparent}
.gx-svg{display:block;margin:0 auto;height:auto;overflow:visible;font-family:var(--sans)}
.g-edge{fill:none;stroke:color-mix(in oklch,var(--muted) 62%,var(--panel));stroke-width:var(--sw,1.25);transition:opacity .15s ease-out,stroke .15s ease-out}
.g-edge.idle{stroke:color-mix(in oklch,var(--muted) 34%,var(--panel))}
.g-edge.flash{stroke:var(--flow-3);transition:none}
.g-arrow{fill:color-mix(in oklch,var(--muted) 72%,var(--panel))}
.g-lbl rect{fill:var(--panel)}.g-lbl text{font:11px var(--mono);fill:var(--muted)}
.g-end circle{fill:var(--panel);stroke:color-mix(in oklch,var(--muted) 62%,var(--panel));stroke-width:1.25}.g-end circle+circle{fill:color-mix(in oklch,var(--muted) 62%,var(--panel));stroke:none}
.g-node{cursor:pointer;outline:none}
.g-node .body{fill:var(--bg);stroke:color-mix(in oklch,var(--text) 22%,var(--line));stroke-width:1;transition:stroke .15s ease-out,fill .15s ease-out}
.g-node.wait .body{fill:color-mix(in srgb,var(--chip) 75%,var(--panel))}
.g-node.start .body{fill:var(--accent-low);stroke:none}
.g-node .nm{font:600 12px var(--mono);fill:var(--strong)}
.g-node.start .nm{font-weight:500;font-size:11px;fill:var(--muted)}
.g-node .mt{font-size:11px;fill:var(--faint)}
.g-node .sw{fill:var(--c)}
.g-node:focus-visible{outline:none}.g-node:hover .body,.g-node.on .body{stroke:var(--brand);stroke-width:1.5}
.g-node:focus-visible .body{stroke:var(--brand);stroke-width:2}
.g-badge circle{fill:var(--flow-3)}.g-badge.human circle{fill:var(--warn)}
.g-badge text{font:600 10.5px var(--sans);fill:var(--on-brand)}
.g-ring{fill:none;stroke:var(--flow-3);stroke-width:2;opacity:0;pointer-events:none;transform-box:fill-box;transform-origin:center}
.g-ring.err{stroke:var(--err)}
.g-pulse{fill:none;stroke:var(--flow-3);stroke-width:2.5;stroke-linecap:round;pointer-events:none}
.g-pulse.live{stroke:var(--flow-4);stroke-width:3}.g-pulse.err{stroke:var(--err)}
.g-head{fill:var(--flow-3);pointer-events:none}.g-head.live{fill:var(--flow-4)}.g-head.err{fill:var(--err)}
.gx-svg .g-node,.gx-svg .g-edge,.gx-svg .g-lbl,.gx-svg .g-end{transition:opacity .15s ease-out}
.gx-svg.focus .g-node:not(.hot),.gx-svg.focus .g-lbl:not(.hot),.gx-svg.focus .g-end:not(.hot){opacity:.3}
.gx-svg.focus .g-edge:not(.hot){opacity:.18}.gx-svg.focus .g-edge.hot{stroke:var(--accent)}
.gx-tip{position:absolute;z-index:2;width:min(340px,calc(100% - 24px));padding:var(--s3) var(--s4) var(--s4);background:var(--raised);border:1px solid color-mix(in srgb,var(--label) 35%,var(--line));border-radius:8px;
font-size:12.5px;pointer-events:none;opacity:0;transition:opacity .12s ease-out}
.gx-tip.shown{opacity:1}.gx-tip.pinned{pointer-events:auto}
.gx-tip[hidden]{display:block;visibility:hidden}
.tip-h{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px var(--s2)}.tip-h b{font:600 13px var(--mono);color:var(--strong);overflow-wrap:anywhere}
.tip-h .hint{margin-left:auto;font-size:11px;color:var(--faint)}
.tip-about{margin:var(--s1) 0 0;color:var(--muted);line-height:1.45}
.tip-sec{margin-top:var(--s3);padding-top:var(--s2);border-top:1px solid var(--line)}
.tip-sec>h3{margin:0 0 var(--s1);font-size:12px;color:var(--label);font-weight:500;display:flex;gap:var(--s2);align-items:baseline}
.tip-sec>h3 span{font-weight:400;color:var(--faint)}
.tip-figs{display:flex;flex-wrap:wrap;gap:2px var(--s4)}.tip-figs b{font-size:15px;font-weight:400;color:var(--strong);margin-right:3px}
.tip-list{list-style:none;margin:0;padding:0;display:grid;gap:3px}
.tip-list li{display:flex;align-items:baseline;gap:var(--s2);min-width:0}.tip-list .t{flex:1;min-width:0}.tip-list .n{margin-left:auto;color:var(--faint);flex:none}
.tip-list code{font-size:12px}.tip-list i{color:var(--muted)}
.gx-play{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s2) var(--s3);padding:10px var(--s4) var(--s3);border-top:1px solid var(--line);font-size:12px;color:var(--muted)}
.gx-tl{position:relative;flex:1 1 200px;min-width:120px;height:22px;cursor:pointer;border-radius:3px}
.gx-tl::before{content:"";position:absolute;left:0;right:0;top:50%;height:1px;background:var(--line)}
.gx-tl i{position:absolute;top:6px;width:1.5px;height:10px;margin-left:-.75px;background:color-mix(in oklch,var(--flow-2) 70%,var(--panel));border-radius:1px}
.gx-tl i.err{background:var(--err)}
.gx-tl b{position:absolute;top:1px;bottom:1px;width:2px;margin-left:-1px;background:var(--flow-4);border-radius:1px}
.gx-tl:focus-visible{outline-offset:2px}
.gx-play .what{flex-basis:100%}
.gx-scrim{display:none}
@media (max-width:900px){.gx,.gx.undocked{grid-template-columns:minmax(0,1fr)}
.gx-drawer,.gx.undocked>.gx-drawer{display:block;position:fixed;z-index:5;top:0;bottom:0;left:0;width:min(320px,86vw);max-height:none;border-radius:0 8px 8px 0;border-left:0;
background:var(--raised);transform:translateX(-104%);visibility:hidden;transition:transform .2s ease-out,visibility 0s linear .2s}
.gx.drawer-open .gx-drawer{transform:none;visibility:visible;transition:transform .2s ease-out}
.gx-dh .icon-btn{display:inline-flex}
.gx-scrim{display:block;position:fixed;inset:0;z-index:4;background:rgb(7 17 10 / .6);opacity:0;pointer-events:none;transition:opacity .2s ease-out}
.gx.drawer-open .gx-scrim{opacity:1;pointer-events:auto}
.gx-legend{margin-left:0;flex-basis:100%}}
@media (max-width:480px){.gx-head,.gx-play{padding-left:var(--s3);padding-right:var(--s3)}.gx-canvas{padding:var(--s3)}}
/* Live tab: every graph holding work, drawn whole, packed by its natural width so small graphs share a row. The one
   saturated thing in a panel is the node a worker is on now (Brand Green, a breathing ring, its issue numbers);
   resting issues are quiet counts, and edges warm toward the flow hue with the last half hour's moves. */
main:has(.lv){max-width:none}
.lv{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--s4)}
.lv-band{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s2) var(--s5);padding:2px var(--s1)}
.lv-now{margin:0;display:flex;flex-wrap:wrap;gap:2px var(--s4);color:var(--muted)}
.lv-now b{font-size:17px;font-weight:300;color:var(--strong);margin-right:4px;letter-spacing:-.01em}
.lv-legend .lg-live{fill:var(--accent-low);stroke:var(--brand);stroke-width:1.5}
.lv-legend .lg-rest{fill:var(--chip);stroke:color-mix(in oklch,var(--text) 30%,var(--line))}
.lv-legend .lg-warm{stroke:var(--flow-3);stroke-width:2.5;stroke-linecap:round;opacity:.75}
.lv-notes{flex-basis:100%;display:grid;gap:4px;font-size:12px;color:var(--muted)}.lv-notes p{margin:0}
.lv-grid{display:flex;flex-wrap:wrap;gap:var(--s4);align-items:stretch}
.lv-grid>.calm{flex:1 1 100%}
.lv-graph{flex:1 1 auto;max-width:100%;min-width:0;padding:0;display:flex;flex-direction:column;transition:border-color .4s ease-out}
.lv-graph.on{border-color:color-mix(in srgb,var(--brand) 40%,var(--line))}
.lv-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px var(--s3);padding:var(--s3) var(--s4) 0}
.lv-title{margin:0;font:600 14px/1.3 var(--mono);color:var(--strong)}
.lv-graph.on .lv-title{color:var(--label)}
.lv-figs{display:flex;flex-wrap:wrap;gap:2px var(--s3);font-size:12px;color:var(--muted)}
.lv-figs b{font-weight:600;color:var(--strong);margin-right:3px}
.lv-on{display:inline-flex;align-items:baseline}.lv-on b{color:var(--label)}
.lv-beat{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--brand);margin-right:6px;align-self:center}
@media (prefers-reduced-motion:no-preference){.lv-beat{animation:sheen 2.4s ease-in-out infinite}}
.lv-open{margin-left:auto;font-size:12px}
.lv-about{margin:2px 0 0;padding:0 var(--s4);font-size:12px;color:var(--faint);max-width:90ch;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden}
.lv-canvas{flex:1;display:flex;align-items:center;padding:26px var(--s4) var(--s3);overflow-x:auto;scrollbar-width:thin;scrollbar-color:var(--bar) transparent}
.lv-canvas .gx-svg{max-width:100%;height:auto;margin:0 auto}
.lv .g-node.still .nm{fill:var(--muted)}
.lv .g-node.warm .body{stroke:color-mix(in oklch,var(--flow-3) calc(var(--heat) * 100%),color-mix(in oklch,var(--text) 22%,var(--line)));stroke-width:calc(1px + var(--heat) * 1px)}
.lv .g-node.live .body{fill:var(--accent-low);stroke:var(--brand);stroke-width:2}
.lv .g-node.live .g-ring{stroke:var(--brand);stroke-width:1.5;opacity:.6}
@media (prefers-reduced-motion:no-preference){.lv .g-node.live .g-ring{animation:lv-breathe 2.6s cubic-bezier(.16,1,.3,1) infinite}}
@keyframes lv-breathe{0%{opacity:.75;transform:scale(1)}75%,100%{opacity:0;transform:scale(1.12,1.3)}}
.lv .g-edge.warm{stroke:color-mix(in oklch,var(--flow-3) calc(20% + var(--heat) * 80%),color-mix(in oklch,var(--muted) 62%,var(--panel)))}
.lv .g-badge circle{fill:var(--chip);stroke:color-mix(in oklch,var(--text) 32%,var(--line));stroke-width:1}
.lv .g-badge text{fill:var(--strong)}
.lv .g-badge.human circle{fill:color-mix(in srgb,var(--warn) 22%,var(--panel));stroke:var(--warn)}
.lv-flag rect{fill:var(--brand);transition:fill .15s ease-out}.lv-flag text{font:600 10.5px var(--mono);fill:var(--on-brand);pointer-events:none}
.lv-flag.more rect{fill:var(--accent-low)}.lv-flag.more text{fill:var(--label)}
a.lv-flag{cursor:pointer;outline:none}a.lv-flag:hover rect{fill:var(--label)}a.lv-flag:focus-visible rect{stroke:var(--strong);stroke-width:2}
.lv-quiet{margin:0;display:flex;flex-wrap:wrap;align-items:baseline;gap:2px var(--s3);padding:var(--s2) var(--s1) 0;border-top:1px solid var(--line);font-size:12px}
.lv-quiet[hidden]{display:none}
@media (max-width:480px){.lv-head{padding:var(--s3) var(--s3) 0}.lv-about{padding:0 var(--s3)}.lv-canvas{padding:26px var(--s3) var(--s3)}}
@media (prefers-reduced-motion:reduce){.gx-drawer,.gx.drawer-open .gx-drawer,.gx-scrim,.gx-tip,.mark,.tab,.row,.btn,.dd-btn,.icon-btn{transition:none}}
/* ---- Shell: a teal rail for the three jobs, then the census and the timeline over whichever view is open. ---- */
body{font-size:13.5px;display:grid;grid-template-columns:76px minmax(0,1fr);height:100vh;overflow:hidden}
#rail{background:var(--shell);color:var(--shell-ink);display:flex;flex-direction:column;align-items:center;gap:6px;padding:14px 0 12px;height:100vh;position:relative;z-index:3}
#rail .mark{width:28px;height:28px;margin-bottom:16px;color:var(--shell-ink)}
body[data-health=warn] #rail .mark{color:#f6c063}body[data-health=err] #rail .mark{color:#ff9a8f}body.down #rail .mark{color:var(--shell-faint)}
.nav{appearance:none;border:0;background:none;width:62px;padding:8px 0 7px;border-radius:6px;display:grid;justify-items:center;gap:1px;font:inherit;font-size:11px;color:var(--shell-faint);cursor:pointer;transition:background-color .15s ease-out,color .15s ease-out}
.nav b{font-size:18px;font-weight:600;line-height:1.2;color:var(--shell-ink);font-variant-numeric:tabular-nums}
.nav:hover{background:rgba(255,255,255,.08);color:var(--shell-ink)}
.nav[aria-current=page]{background:rgba(255,255,255,.16);color:#fff}
.nav:focus-visible{outline:2px solid #fff;outline-offset:-2px}
.nav .lamp{width:12px;height:12px;margin:5px 0 4px;border-radius:50%;background:var(--shell-faint)}
.nav .lamp.ok{background:#8fdba6}.nav .lamp.warn{background:#f6c063}.nav .lamp.err{background:#ff8a7f}
.nav b.attn{color:#ffd28a}
#rail .foot{margin-top:auto;font-size:11px;line-height:1.35;color:var(--shell-faint);text-align:center;padding:0 4px}
#rail .foot b{display:block;color:var(--shell-ink);font-weight:500}
#app{min-width:0;height:100vh;display:grid;grid-template-rows:auto auto auto minmax(0,1fr)}
#top{position:static;border:0}
/* Census: the verdict sentence, then one cell per number, each with a single definition on hover. */
.census{display:grid;grid-template-columns:minmax(300px,2.4fr) repeat(7,minmax(92px,1fr));background:var(--panel);border-bottom:1px solid var(--line)}
.verdict{padding:12px 20px;display:grid;align-content:center;gap:2px;min-width:0}
.verdict strong{font-size:19px;font-weight:600;letter-spacing:-.012em;line-height:1.2;color:var(--strong);text-wrap:balance}
.verdict span{color:var(--muted);font-size:12.5px;line-height:1.4}
.verdict.waiting strong{color:var(--warn)}.verdict.down strong,.verdict.warn strong{color:var(--err)}.verdict.working strong{color:var(--ok)}
.cell{appearance:none;border:0;border-left:1px solid var(--line);background:none;font:inherit;color:inherit;text-align:left;padding:11px 14px 10px;display:grid;align-content:center;gap:1px;min-width:0;cursor:pointer;transition:background-color .15s ease-out}
.cell:hover{background:color-mix(in srgb,var(--brand) 6%,transparent)}.cell:focus-visible{outline-offset:-2px}
.cell .k{font-size:11.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cell .v{font-size:24px;font-weight:600;line-height:1.15;color:var(--strong);white-space:nowrap}
.cell .v small{font-size:12px;font-weight:400;color:var(--muted);margin-left:4px}
.cell .s{font-size:11.5px;color:var(--faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cell.attn .v{color:var(--err)}.cell.amber .v{color:var(--warn)}.cell.zero .v{color:var(--faint);font-weight:400}
.truth{display:grid;gap:0}.truth:empty{display:none}
.truth>div{display:flex;flex-wrap:wrap;gap:2px 8px;align-items:baseline;padding:7px 20px;font-size:12.5px;border-bottom:1px solid var(--line);background:color-mix(in srgb,var(--warn) 9%,var(--panel));color:var(--text)}
.truth>div.err{background:color-mix(in srgb,var(--err) 10%,var(--panel))}.truth>div.info{background:var(--panel);color:var(--muted)}
.truth b{font-weight:600}
/* Timeline: canopy's own record of the last 24 hours, one lane per kind of event; drag across it to set a window. */
.tl{background:var(--panel);border-bottom:1px solid var(--line);padding:8px 20px 6px}
.tl-h{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 14px;font-size:12.5px;color:var(--muted);margin-bottom:5px}
.tl-h b{color:var(--strong);font-weight:600}.tl-h .tl-sp{margin-left:auto}
.tl-h .n{color:var(--strong);font-weight:600}.tl-h .n.err{color:var(--err)}
.tl-body{position:relative;user-select:none;touch-action:none}
.lane{display:grid;grid-template-columns:96px minmax(0,1fr);align-items:center;height:19px;font-size:11.5px;color:var(--muted)}
.track{position:relative;height:13px;background:color-mix(in srgb,var(--bar) 30%,transparent);border-radius:3px;overflow:hidden}
.track i{position:absolute;top:2px;height:9px;border-radius:2px;min-width:2px}
.track .tick{top:3px;height:7px;width:1px;min-width:1px;background:color-mix(in srgb,var(--brand) 35%,transparent);border-radius:0}.track .tick.bad{background:var(--err);width:2px;top:1px;height:11px}
.track .span{background:var(--brand)}.track .span.live{background:var(--flow-2)}
.track .mk{width:3px;min-width:3px}.track .mk.merged{background:var(--ok)}.track .mk.asked{background:var(--warn)}.track .mk.error{background:var(--err)}.track .mk.warn{background:var(--warn);opacity:.7}
.track .gh{background:color-mix(in srgb,var(--err) 40%,transparent)}
.track .unrec{position:absolute;left:0;top:0;bottom:0;background:repeating-linear-gradient(135deg,color-mix(in srgb,var(--bar) 60%,transparent) 0 2px,transparent 2px 6px)}
.axis{position:relative;margin-left:96px;height:15px;font-size:10.5px;color:var(--faint)}.axis span{position:absolute;transform:translateX(-50%);white-space:nowrap}
.tl-win{position:absolute;top:-3px;bottom:-3px;border:2px solid var(--brand);border-radius:4px;background:color-mix(in srgb,var(--brand) 9%,transparent);pointer-events:none}
.tl-hit{position:absolute;left:96px;right:0;top:0;bottom:0;cursor:crosshair}
.tl.closed .tl-body,.tl.closed .axis{display:none}.tl.closed{padding-bottom:7px}.tl.closed .tl-h{margin:0}
#main{overflow:auto;min-height:0;padding:var(--s4) 20px var(--s5);display:grid;align-content:start;grid-auto-rows:max-content;gap:var(--s4);max-width:none}
#main.board-view{padding:0;overflow:hidden;display:block}
section{border-radius:8px}
/* Debug: the drill-downs, underlined tabs on one rule. */
.subnav{display:flex;flex-wrap:wrap;gap:0 var(--s1);align-items:center;border-bottom:1px solid var(--line)}
.subnav .tab{border-radius:0;padding:6px 10px;margin-bottom:-1px;border-bottom:2px solid transparent;transition:color .15s ease-out,border-color .15s ease-out}
.subnav .tab:hover{background:none;border-bottom-color:var(--bar)}.subnav .tab[aria-selected=true]{background:none;color:var(--strong);font-weight:500;border-bottom-color:var(--brand)}
.subnav .tab .count{background:var(--chip)}
/* Board: the inbox as rows of acuity edge, item, waiting clock and its one next action, beside the selected item. */
/* Both columns fill #main and scroll on their own: #main is overflow:hidden, so anything taller than it would be
   scrolled out of reach by a focus() and could not be scrolled back. */
.ib{display:grid;grid-template-columns:minmax(380px,46%) minmax(0,1fr);grid-template-rows:minmax(0,1fr);align-items:stretch;height:100%;gap:0}
.ib-side{display:flex;flex-direction:column;min-height:0;background:var(--panel);border-right:1px solid var(--line)}
.ib-side>*,.ib-list>*{flex:none}
.ib-list{display:contents}
.ib-list>ul,.ib-list>.calm{flex:1 1 0;overflow:auto;min-height:0;scrollbar-width:thin}
.ib-list.attn,.ib-side section{border:0;border-radius:0;padding:0;background:none}
.ib-tools{padding:8px 14px}
.ib-group{border-top:0;border-bottom:1px solid var(--line);background:var(--bg);color:var(--label);font-weight:600;padding:7px 16px 5px;position:sticky;top:0;z-index:1}
.row{display:grid;grid-template-columns:7px minmax(0,1fr) auto auto;gap:0;align-items:center;padding:0;min-height:56px;border-top:0;border-bottom:1px solid var(--line)}
.row .ac{align-self:stretch;background:var(--ac-none)}
.ac-critical{background:var(--ac-critical)!important}.ac-high{background:var(--ac-high)!important}.ac-medium{background:var(--ac-medium)!important}.ac-low{background:var(--ac-low)!important}
.row-main{display:grid;gap:2px;padding:8px 12px 8px 13px;min-width:0}
.row-t{-webkit-line-clamp:1;font-weight:500}
.row .meta{font-size:12px}
.row .clock{font-size:13.5px;font-weight:600;color:var(--text);padding:0 12px;white-space:nowrap;text-align:right;min-width:54px}
.clock.amber{color:var(--warn)}.clock.red{color:var(--err)}
.row-act{padding-right:12px}
.row.acted{opacity:.55}.row.acted .row-t::after{content:" · sent";color:var(--ok);font-weight:500}
.act{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:4px 13px;border-radius:6px;border:1px solid var(--brand);background:var(--panel);color:var(--brand);font:inherit;font-size:12.5px;font-weight:600;white-space:nowrap;cursor:pointer;text-decoration:none;transition:background-color .15s ease-out,color .15s ease-out}
.act:hover{background:color-mix(in srgb,var(--brand) 10%,var(--panel));text-decoration:none}
.act.pri{background:var(--brand);color:var(--on-brand)}.act.pri:hover{background:color-mix(in srgb,var(--brand) 85%,#000)}
.act.quiet{border-color:var(--line);color:var(--muted)}.act.quiet:hover{color:var(--strong);border-color:var(--bar)}
.act.danger{border-color:color-mix(in srgb,var(--err) 50%,var(--line));color:var(--err)}
.act[disabled]{opacity:.55;cursor:progress}
.row[aria-selected=true]{background:var(--accent-low)}
.ib-pane{position:static;max-height:none;height:100%;overflow:auto;padding:22px 28px 32px}
.keys{padding:7px 16px;border-top:1px solid var(--line);margin:0;background:var(--panel)}
h2.pane-title{font-size:22px;font-weight:600;letter-spacing:-.015em}.pane-title .faint{font-weight:400}
/* The act block: what resolves the item, first in the pane. */
.actbox{margin-top:var(--s4);padding:14px 16px;border:1px solid var(--line);border-radius:12px;background:var(--panel)}
.actbox h3{margin:0 0 4px;font-size:14px;font-weight:600;color:var(--strong)}
.actbox p{margin:0 0 10px;color:var(--muted);max-width:70ch}
.actbox .ask-q{font-size:14px;line-height:1.55;color:var(--strong);max-width:70ch;margin:0 0 10px}
.actbox.ask-steps .ask-q ol,.actbox.ask-steps .ask-q ul{padding-inline-start:22px}.actbox.ask-steps .ask-q li+li{margin-top:4px}
.actbox .ask-text{color:var(--text)}
.ask-opts{margin:0 0 10px;padding-inline-start:22px;max-width:70ch}.ask-opts li{padding:3px 0;overflow-wrap:anywhere}.ask-opts li+li{border-top:1px solid var(--line)}
.ask-opts b{font-weight:600;color:var(--strong)}.ask-opts span{display:block;font-size:13px;color:var(--muted)}
.actbox .ask-rec{color:var(--text);overflow-wrap:anywhere}.actbox .ask-rec b{font-weight:600;color:var(--strong)}
.actbox .ask-after{font-size:13px;color:var(--muted)}
.ask-more{margin:-4px 0 10px;font-size:13px}.ask-more summary{cursor:pointer;color:var(--link);width:max-content}.ask-more summary:hover{text-decoration:underline}
.ask-more[open]>summary{margin-bottom:6px}.ask-more .md{font-size:13px;color:var(--muted)}
.actbox textarea{width:100%;min-height:84px;resize:vertical;border:1px solid var(--line);border-radius:8px;padding:9px 11px;font:inherit;line-height:1.5;color:var(--text);background:var(--bg)}
.actbox textarea:focus{outline:2px solid var(--brand);outline-offset:0;border-color:transparent}
.actrow{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px}
.actrow .hint{margin-left:auto;font-size:12px;color:var(--faint)}
.actmsg{margin-top:10px;font-size:12.5px}.actmsg.ok{color:var(--ok)}.actmsg.err{color:var(--err)}.actmsg.pending{color:var(--muted)}
/* Status: the loop as a wall display. */
.st-head h1{margin:0;font-size:30px;font-weight:600;letter-spacing:-.02em;line-height:1.15;color:var(--strong);text-wrap:balance}
.st-head p{margin:6px 0 0;color:var(--muted);font-size:14.5px;max-width:78ch}
.st-head.waiting h1{color:var(--warn)}.st-head.down h1,.st-head.warn h1{color:var(--err)}
.flow6{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));padding:0;overflow:hidden}
.stage{appearance:none;border:0;border-left:1px solid var(--line);background:none;font:inherit;color:inherit;text-align:left;padding:14px 16px;display:grid;gap:2px;align-content:start;cursor:pointer;min-width:0}
.stage:first-child{border-left:0}.stage:hover{background:color-mix(in srgb,var(--brand) 5%,transparent)}.stage:focus-visible{outline-offset:-2px}
.stage .k{font-size:12.5px;color:var(--muted)}.stage .v{font-size:36px;font-weight:600;line-height:1.1;color:var(--strong)}.stage .v small{font-size:15px;color:var(--muted);font-weight:400}
.stage .s{font-size:12px;color:var(--faint)}.stage.hot{background:color-mix(in srgb,var(--warn) 9%,var(--panel))}.stage.hot .v{color:var(--warn)}
.spark{display:flex;align-items:flex-end;gap:2px;height:30px;margin-top:10px}.spark i{flex:1;min-height:1px;background:color-mix(in srgb,var(--brand) 55%,transparent);border-radius:1px 1px 0 0}
.stage.hot .spark i{background:color-mix(in srgb,var(--warn) 60%,transparent)}
.spark-note{font-size:11px;color:var(--faint);margin-top:4px}
.st-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 40px}
section.st-sec{background:none;border:0;border-top:1px solid var(--line);border-radius:0;padding:14px 0 18px}
.st-sec .fig{padding:0}.st-note{margin:8px 0 0;font-size:12px;color:var(--faint)}
.flowt{display:grid;border-top:1px solid var(--line)}
.flowr{appearance:none;border:0;border-bottom:1px solid var(--line);background:none;font:inherit;color:inherit;text-align:left;cursor:pointer;display:grid;grid-template-columns:150px 90px 170px minmax(160px,240px) minmax(0,1fr);gap:16px;align-items:center;min-height:46px;padding:4px 8px}
.flowr:hover{background:color-mix(in srgb,var(--brand) 5%,transparent)}.flowr:focus-visible{outline-offset:-2px}
.flowr.hot{background:color-mix(in srgb,var(--warn) 8%,transparent)}.flowr.hot .fl-n{color:var(--warn)}
.fl-l{font-weight:600;color:var(--strong)}.fl-n{font-size:22px;font-weight:600;color:var(--strong)}.fl-o{font-size:12.5px;color:var(--muted)}.fl-d{font-size:12px;color:var(--faint)}
.fl-s .spark{margin:0;height:26px}
.bars7{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:8px;align-items:end;height:110px;font-size:11.5px;text-align:center;color:var(--faint)}
.bars7>div{display:grid;gap:3px;align-content:end;height:100%}.bars7 i{display:block;background:var(--brand);border-radius:3px 3px 0 0;min-height:1px}.bars7 b{font-size:12px;color:var(--strong);font-weight:600}
.agebar{display:flex;height:26px;border-radius:6px;overflow:hidden;margin:4px 0 10px;background:var(--chip)}.agebar i{display:block}
.ci-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;padding:7px 0;border-top:1px solid var(--line);font-size:12.5px}.ci-row:first-of-type{border-top:0}
@media (max-width:1280px){.census{grid-template-columns:minmax(260px,2fr) repeat(4,minmax(86px,1fr))}.census .cell.c-opt{display:none}}
@media (max-width:1100px){.flow6{grid-template-columns:repeat(3,minmax(0,1fr))}.stage:nth-child(4){border-left:0}.stage:nth-child(n+4){border-top:1px solid var(--line)}}
@media (max-width:900px){.ib{grid-template-columns:minmax(0,1fr)}.ib.open>.ib-side,.ib:not(.open)>.ib-pane{display:none}.st-grid{grid-template-columns:minmax(0,1fr)}}
@media (max-width:760px){.flowr{grid-template-columns:minmax(0,1fr) auto}.fl-o,.fl-s{display:none}
body{display:block;height:auto;overflow:auto;padding-bottom:64px}
#rail{position:fixed;left:0;right:0;bottom:0;top:auto;height:58px;flex-direction:row;justify-content:space-around;padding:0 8px}#rail .mark,#rail .foot{display:none}
.nav{width:auto;flex:1;grid-auto-flow:column;justify-content:center;gap:6px;align-items:center;font-size:12px}.nav b{font-size:15px}.nav .lamp{margin:0}
#app{height:auto;display:block}.census{grid-template-columns:repeat(2,minmax(0,1fr))}.verdict{grid-column:1/-1;border-bottom:1px solid var(--line)}.cell{border-top:1px solid var(--line)}.census .cell:nth-child(even){border-left:0}
.tl{display:none}#main{overflow:visible;padding:var(--s3)}#main.board-view{height:auto;overflow:visible}.ib{height:auto}.ib-side{display:block}.ib-pane{height:auto;padding:var(--s4)}
.row{grid-template-columns:7px minmax(0,1fr) auto}.row-act{grid-column:2/-1;padding:0 12px 10px 13px}.flow6{grid-template-columns:repeat(2,minmax(0,1fr))}.stage:nth-child(odd){border-left:0}.stage:nth-child(n+3){border-top:1px solid var(--line)}}
@media (prefers-reduced-motion:reduce){.nav,.cell,.act,.stage{transition:none}}
`

const JS = `
${INLINED}
const $ = (id) => document.getElementById(id)
const RING = '${RING}'
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) el.setAttribute(k, v)
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k))
  return el
}
const ring = (cls) => { const el = h('span', { class: cls, 'aria-hidden': 'true' }); el.innerHTML = RING; return el }
const link = (url, text) => (/^https:\\/\\//.test(url || '') ? h('a', { href: url, target: '_blank', rel: 'noopener' }, text) : h('span', {}, text))
const section = (title, n, ...kids) => h('section', {}, h('h2', {}, title, n == null ? null : h('span', { class: 'n' }, n)), ...kids)
let traceIdx = {}
let costFlagUsd = null
const traceLink = (repo, issue) => {
  const id = repo && issue ? traceIdx[repo + '#' + issue] : null
  return id ? h('a', { href: '#traces/' + id, title: 'Open the newest trace for this issue' }, 'trace') : null
}
// A link part of a model: { url, text } drawn as a link; plain text as itself.
const part = (x) => (x && typeof x === 'object' ? link(x.url, x.text) : x)

function header(s, now) {
  const m = headerOf(s, now), c = m.cambium
  const kids = [h('h1', {}, ring('mark'), 'canopy')]
  if (c) {
    kids.push(h('span', { class: 'pill ' + c.tone }, c.mode))
    kids.push(h('span', { class: 'muted' }, c.host))
    kids.push(h('span', { class: c.stale ? 'warn' : 'muted' }, c.tick))
    if (c.next) kids.push(h('span', { class: 'faint' }, c.next))
  }
  kids.push(h('span', { class: 'faint', style: 'margin-left:auto', title: m.readTitle }, m.read))
  return h('header', {}, kids)
}

const banners = (s, now) => bannersOf(s, now).map((b) =>
  h('div', { class: 'banner' + (b.tone ? ' ' + b.tone : ''), 'data-queues': b.queues ? '' : null }, b.lead ? h('b', {}, b.lead) : null, b.parts.map(part)))

function summary(d) {
  const m = summaryOf(d)
  const stats = h('div', { class: 'stats' }, m.stats.map((x) =>
    h('span', { class: 'stat' }, h('b', {}, x.v), h('span', { class: 'muted' }, x.label), x.extra ? h('span', { class: 'faint' }, ' ' + x.extra) : null)))
  const steps = h('div', { class: 'steps' }, m.steps.length ? m.steps.map((st) =>
    h('span', { class: 'pill ' + st.tone, title: st.title }, st.name, ' ', h('span', { class: 'faint' }, st.took))) : h('span', { class: 'empty' }, 'no steps recorded for this tick'))
  const errs = m.errors.map((e) => h('div', { class: 'err mono' }, e))
  return section('Last tick', null, steps, errs, stats,
    h('p', { class: 'st-note' }, "cambium's own counts: its intake includes parked (wait:*) issues, which the census counts as Parked."))
}

// Each repo cambium reads: whether its last read worked, the GraphQL budget left, and its watched workflows.
function repos(d, now) {
  const rows = repoRows(d, now).map((r) => {
    const b = r.budget
    const watch = r.watch.length ? h('ul', { class: 'watch' }, r.watch.map((w) =>
      h('li', {}, h('span', { class: 'pill ' + w.tone, title: w.title }, { green: 'passing', red: 'failing' }[w.word] || w.word), ' ',
        w.url ? link(w.url, w.name) : h('span', {}, w.name),
        w.issue ? [' · ', link(w.issue.url, w.issue.text)] : null,
        w.checked ? h('span', { class: 'faint' }, w.checked) : null,
        w.error ? h('span', { class: 'warn', title: w.error }, ' · ' + w.error) : null))) : h('span', { class: 'faint' }, 'none')
    return h('tr', {}, h('td', {}, link(r.url, r.slug)), h('td', {}, h('span', { class: 'pill ' + r.read.tone, title: r.read.title }, r.read.word)),
      h('td', {}, h('span', { class: b.faint ? 'faint' : null, title: b.title }, b.text, b.reset ? h('span', { class: 'faint' }, b.reset) : null)), h('td', {}, watch))
  })
  if (!rows.length) return section('Repositories', 0, h('div', { class: 'empty' }, 'cambium lists no repositories'))
  return section('Repositories', rows.length, h('div', { class: 'scroll', tabindex: 0, 'aria-label': 'Repositories table' }, h('table', {},
    h('thead', {}, h('tr', {}, ['repo', 'last read', 'GraphQL budget', 'watched workflows'].map((t) => h('th', {}, t)))),
    h('tbody', {}, rows))))
}

function item(i, multi, now) {
  return h('li', {},
    link(i.url, h('span', { class: 't', title: i.title }, h('span', { class: 'faint' }, '#' + i.number + ' '), i.title)),
    h('div', { class: 'meta' },
      multi ? h('span', {}, i.repo) : null,
      i.why ? h('span', { class: 'warn' }, 'why:' + i.why) : null,
      i.priority ? h('span', {}, 'priority:' + i.priority) : null,
      costChip(i.cost),
      h('span', { class: 'faint' }, ago(i.updatedAt || i.createdAt, now)),
      traceLink(i.repo, i.number)))
}

// A parked intake issue: why it waits (the defer reason and when it is due, or its open blockers).
function waitItem(i, multi, now) {
  const w = waitOf(i, now)
  return h('li', {},
    link(i.url, h('span', { class: 't', title: i.title }, h('span', { class: 'faint' }, '#' + i.number + ' '), i.title)),
    h('div', { class: 'meta' },
      h('span', { class: 'pill' }, w.kind),
      w.blocked
        ? h('span', {}, 'by', w.blockers.length ? w.blockers.map((b) => [' ', link(b.url, h('span', { title: b.title }, '#' + b.number))]) : h('span', { class: 'faint' }, ' (blockers closed; triage next tick)'))
        : w.when ? h('span', { title: w.until }, w.when) : null,
      w.on ? h('span', { title: 'Triaged again as soon as this run completes' }, 'on ' + w.on) : null,
      multi ? h('span', {}, i.repo) : null,
      prio(i.priority),
      costChip(i.cost),
      traceLink(i.repo, i.number)),
    w.reason ? h('div', { class: 'why-wait', title: w.reasonFull }, w.reason) : null)
}

const list = (xs, render, multi, now) => xs.length ? h('ul', {}, xs.map((x) => render(x, multi, now))) : h('div', { class: 'empty' }, 'empty')

function inbox(s, now) {
  const gh = s.github, calm = inboxCalm(gh)
  if (calm) return [h('section', { class: 'calm' }, ring('wm'), h('p', {}, h('b', {}, calm.title)), h('p', { class: 'muted' }, calm.text,
    calm.queue ? h('button', { class: 'linkish', type: 'button', 'data-go': 'queue' }, 'see the queue') : null))]
  return [inboxSplit(gh, isMulti(gh), now)]
}

// Inbox reading pane. The list is the inbox model (inbox.mjs); the pane reads one issue through /api/issue,
// prefetching the rest of the list one at a time so moving through it rarely waits.
const store = {
  get(k, dflt) { try { const v = localStorage.getItem('canopy.' + k); return v == null ? dflt : JSON.parse(v) } catch { return dflt } },
  set(k, v) { try { localStorage.setItem('canopy.' + k, JSON.stringify(v)) } catch {} },
}
const SORTS = [['board', 'Acuity · wait'], ['newest', 'Newest'], ['oldest', 'Oldest'], ['priority', 'Priority']]
let ibSort = SORTS.some(([k]) => k === store.get('inbox.sort')) ? store.get('inbox.sort') : 'board'
let ibTags = new Set([].concat(store.get('inbox.tags', [])).filter((t) => typeof t === 'string'))
let ibSel = null, ibOpen = false, ibShown = [], ibMenu = null
const details = new Map()
const ibHash = (key) => '#inbox/' + key.replace('#', '/')
const DETAIL_FRESH_MS = 15000, DETAIL_RETRY_MS = 15000
const versionOf = (it) => it.updatedAt || it.at

function wantDetail(it) {
  const d = details.get(it.key)
  if (!d) return true
  if (d.loading) return false
  if (d.error && !d.data) return Date.now() - d.at > DETAIL_RETRY_MS
  return d.forV !== versionOf(it) || Date.now() - d.at > DETAIL_FRESH_MS
}

async function loadDetail(it, force) {
  if (!force && !wantDetail(it)) return
  const prev = details.get(it.key) || {}
  details.set(it.key, { ...prev, loading: true })
  if (force && last) render(last)
  const [repo, n] = it.key.split('#')
  let next
  try {
    const r = await fetch('/api/issue/' + repo + '/' + n, { cache: 'no-store' })
    const j = await r.json()
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status)
    next = { data: j.issue, fetchedAt: j.fetchedAt, stale: j.error, error: null }
  } catch (err) {
    next = { data: prev.data || null, fetchedAt: prev.fetchedAt, stale: null, error: (err && err.message) || 'no answer' }
  }
  details.set(it.key, { ...next, loading: false, at: Date.now(), forV: versionOf(it) })
  // Only the item on screen redraws the page; a prefetched neighbour waits quietly in the cache.
  if (last && tab === 'inbox' && it.key === ibSel) render(last)
}

// Read the selected item, then at most the next two, so moving down the list rarely waits. Each read is canopy
// reading cambium's queue view; none reaches GitHub.
let pumping = false
async function pump() {
  if (pumping) return
  pumping = true
  try {
    for (let i = 0; i < 3; i++) {
      const at = Math.max(0, ibShown.findIndex((x) => x.key === ibSel))
      const next = tab === 'inbox' ? ibShown.slice(at, at + 3).find((it) => it && wantDetail(it)) : null
      if (!next) break
      await loadDetail(next)
    }
  } finally { pumping = false }
}

function select(key, how) {
  ibSel = key
  if (how && how.open) ibOpen = true
  history.replaceState(null, '', ibHash(key))
  if (last) render(last)
  if (how && how.focus) focusRow(key)
  if (how && how.open && how.focusPane) $('ib-pane')?.focus({ preventScroll: true })
  const it = ibShown.find((x) => x.key === key)
  if (it) loadDetail(it)
}
const focusRow = (key) => document.querySelector('[data-key="' + CSS.escape(key) + '"]')?.focus({ preventScroll: false })
function move(step, focus) {
  if (!ibShown.length) return
  const at = ibShown.findIndex((x) => x.key === ibSel)
  const i = at < 0 ? 0 : Math.max(0, Math.min(ibShown.length - 1, at + step))
  if (ibShown[i].key !== ibSel || focus) select(ibShown[i].key, { focus })
}
const selectedUrl = () => {
  const it = ibShown.find((x) => x.key === ibSel)
  return (it && it.url) || (details.get(ibSel) && details.get(ibSel).data && details.get(ibSel).data.url) || null
}

const PRIO = { critical: 'prio-critical', high: 'prio-high' }
const prio = (p) => (p ? h('span', { class: PRIO[p] || null }, 'priority:' + p) : null)
// Rows and the pane say what the label means; the label itself stays on hover and in the filters.
const WHY_WORD = { triage: 'triage asked', budget: 'budget spent', approve: 'merge refused', rescue: 'rescue stuck' }
const why = (it) => { const [cls, text] = whyOf(it); const w = it.why && WHY_WORD[it.why]; return h('span', { class: cls, title: text }, w || text) }
// In a row: say why only when the group header doesn't already (a budget beside decisions, a decision among sessions).
const rowWhy = (it, g) => {
  const has = (l) => (it.labels || []).includes(l)
  if (it.why === 'budget' || it.why === 'rescue' || it.kind === 'stranded') return why(it)
  if (g === 'session' && has('ask:decide')) { const l = lensOf(it); return h('span', { class: 'why', title: whyOf(it)[1] }, (l ? l.replace(/^lens:/, '') + ' ' : '') + 'decision') }
  if (g === 'session' && it.cost && it.cost.flagged) return h('span', { class: 'why', title: 'Task spend over the cost flag with no merged PR' }, 'over budget')
  if (g === 'other') return why(it)
  return null
}
// A decision's lens (product | technical), shown next to its why:.
const lens = (it) => { const t = lensOf(it); return t ? h('span', { class: 'muted', title: t + ': the lens /oakgreen:decide frames it with' }, t.replace(/^lens:/, '') + ' decision') : null }

function inboxSplit(gh, multi, now) {
  const all = inboxItems(gh)
  // Grouped by what answering takes (inbox.mjs inboxGroups); the sort holds within each group.
  let viewed = viewOf(all, { sort: ibSort === 'board' ? 'newest' : ibSort, tags: ibTags })
  if (ibSort === 'board') viewed = boardOrder(viewed)
  if (tlWin && tlAsked) viewed = viewed.filter((it) => tlAsked.has(it.key))
  const groups = inboxGroups(viewed)
  const shown = groups.flatMap((g) => g.items)
  ibShown = shown
  const pick = pickSelected(all, shown, ibSel, !!(details.get(ibSel) && details.get(ibSel).data))
  const sel = pick.sel, gone = pick.gone ? details.get(ibSel).data : null
  if (pick.moved) {
    ibSel = pick.key
    if (tab === 'inbox') history.replaceState(null, '', ibSel ? ibHash(ibSel) : '#inbox')
  }

  const facets = facetsOf(all, ibTags)
  const menu = (id, label, summary, on, opts) => h('div', { class: 'dd' + (id === 'sort' ? ' dd-sort' : '') },
    h('button', { type: 'button', class: 'dd-btn' + (on ? ' on' : ''), 'data-menu': id, 'data-fk': 'menu:' + id,
      'aria-expanded': String(ibMenu === id), 'aria-controls': ibMenu === id ? 'menu-' + id : null,
      'aria-label': id === 'sort' ? 'Sort: ' + summary.textContent : null, title: id === 'sort' ? 'Sort order' : null }, id === 'sort' ? null : label, summary),
    ibMenu === id ? h('div', { class: 'menu', id: 'menu-' + id, role: 'group', 'aria-label': label }, opts) : null)
  const filters = filterMenus(facets).map((f) => menu(f.facet, f.name, f.summary == null ? null : h('b', {}, f.summary), f.on > 0, f.opts.map((t) =>
    h('button', { type: 'button', class: 'opt', 'data-tag': t.id, 'data-fk': 'tag:' + t.id, 'aria-pressed': String(t.on), title: t.title },
      h('span', { class: 'bx', 'aria-hidden': 'true' }), h('span', { class: 'lb' }, t.text), h('span', { class: 'n' }, t.n)))))
  const sortLabel = (SORTS.find(([k]) => k === ibSort) || SORTS[0])[1]
  const tools = h('div', { class: 'ib-tools', role: 'toolbar', 'aria-label': 'Filter and sort the inbox' },
    filters.length ? filters : h('span', { class: 'faint' }, 'Nothing to filter by'),
    h('span', { class: 'sep-sort' }),
    menu('sort', 'Sort', h('b', {}, sortLabel), false, SORTS.map(([k, label]) =>
      h('button', { type: 'button', class: 'opt radio', 'data-sort': k, 'data-fk': 'sort:' + k, 'aria-pressed': String(ibSort === k) },
        h('span', { class: 'bx', 'aria-hidden': 'true' }), h('span', { class: 'lb' }, label), h('span')))))
  const active = ibTags.size ? h('div', { class: 'ib-active' },
    chosenTags([...ibTags], facets).map((t) => h('button', { type: 'button', class: 'chip', 'data-tag': t.id, 'data-fk': 'chip:' + t.id, 'aria-label': 'Remove filter ' + t.text },
      t.text, h('span', { class: 'x', 'aria-hidden': 'true' }))),
    h('span', { class: 'ib-count', 'aria-live': 'polite' }, shown.length + ' of ' + all.length + ' · ',
      h('button', { class: 'linkish', type: 'button', 'data-clear': '', 'data-fk': 'clear' }, 'Clear'))) : null

  const focusable = sel ? sel.key : shown[0] && shown[0].key
  const row = (it) => {
    const c = waitClock(it.at, now, it.createdAt), g = groupOf(it), a = actionsOf(g, it)[0], st = acted.get(it.key)
    return h('li', { class: 'row' + (st && st.status === 'ok' ? ' acted' : ''), role: 'option', 'data-key': it.key, 'data-fk': 'row:' + it.key,
        'aria-selected': String(it.key === ibSel), tabindex: it.key === focusable ? 0 : -1 },
      h('span', { class: 'ac ac-' + acuityOf(it), title: it.priority ? 'priority:' + it.priority : 'no priority' }),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-t', title: it.title }, h('span', { class: 'faint' }, '#' + it.number + ' '), it.title),
        h('span', { class: 'meta' }, rowWhy(it, g), g === 'session' && (it.labels || []).includes('ask:decide') ? null : lens(it), costChip(it.cost), multi ? h('span', {}, it.repo.split('/')[1]) : null, traceLink(it.repo, it.number))),
      h('span', { class: 'clock ' + c.tone, title: c.title }, c.text),
      h('span', { class: 'row-act' }, a ? actButton(a, it, true) : null))
  }
  const rows = groups.flatMap((g) => [
    h('li', { class: 'ib-group', role: 'presentation', title: g.hint }, h('span', {}, g.label), h('span', { class: 'n' }, g.items.length)),
    ...g.items.map(row)])
  const side = h('div', { class: 'ib-side' },
    h('section', { class: 'ib-list attn' }, tools, active, rows.length
      ? h('ul', { class: 'ib-rows', role: 'listbox', 'aria-label': 'Inbox' }, rows)
      : h('div', { class: 'calm' }, h('p', {}, h('b', {}, 'Nothing matches these tags.')),
          h('p', {}, h('button', { class: 'linkish', type: 'button', 'data-clear': '', 'data-fk': 'clear-empty' }, 'Clear filters')))),
    rows.length ? h('div', { class: 'keys' }, h('kbd', {}, 'j'), ' ', h('kbd', {}, 'k'), ' move · ', h('kbd', {}, 'r'), ' answer · ', h('kbd', {}, 'o'), ' open on GitHub') : null)

  const d = sel || gone ? details.get(sel ? sel.key : ibSel) : null
  const sig = JSON.stringify([ibSel, sel, gone && gone.updatedAt, traceIdx[ibSel], ago(sel && sel.at, now), acted.get(ibSel) || null,
    d && [d.loading && !d.data, d.error, d.stale, d.data, ago(d.fetchedAt, now),
      d.data && [ago(d.data.createdAt, now), d.data.status && ago(d.data.status.updatedAt, now), d.data.comments.map((c) => ago(c.createdAt, now))]]])
  const old = $('ib-pane')
  const pane = sel || gone ? (old && old.dataset.sig === sig ? null : issuePane(sel, gone, d, multi, now, sig)) : h('section', { class: 'ib-pane calm', id: 'ib-pane' }, ring('wm'), h('p', { class: 'muted' }, 'Pick an item to read it here.'))
  if (tlWin && tlAsked) side.querySelector('.ib-tools')?.after(h('div', { class: 'ib-active' },
    h('button', { type: 'button', class: 'chip', 'data-tlclear': '', 'data-fk': 'tlclear', 'aria-label': 'Stop filtering by the timeline window' },
      'Asked you ' + tlWinText(), h('span', { class: 'x', 'aria-hidden': 'true' })),
    h('span', { class: 'ib-count' }, shown.length + ' of ' + all.length)))
  return { ib: h('div', { class: 'ib' + (ibOpen ? ' open' : ''), id: 'ib' }, side, pane), side, pane }
}

// Figures. A stacked bar is a part-to-whole; its key below names every part with its count.
function stack(parts, colorOf, total, what) {
  if (!total) return h('div', { class: 'stack none', role: 'img', 'aria-label': what + ': none' })
  return h('div', { class: 'stack', role: 'img', 'aria-label': what + ': ' + parts.map((p) => p.label + ' ' + p.n).join(', ') },
    parts.map((p, i) => h('i', { style: '--n:' + p.n + ';--c:' + colorOf(p, i), title: p.label + ': ' + p.n + ' of ' + total + ' (' + pct(p.n, total) + ')' })))
}
const key = (parts, colorOf) => h('div', { class: 'key', 'aria-hidden': 'true' },
  parts.map((p, i) => h('span', {}, h('i', { style: '--c:' + colorOf(p, i) }), p.label, h('b', {}, p.n))))
const colorOf = (p) => p.c

function inboxFigs(st, multi, now) {
  const m = inboxFigures(st, multi, now)
  return h('section', { class: 'figs', 'aria-label': 'Inbox at a glance' },
    h('div', { class: 'fig fig-total' }, h('h3', {}, 'Needs you'),
      h('div', { class: 'big' + (m.total ? ' attn' : '') }, m.total),
      m.oldest ? h('div', { class: 'fig-sub', title: m.oldest.title }, m.oldest.text) : null,
      m.repos ? h('div', { class: 'fig-sub' }, m.repos.map((r, i) => [i ? ' · ' : '', h('b', {}, r.n), r.owner])) : null),
    h('div', { class: 'fig' }, h('h3', {}, 'Reason'), stack(m.reasons, colorOf, m.total, 'Reasons'), key(m.reasons, colorOf)),
    h('div', { class: 'fig' }, h('h3', {}, 'Priority'), stack(m.priorities, colorOf, m.total, 'Priorities'), key(m.priorities, colorOf)),
    h('div', { class: 'fig' }, h('h3', { title: "By when the issue was opened: GitHub doesn't say when it entered the inbox" }, 'Opened', h('span', {}, 'issue age')),
      h('div', { class: 'hist', role: 'img', 'aria-label': m.openedLabel },
        m.opened.map((p) => h('div', { class: 'hcol', title: p.title },
          h('b', { class: p.n ? null : 'zero' }, p.n),
          h('span', { class: 'hb' }, p.px ? h('i', { style: 'height:' + p.px + 'px' }) : null),
          h('span', {}, p.label))))))
}

// The Open link beside Copy: runs the command in a terminal through the configured deeplink (canopy's deeplink setting).
const openLink = (url) => (url ? h('a', { class: 'btn', href: url, title: 'Open a terminal running the command' }, 'Open') : null)

// A q:human item cambium wrote a session brief for (cambium briefs.mjs): the command that starts claude in the repo
// with it. Only items with a brief get one (inbox-view.mjs paneParts).
const sessionPart = (b) => h('div', { class: 'part session' },
  h('h3', {}, 'Interactive session', h('span', {}, 'cambium wrote a brief')),
  h('p', { class: 'muted' }, 'Starts claude in the repo, seeded with the issue, its history, the last failure and the approaches already rejected.'),
  h('div', { class: 'cmd' }, h('code', { class: 'mono' }, b.command),
    h('button', { class: 'btn', type: 'button', 'data-copy': b.command, title: 'Copy the command' }, 'Copy'),
    openLink(b.link)),
  h('p', { class: 'faint mono', title: 'The brief' }, b.path))

function issuePane(sel, gone, d, multi, now, sig) {
  const base = sel || gone, repo = base.repo, data = d && d.data
  const url = (sel && sel.url) || gone.url
  const md = (src) => h('div', { class: 'md' }, markdown(src, h, { repo }))
  const comment = (c, extra) => h('article', { class: 'cmt' },
    h('div', { class: 'cmt-head' }, h('b', {}, c.author || 'ghost'), link(c.url, h('span', { title: c.createdAt || '' }, ago(c.createdAt, now))), extra), md(c.body))
  const edited = (c) => (c.updatedAt && c.updatedAt !== c.createdAt ? h('span', { class: 'faint', title: c.updatedAt }, 'edited ' + ago(c.updatedAt, now)) : null)

  const m = paneHead(sel, data, now, d && d.fetchedAt)
  const head = h('div', { class: 'pane-head' },
    h('button', { class: 'linkish back', type: 'button', 'data-back': '', 'data-fk': 'back' }, 'Back to the inbox'),
    h('h2', { class: 'pane-title', id: 'pane-title' }, h('span', { class: 'faint' }, '#' + base.number + ' '), base.title),
    h('div', { class: 'meta' },
      sel ? why(sel) : h('span', { class: m.why[0] }, m.why[1]), m.lens ? lens(sel) : null, prio(sel ? sel.priority : null), costChip(sel && sel.cost),
      multi ? h('span', {}, repo) : null,
      m.opened ? h('span', {}, 'opened by ', h('b', {}, m.opened.author), ' ', h('span', { class: 'faint', title: m.opened.at }, m.opened.ago)) : null,
      m.moved ? h('span', { class: 'faint', title: m.moved.at }, m.moved.text) : null,
      m.read ? h('span', { class: 'faint', title: m.read.title }, m.read.text) : null),
    h('div', { class: 'actions' },
      /^https:\\/\\//.test(url || '') ? h('a', { class: 'act quiet', href: url, target: '_blank', rel: 'noopener' }, 'Open on GitHub') : null,
      m.pr ? h('span', { class: 'muted' }, 'closed PR ', link(m.pr.url, m.pr.text), ' ', h('span', { class: 'faint mono' }, m.pr.branch)) : null,
      traceLink(repo, base.number)))

  const PART = {
    gone: () => h('div', { class: 'banner warn part' }, h('b', {}, 'No longer in the inbox. '), "It has left q:human (or is no longer stranded). Showing it as last read; it won't refresh here."),
    // A decision (ask:decide): the /oakgreen:decide command and how far it has got (decide.mjs). Above any brief.
    decide: () => decidePart(sel, h, link, openLink),
    session: (p) => sessionPart(p),
    cost: (p) => h('div', { class: 'banner warn part' }, h('b', {}, 'Session candidate: '), p.text),
    stranded: (p) => h('div', { class: 'banner warn part' }, h('b', {}, 'Stranded: '), p.text),
    error: (p) => h('div', { class: 'banner err part' }, h('b', {}, p.lead), p.error, p.shown, h('button', { class: 'linkish', type: 'button', 'data-retry': '', 'data-fk': 'retry' }, 'Try again')),
    stale: (p) => h('div', { class: 'banner warn part' }, h('b', {}, 'Old copy: '), p.error, p.shown),
    reading: (p) => h('p', { class: 'faint part' }, p.text),
    // Collapsed to start: the status log is long and the description is what a reader comes for. render() keeps it open across polls.
    status: () => h('details', { class: 'part' }, h('summary', {}, h('h3', {}, 'cambium status', edited(data.status) || h('span', { title: data.status.createdAt || '' }, ago(data.status.createdAt, now)))),
      h('div', { class: 'status' }, md(data.status.body))),
    description: (p) => h('div', { class: 'part' }, h('h3', {}, 'Description'), p.empty ? h('p', { class: 'faint' }, 'No description.') : md(data.body)),
    comments: (p) => h('div', { class: 'part' }, h('h3', {}, 'Comments', h('span', {}, p.count)),
      p.earlier ? h('p', { class: 'faint' }, link(url, p.earlier)) : null,
      data.comments.map((c) => comment(c, edited(c)))),
  }
  const parts = paneParts(sel, gone, d, costFlagUsd, now).map((p) => PART[p.kind](p))
  return h('section', { class: 'ib-pane', id: 'ib-pane', tabindex: -1, 'aria-labelledby': 'pane-title', 'data-sig': sig, 'data-key': base.repo + '#' + base.number },
    head, sel ? actBox(sel, data && data.ask) : null, parts)
}

// ---- Actions: what resolves an item, sent to canopy's server, which writes through graft. ----
// acted: key -> { kind, status: 'pending' | 'ok' | 'err', message, at }; drafts: key -> the answer being written.
const acted = new Map(), drafts = new Map()
let sessionP = null
const session = () => (sessionP ||= fetch('/api/session', { cache: 'no-store' }).then((r) => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))).catch((e) => { sessionP = null; throw e }))
const ACT_WORD = { answer: 'Answer sent', done: 'Marked done', approve: 'Approved', requeue: 'Requeued', close: 'Closed' }
const ACT_NEXT = { answer: 'cambium reads it on its next tick and re-triages.', done: 'cambium wakes it on its next tick.', approve: 'cambium closes it out once the merge lands.', requeue: 'a worker picks it up from q:task.', close: 'it leaves the loop.' }

function actButton(a, it, primary) {
  const st = acted.get(it.key), busy = st && st.status === 'pending'
  const cls = 'act' + (primary && a.kind !== 'close' ? ' pri' : a.kind === 'close' ? ' danger' : primary ? '' : ' quiet')
  if (a.kind === 'session') {
    const cmd = it.decideCommand || (it.brief && it.brief.command), link = it.decideLink || (it.brief && it.brief.link)
    return link ? h('a', { class: cls, href: link, title: a.title + ' (opens a terminal)' }, a.label)
      : h('button', { type: 'button', class: cls, 'data-copy': cmd, title: 'Copy the command: ' + cmd }, 'Copy session')
  }
  return h('button', { type: 'button', class: cls, 'data-act': a.kind, 'data-act-key': it.key, 'data-fk': 'act:' + a.kind + ':' + it.key, title: a.title, disabled: busy ? '' : null }, a.label)
}

// The card leads with what the person is asked (inbox-view.mjs askCard): a decision's question and choices, or a
// chore's steps; then the answer box and the actions. data.ask arrives with the issue read; until then, one sentence.
function actBox(it, ask) {
  const g = groupOf(it), as = actionsOf(g, it), st = acted.get(it.key), c = askCard(g, ask)
  const compose = as.some((a) => a.kind === 'compose')
  const md = (src, cls) => h('div', { class: 'md ' + cls }, markdown(src, h, { repo: it.repo }))
  const ta = compose ? h('textarea', { id: 'answer', 'data-fk': 'answer', 'data-key': it.key, placeholder: c.placeholder, 'aria-label': 'Answer for #' + it.number }) : null
  if (ta) ta.value = drafts.get(it.key) || ''
  const buttons = as.map((a, i) => a.kind === 'compose'
    ? h('button', { type: 'button', class: 'act' + (i === 0 ? ' pri' : ''), 'data-act': 'answer', 'data-act-key': it.key, 'data-fk': 'act:answer:' + it.key, title: a.title, disabled: st && st.status === 'pending' ? '' : null }, 'Send answer')
    : actButton(a, it, i === 0))
  const msg = st ? h('div', { class: 'actmsg ' + st.status, role: 'status' }, st.message) : null
  return h('div', { class: 'actbox part' + (c.steps ? ' ask-steps' : '') },
    h('h3', {}, c.title),
    c.question ? md(c.question, 'ask-q') : c.text ? h('p', { class: 'ask-text' }, c.text) : null,
    c.more ? h('details', { class: 'ask-more' }, h('summary', {}, "cambium's full reason"), md(c.more, 'ask-more-body')) : null,
    c.options.length ? h('ol', { class: 'ask-opts' }, c.options.map((o) => h('li', {}, h('b', {}, o.label), o.detail ? h('span', {}, o.detail) : null))) : null,
    c.recommendation ? h('p', { class: 'ask-rec' }, h('b', {}, 'Recommended: '), c.recommendation) : null,
    c.after ? h('p', { class: 'ask-after' }, c.after) : null,
    ta,
    h('div', { class: 'actrow' }, buttons, compose ? h('span', { class: 'hint' }, h('kbd', {}, '⌘'), ' ', h('kbd', {}, '↵'), ' sends') : null), msg)
}

async function runAct(kind, key) {
  const it = ibShown.find((x) => x.key === key)
  if (!it) return
  const a = actionsOf(groupOf(it), it).find((x) => x.kind === kind)
  if (a && a.confirm && !confirm(a.confirm)) return
  const text = kind === 'answer' ? (drafts.get(key) || '').trim() : ''
  if (kind === 'answer' && !text) { acted.set(key, { kind, status: 'err', message: 'Write an answer first.' }); if (last) render(last); return $('answer')?.focus() }
  acted.set(key, { kind, status: 'pending', message: 'Sending…' })
  if (last) render(last)
  const [repo, n] = key.split('#')
  try {
    const { token } = await session()
    const r = await fetch('/api/action', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json', 'x-canopy-token': token },
      body: JSON.stringify({ repo, number: Number(n), kind, text: text || undefined, pr: it.pr && it.pr.number ? it.pr.number : undefined }) })
    const j = await r.json().catch(() => ({}))
    if (r.status === 403) sessionP = null
    if (!r.ok || j.ok === false) throw new Error(j.error || 'HTTP ' + r.status)
    acted.set(key, { kind, status: 'ok', message: (ACT_WORD[kind] || 'Done') + ' — ' + (ACT_NEXT[kind] || '') + (j.message ? ' (' + j.message + ')' : ''), at: Date.now() })
    if (kind === 'answer') drafts.delete(key)
    pollSoon(500)
  } catch (err) {
    acted.set(key, { kind, status: 'err', message: 'Not done: ' + ((err && err.message) || 'no answer') + '. Check the issue on GitHub before trying again.' })
  }
  if (last) render(last)
}

// Queue tab. The top row is work cambium has in hand (triage, task workers, agent PRs) with how far each has got;
// the row under it is the three queues waiting on it. Both rows share one grid so Triage sits over Intake,
// Running over Task and PRs over Promote: each piece of live work is above the queue it came from.
let traceProg = {}
const SHEEN_MS = 2400
const sheenPhase = () => 'animation-delay:-' + (Date.now() % SHEEN_MS) + 'ms'

function trail(m) {
  if (!m || !m.trail) return null
  const last = m.trail.length - 1
  return h('div', { class: 'trail mono', title: m.trailTitle },
    m.trail.map((n, i) => [i ? h('span', { class: 'sep', 'aria-hidden': 'true' }, '›') : null, i === last ? h('b', {}, n) : h('span', { class: 'faint' }, n)]))
}

function clock(w, ageMs) {
  if (!w) return h('div', { class: 'prog faint' }, 'no worker on this host')
  const c = wallClock(w, ageMs)
  return h('div', { class: 'prog', title: 'Wall clock: ' + dur(c.elapsed) + ' of the ' + dur(w.wallClockMs) + ' a worker may run' },
    h('span', { class: 'bar', role: 'meter', 'aria-label': 'wall clock used', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': c.pct },
      h('i', { class: c.tone || (w.alive ? 'moving' : null), style: 'width:' + c.pct + '%;' + sheenPhase() })),
    h('span', { class: c.tone || null }, dur(c.elapsed)), h('span', { class: 'faint' }, '/ ' + dur(w.wallClockMs)),
    h('span', { class: 'muted' }, 'attempt ' + (w.attempt ?? '–')))
}

function workCard(i, multi, now, w, ageMs) {
  const p = progressOf(traceProg[issueKey(i.repo, i.number)], now)
  return h('li', { class: 'work' },
    link(i.url, h('span', { class: 't', title: i.title }, h('span', { class: 'faint' }, '#' + i.number + ' '), i.orphan ? h('span', { class: 'warn' }, i.title) : i.title)),
    trail(p) || h('div', { class: 'trail faint' }, 'no trace for this run yet'),
    clock(w, ageMs),
    w && w.killedReason ? h('div', { class: 'err' }, 'killed: ' + w.killedReason) : w && !w.alive ? h('div', { class: 'err' }, 'worker exited; cambium reconciles it next tick') : null,
    h('div', { class: 'meta' },
      p && p.errors ? h('span', { class: 'err' }, p.errors) : null,
      i.cost ? costChip(i.cost) : p && p.cost ? h('span', { title: 'This run so far, from its trace' }, p.cost) : null,
      p ? h('span', { class: 'faint', title: p.activeTitle }, p.active) : null,
      prio(i.priority),
      multi ? h('span', {}, i.repo) : null,
      traceLink(i.repo, i.number)))
}

const STAGE_WORD = { done: 'done', now: 'in progress', fail: 'stuck', todo: 'not yet' }

function prCard(p, multi, now) {
  const issue = p.closes[0], prog = issue ? traceProg[issueKey(p.repo, issue)] : null
  const ms = mergeStateOf(p)
  return h('li', { class: 'work' + (p.draft ? ' draft' : '') },
    h('div', { class: 'work-head' },
      link(p.url, h('span', { class: 't', title: p.title }, h('span', { class: 'faint' }, '#' + p.number + ' '), p.title)),
      p.closes.length ? h('span', { class: 'closes faint' }, 'closes', p.closes.map((n) => [' ', link('https://github.com/' + p.repo + '/issues/' + n, '#' + n)])) : null),
    h('ol', { class: 'stages', 'aria-label': 'Progress to merge' },
      stages(p).map(([label, state]) => h('li', { class: 'stg ' + state, title: label + ': ' + STAGE_WORD[state] }, h('i', { style: state === 'now' ? sheenPhase() : null }), h('span', {}, label)))),
    h('div', { class: 'meta' },
      p.draft ? h('span', { class: 'pill' }, 'draft') : null,
      tallyOf(p).map(([cls, text]) => h('span', { class: cls }, text)),
      ms ? h('span', { class: ms[0] }, ms[1]) : null,
      prog && prog.node ? h('span', { class: 'muted', title: 'Last node cambium recorded' + (prog.graph ? ' in the ' + prog.graph + ' graph' : '') }, 'cambium at ', h('span', { class: 'mono' }, prog.node)) : null),
    h('div', { class: 'meta' },
      p.additions != null ? [h('span', { class: 'ok' }, '+' + p.additions), h('span', { class: 'err' }, '−' + p.deletions)] : null,
      p.files != null ? h('span', { class: 'faint' }, plural(p.files, 'file', 'files')) : null,
      h('span', { class: 'faint', title: p.createdAt || '' }, 'opened ' + ago(p.createdAt || p.updatedAt, now)),
      multi ? h('span', {}, p.repo) : null,
      h('span', { class: 'faint mono' }, p.branch),
      issue ? traceLink(p.repo, issue) : null))
}

// Queue figures (queue-view.mjs queueFigures): every issue in the loop by where it sits now, then what the loop did
// over the last day, then cost.
function queueFigs(s, a, liveTask, now) {
  const m = queueFigures(s, a, liveTask, now)
  const flow = h('div', { class: 'fig fig-flow' },
    h('h3', {}, 'In the loop', h('span', {}, m.totalText)),
    stack(m.parts, colorOf, m.total, 'Issues by stage'),
    h('div', { class: 'stage-cells' }, m.cells.map((x) => {
      const kids = [h('span', { class: 'nm' }, h('i', { style: '--c:' + x.c }), x.label), h('b', { class: x.n ? null : 'zero' }, x.n), h('span', { class: 'sub', title: x.title }, x.sub)]
      return x.k === 'human'
        ? h('button', { type: 'button', class: 'stage-cell go', 'data-go': 'inbox', title: 'Open the Inbox' }, kids)
        : h('div', { class: 'stage-cell' }, kids)
    })))
  const r = m.day
  const day = r.note != null ? h('div', { class: 'fig fig-day' }, h('h3', {}, 'Last 24 hours'), h('p', { class: 'fig-sub', style: 'margin:0' }, r.note))
    : h('div', { class: 'fig fig-day' },
      h('h3', { title: r.title }, 'Last 24 hours', h('span', {}, r.sub)),
      r.runs ? h('ul', { class: 'ranked' }, r.rows.map((x) => h('li', { title: x.title },
        h('span', { class: 'nm' }, x.node == null ? h('span', { class: 'faint' }, 'no cambium step') : h('span', { class: 'mono' }, x.node)),
        h('span', { class: 'tr' }, h('i', { style: 'width:' + x.width })), h('b', {}, x.n))),
        r.rest ? h('li', {}, h('span', { class: 'nm faint' }, 'other steps'), h('span'), h('b', { class: 'faint' }, r.rest)) : null)
        : h('p', { class: 'fig-sub', style: 'margin:0' }, 'No traced activity in the last day.'),
      h('div', { class: 'day-foot' },
        r.cost ? h('span', {}, h('b', { style: 'color:var(--text)' }, r.cost), ' spent') : null,
        r.errored ? h('button', { type: 'button', class: 'linkish', 'data-go': 'traces' }, h('span', { class: 'err' }, r.errored)) : h('span', { class: 'faint' }, 'no failed spans')))
  return h('section', { class: 'figs', 'aria-label': 'Queue at a glance' }, flow, day, costFig(s.cost))
}

// Spend per day by phase (queue-view.mjs costFigure): one stacked column per UTC day, today last.
function costFig(cost) {
  const m = costFigure(cost, costFlagUsd)
  if (m.note != null) return h('div', { class: 'fig fig-cost' }, h('h3', {}, 'Cost'), h('p', { class: 'fig-sub', style: 'margin:0' }, m.note))
  return h('div', { class: 'fig fig-cost' },
    h('h3', { title: 'What workers cost per UTC day, by phase, summed over every repo' }, 'Cost', h('span', {}, m.sub)),
    h('div', { class: 'cost-hist', role: 'img', 'aria-label': m.label },
      m.days.map((d) => h('div', { class: 'hcol', title: d.title },
        h('b', { class: d.total ? null : 'zero' }, d.total || '–'),
        h('span', { class: 'hb stk' }, d.total ? d.segs.map((x) => h('i', { style: '--c:' + x.c + ';height:' + x.px + 'px' })) : null),
        h('span', {}, d.name)))),
    key(m.parts, colorOf),
    m.flag ? h('div', { class: 'fig-sub' }, m.flag) : null)
}

const slots = (n, cap) => (cap ? h('span', { class: 'lane-label' }, n + ' of ' + cap + ' slots') : null)
const heading = (title, n, ...extra) => h('h2', {}, title, h('span', { class: 'n' }, n), extra)

function queues(s, now) {
  const gh = s.github, multi = isMulti(gh), ageMs = s.heartbeat.ageMs
  traceProg = (s.traces && s.traces.progress) || {}
  const a = activeWork(s)
  const workerOf = (i) => a.workers.get(issueKey(i.repo, i.number))
  const live = (xs, phase) => liveIn(xs, a.workers, phase)
  const cards = (xs, empty) => (xs.length ? h('ul', {}, xs.map((i) => workCard(i, multi, now, workerOf(i), ageMs))) : h('div', { class: 'empty' }, empty))
  const waiting = gh.columns.task.length
  const { green, red } = prTally(gh.prs)
  const prSum = [green ? h('span', { class: 'ok' }, green + ' green') : null, red ? h('span', { class: 'err' }, red + ' failing') : null]
  const active = h('section', { class: 'grid active' + (a.triage.length ? ' has-triage' : ''), 'aria-label': 'Work in progress' },
    a.triage.length ? h('div', { class: 'col l-triage' }, heading('Triage', a.triage.length, slots(live(a.triage, 'dispatch'), a.caps.dispatch)), cards(a.triage)) : null,
    h('div', { class: 'col l-running' }, heading('Running', a.running.length, slots(live(a.running, 'task'), a.caps.task)),
      cards(a.running, waiting ? 'No worker running; ' + plural(waiting, 'issue waits', 'issues wait') + ' in q:task.' : 'No worker running.')),
    h('div', { class: 'col l-prs' }, heading('Pull requests', gh.prs.length, h('span', { class: 'lane-label mono' }, 'agent/*'), h('span', { class: 'lane-label' }, prSum[0], prSum[0] && prSum[1] ? ' · ' : null, prSum[1])),
      gh.prs.length ? h('ul', {}, gh.prs.map((p) => prCard(p, multi, now))) : h('div', { class: 'empty' }, 'No open agent PRs.')))
  // Intake is what awaits triage; under it, what triage parked (wait:deferred / wait:blocked), apart.
  const parked = waitingOf(gh)
  const lane = ([k, title, label]) => h('div', { class: 'col l-' + k },
    heading(title, gh.columns[k].length, h('span', { class: 'lane-label mono' }, label)), list(gh.columns[k], item, multi, now),
    k === 'intake' && parked.length ? [h('h3', { class: 'sub' }, 'Deferred / Blocked', h('span', { class: 'n' }, parked.length), h('span', { class: 'lane-label mono' }, 'wait:*')),
      list(parked, waitItem, multi, now)] : null)
  const queued = h('section', { class: 'grid lanes', 'aria-label': 'Queues' }, LANES.filter(([k]) => k !== 'running').map(lane))
  return [queueFigs(s, a, live(a.running, 'task'), now), active, queued]
}

// Intake tab. mycelium's status file names every source, configured or not; its mycelium.intake spans say what each
// filed. Each configured source is a row with its state, cadence, last pass and filings; the others list what they lack.
const srcName = (n) => h('span', { class: 'src-name' }, h('b', {}, sourceLabel(n)), h('span', { class: 'mono faint' }, n))

function intakeTab(s, now) {
  const block = intakeBlock(s)
  if (block && block.calm) return [calmBox(...block.calm)]
  if (block) return [h('div', { class: 'banner err' }, h('b', {}, block.error[0]), block.error[1])]
  const it = s.intake, d = it.data
  const out = []
  if (it.message) out.push(h('div', { class: 'banner warn' }, h('b', {}, d.stoppedAt ? 'mycelium is stopped: ' : 'mycelium may have stopped: '), it.message))
  out.push(intakeFigs(s, now), sourcesSection(s, now), filingsSection(s, now))
  return out
}

function intakeFigs(s, now) {
  const m = intakeFigures(s, now), src = m.sources, r = m.day
  const total = h('div', { class: 'fig fig-total' },
    h('h3', {}, 'Sources'),
    h('div', { class: 'big' + (src.bad ? ' attn' : '') }, src.n),
    h('div', { class: 'fig-sub' }, src.of),
    src.bad ? h('div', { class: 'fig-sub warn' }, src.bad) : null,
    h('div', { class: 'fig-sub faint', title: src.upTitle }, src.up))
  const day = r.note != null ? h('div', { class: 'fig fig-day' }, h('h3', {}, 'Filed, last 24 hours'), h('p', { class: 'fig-sub', style: 'margin:0' }, r.note))
    : h('div', { class: 'fig fig-day' },
      h('h3', { title: 'mycelium.intake spans that ended in the last 24 hours' }, 'Filed, last 24 hours', h('span', {}, r.sub)),
      r.rows.length ? h('ul', { class: 'ranked bark' }, r.rows.map((x) => h('li', { title: x.title },
        h('span', { class: 'nm' }, x.label), h('span', { class: 'tr' }, x.width ? h('i', { style: 'width:' + x.width }) : null), h('b', { class: x.n ? null : 'faint' }, x.n))))
        : h('p', { class: 'fig-sub', style: 'margin:0' }, 'No source is configured.'),
      r.failed ? h('div', { class: 'day-foot' }, h('span', { class: 'err' }, r.failed)) : null)
  const t = m.into
  const into = h('div', { class: 'fig fig-into' },
    h('h3', {}, 'Files into'),
    t.repos.length ? h('p', { class: 'into-repo' }, t.repos.map((r, i) => [i ? ' · ' : '', link(r.url, r.name)])) : h('p', { class: 'warn' }, 'no project has a mycelium subsection in forest.json'),
    h('p', { class: 'fig-sub' }, 'as ', h('span', { class: 'mono' }, 'q:intake'), ' · ',
      h('button', { type: 'button', class: 'linkish', 'data-go': 'queue' }, t.waiting)),
    h('p', { class: 'fig-sub' }, t.notify
      ? ['answers reporters on ', t.notify.channels, t.notify.failed != null ? h('span', { class: 'err', title: t.notify.failed }, ' · last reply pass failed') : null]
      : h('span', { class: 'faint' }, 'replies to reporters off')))
  return h('section', { class: 'figs', 'aria-label': 'Intake at a glance' }, total, day, into)
}

function sourcesSection(s, now) {
  const m = sourceRows(s, now)
  const filed = (c) => c.n == null ? h('span', { class: 'faint' }, '–') : c.none ? h('span', { class: 'faint' }, '0')
    : h('span', { title: c.title }, h('span', { class: c.n ? null : 'faint' }, c.n), c.failed ? h('span', { class: 'err' }, c.failed) : null)
  const rows = m.rows.map((x) => {
    const l = x.last
    const lastCell = !l ? h('span', { class: 'faint' }, 'not yet')
      : [h('span', { title: l.at }, l.ago), ' · ', l.ok ? h('span', { class: 'muted', title: l.skipped }, l.filed) : h('span', { class: 'err' }, 'failed'), l.took ? h('span', { class: 'faint' }, l.took) : null]
    const nextCell = !x.next ? h('span', { class: 'faint' }, '–') : h('span', { class: x.next.tone, title: x.next.at }, x.next.text)
    // data-k labels each cell when the row stacks on a phone, where the header row is hidden.
    return [h('tr', { class: 'src-row' },
      h('td', { class: 'c-name' }, h('span', { class: 'dot ' + x.tone }), srcName(x.name), x.project ? h('span', { class: 'faint' }, ' · ' + x.project) : null),
      h('td', { class: 'c-reads wrap' }, x.target ? [x.target, h('span', { class: 'faint' }, ' · ')] : null, h('span', { class: 'muted' }, x.reads)),
      h('td', { class: 'c-state' }, h('span', { class: 'pill ' + x.tone }, x.word)),
      h('td', { 'data-k': 'every' }, x.every),
      h('td', { class: 'c-last wrap', 'data-k': 'last pass' }, lastCell),
      h('td', { 'data-k': 'next' }, nextCell),
      h('td', { 'data-k': 'filed 24h' }, filed(x.day)),
      h('td', { 'data-k': '7d' }, filed(x.week))),
      x.error ? h('tr', { class: 'src-err' }, h('td', { colspan: 8, class: 'mono err' }, x.error)) : null]
  })
  const table = rows.length ? h('div', { class: 'scroll', tabindex: 0, 'aria-label': 'Configured sources' }, h('table', { class: 'stack-sm' },
    h('thead', {}, h('tr', {}, ['source', 'reads', 'state', 'every', 'last pass', 'next', '24h', '7d'].map((t) => h('th', {}, t)))),
    h('tbody', {}, rows))) : h('div', { class: 'empty' }, 'No source is configured. mycelium reads its settings from ~/.oakgreen/forest.json and ~/.oakgreen/env; see its README, Configuration.')
  return h('section', { 'aria-label': 'Sources' },
    h('h2', {}, 'Configured', h('span', { class: 'n' }, rows.length)),
    table,
    m.off.length ? [h('h3', { class: 'subhead' }, 'Not configured', h('span', { class: 'n' }, m.off.length)),
      h('ul', { class: 'off-list' }, m.off.map((x) => h('li', {}, srcName(x.name), x.project ? h('span', { class: 'faint' }, ' · ' + x.project + ' ') : null, h('span', { class: 'mono' }, x.needs))))] : null)
}

function filingsSection(s, now) {
  const m = filingRows(s, now)
  const head = h('h2', {}, 'Recent filings', m.rows ? h('span', { class: 'n' }, m.rows.length) : null)
  if (m.note != null) return h('section', {}, head, h('div', { class: 'empty' }, m.note))
  return h('section', {}, head, h('div', { class: 'scroll', tabindex: 0, 'aria-label': 'Recent filings' }, h('table', { class: 'fit filings' },
    h('thead', {}, h('tr', {}, ['when', 'source', 'action', 'issue', 'external id'].map((t) => h('th', {}, t)))),
    h('tbody', {}, m.rows.map((f) => h('tr', {},
      h('td', { class: 'c-when', title: f.at }, f.ago),
      h('td', { class: 'c-src' }, f.source),
      h('td', { class: 'c-act' }, h('span', { class: 'pill ' + f.tone }, f.word)),
      h('td', { class: 'c-issue' }, f.issue ? (f.issue.url ? link(f.issue.url, f.issue.text) : f.issue.text) : h('span', { class: 'faint' }, 'no issue'), ' · ', h('a', { href: '#traces/' + f.traceId, title: "Open this filing's trace" }, 'trace')),
      h('td', { class: 'c-ext mono faint wrap' }, f.externalId)))))))
}

function workers(d, ageMs) {
  if (!d.workers.length) return section('Workers', 0, h('div', { class: 'empty' }, 'no workers on this host'))
  const rows = workerRows(d, ageMs).map((w) => {
    const tl = traceLink(w.repo, w.issue)
    return [h('tr', {},
      h('td', {}, link(w.url, w.name), tl ? [' · ', tl] : null),
      h('td', {}, w.phase), h('td', {}, w.attempt),
      h('td', {}, h('span', { class: 'dot ' + (w.alive ? 'ok' : 'err') }), w.pid, w.killed ? h('span', { class: 'err' }, ' killed: ' + w.killed) : null),
      h('td', {}, h('span', { class: 'bar' }, h('i', { class: w.tone, style: 'width:' + w.pct + '%' })), w.elapsed, h('span', { class: 'faint' }, w.cap)),
      h('td', { class: 'mono br' }, w.branch)),
      w.logs.length ? h('tr', { class: 'logs' }, h('td', { colspan: 6, class: 'mono faint' }, w.logs.map((l) => h('div', { title: l.path }, l.short)))) : null]
  })
  return section('Workers', d.workers.length, h('div', { class: 'scroll', tabindex: 0, 'aria-label': 'Workers table' }, h('table', {},
    h('thead', {}, h('tr', {}, ['issue', 'phase', 'attempt', 'pid', 'elapsed / cap', 'branch'].map((t) => h('th', {}, t)))),
    h('tbody', {}, rows))))
}

function events(d) {
  const list = eventRows(d)
  return section('Recent events', d.events.length, list.length ? h('div', { class: 'events mono', tabindex: 0, 'aria-label': 'Recent events' }, list.map((e) =>
    h('div', {}, h('span', { class: 'faint', title: e.at }, e.time),
      h('span', { class: e.tone }, e.level),
      h('span', {}, e.where ? h('span', { class: 'faint' }, e.where) : null, e.msg)))) : h('div', { class: 'empty' }, 'no events recorded yet'))
}

// What an issue has cost so far (cambium's heartbeat), per phase on hover; red once flagged.
const costChip = (c) => { const m = costChipOf(c); return m ? h('span', { class: 'cost' + (m.flagged ? ' err' : ''), title: m.title }, m.text) : null }
const calmBox = (title, ...rest) => h('section', { class: 'calm' }, ring('wm'), h('p', {}, h('b', {}, title)), h('p', { class: 'muted' }, ...rest))

const fileNote = (f) => { const t = traceFileNote(f); return t ? h('div', { class: 'faint', style: 'margin-top:var(--s2)' }, t) : null }

function runsView(f, now) {
  const m = runRows(f, now)
  if (m.calm) return calmBox(...m.calm)
  if (m.empty != null) return calmBox('No workflow runs traced yet.', h('code', {}, m.empty), ' has no spans. Runs appear once cambium moves an issue through a graph with tracing on.')
  const rows = m.rows.map((t) => {
    const open = (kid) => h('a', { class: 'row-link', href: '#traces/' + t.id }, kid)
    return h('tr', { class: 'run' },
      h('td', {}, open([h('span', { class: 'dot ' + t.tone }), t.name])),
      h('td', {}, t.graph || h('span', { class: 'faint' }, t.services)),
      h('td', { class: 'mono' }, t.node),
      h('td', {}, t.outcome ? h('span', { class: 'pill ' + t.outcome.tone }, t.outcome.text) : '–'),
      h('td', { title: t.started }, t.ago),
      h('td', {}, t.took),
      h('td', {}, t.spans, t.failed ? h('span', { class: 'err' }, t.failed) : null),
      h('td', {}, t.cost))
  })
  return h('section', {}, h('h2', {}, 'Workflow runs', h('span', { class: 'n' }, m.count)),
    h('div', { class: 'scroll', tabindex: 0, 'aria-label': 'Workflow runs' }, h('table', {},
      h('thead', {}, h('tr', {}, ['run', 'graph', 'last node', 'outcome', 'started', 'took', 'spans', 'cost'].map((x) => h('th', {}, x)))),
      h('tbody', {}, rows))),
    fileNote(f))
}

let openSpans = new Set(), showQuiet = false, flameKey = '', openSessions = new Set(), openMore = new Set(), sessionLogs = new Map()
// Bars are colored by the span name's prefix (traces-view.mjs familyOf): which part of the stack did this work.
const legend = (spans) => h('div', { class: 'legend', 'aria-hidden': 'true' }, legendOf(spans).map(([cls, label]) => h('span', {}, h('i', { class: cls }), label)))

function traceView(d) {
  const t = traceHead(d.summary)
  const head = h('div', { class: 'trace-head' },
    h('a', { href: '#traces' }, '← all runs'),
    h('span', { class: 'title' }, link(t.url, t.name)),
    t.graph ? h('span', { class: 'pill' }, t.graph) : null,
    t.node ? h('span', { class: 'muted' }, 'last at ', h('span', { class: 'mono' }, t.node), t.outcome) : null,
    h('span', { class: t.failed ? 'err' : 'faint' }, t.spans),
    h('span', { class: 'faint', title: t.startedAt }, 'started ', t.started, ' · took ', t.took),
    t.cost ? h('span', { class: 'faint' }, t.cost) : null,
    h('span', { class: 'faint mono', style: 'margin-left:auto' }, t.id))
  const m = spanRows(d, showQuiet)
  const axis = h('div', { class: 'wf-axis', 'aria-hidden': 'true' }, h('span', {}, 'span'),
    h('span', { class: 'ticks' }, m.ticks.map((x) => h('span', {}, x))), h('span', { style: 'text-align:right' }, 'took'))
  const rows = m.rows.map((r) => {
    const sp = r.sp, open = openSpans.has(sp.spanId)
    const row = h('button', { type: 'button', class: 'sp', 'data-span': sp.spanId, 'aria-expanded': String(open), title: r.title },
      h('span', { class: 'nm', style: 'padding-left:' + r.indent + 'px' },
        r.failed ? h('span', { class: 'dot err' }) : null, sp.name, r.detail ? h('span', { class: 'faint' }, r.detail) : null,
        r.ask ? h('span', { class: 'pill ' + r.ask[0] }, r.ask[1]) : null),
      h('span', { class: 'track' }, h('i', { class: r.bar, style: 'left:' + r.left + ';width:' + r.width })),
      h('span', { class: 'd' }, r.took))
    if (!open) return row
    const sid = r.session
    return [row, h('dl', { class: 'attrs mono' }, spanAttrs(sp).map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
      sid ? [h('dt', {}, 'session log'), h('dd', {}, h('button', { type: 'button', class: 'linkish', 'data-session': sid, 'data-jump': '' }, openSessions.has(sid) ? 'shown under Sessions' : 'read it'))] : null)]
  })
  const note = m.quiet ? h('div', { class: 'quiet-note' },
    h('span', {}, m.quiet, ' approved by config or a hook, with nobody asked, ', showQuiet ? 'shown' : 'hidden', '.'),
    h('button', { type: 'button', class: 'linkish', 'data-quiet': '' }, showQuiet ? 'hide them' : 'show them')) : null
  return h('section', {}, head, sessionsView(d), flameView(d.spans), h('div', { class: 'wf' }, legend(d.spans), note, axis, rows), fileNote(d))
}

// What each worker did: its session log (prompt, thinking, words, tool calls and their results), read on demand from
// cambium's worker logs or Claude Code's own transcript.
function sessionsView(d) {
  const sessions = sessionRows(d)
  if (!sessions.length) return null
  const rows = sessions.map((x) => {
    const sid = x.sid, open = openSessions.has(sid)
    const row = h('button', { type: 'button', class: 'ses-row', 'data-session': sid, 'aria-expanded': String(open), id: 'ses-' + sid },
      h('span', { class: 'caret', 'aria-hidden': 'true' }, open ? '▾' : '▸'),
      h('span', { class: 'dot ' + (x.failed ? 'err' : 'ok') }),
      h('b', {}, x.step),
      h('span', { class: 'faint', title: x.atTitle }, x.at),
      h('span', { class: 'muted' }, x.took),
      x.turns ? h('span', { class: 'muted' }, x.turns) : null,
      x.cost ? h('span', { class: 'muted' }, x.cost) : null,
      x.result ? h('span', { class: 'pill err' }, x.result) : null,
      x.model ? h('span', { class: 'faint' }, x.model) : null,
      x.traced ? h('span', { class: 'warn', title: 'cambium traced this worker more than once' }, x.traced) : null,
      h('span', { class: 'faint mono', style: 'margin-left:auto' }, sid))
    return open ? [row, transcriptView(sid, x.start)] : row
  })
  return h('section', { class: 'ses' }, h('h2', {}, 'Sessions', h('span', { class: 'n' }, sessions.length)), rows)
}

// A long text shows its first lines until asked for the rest.
function clamp(key, text, lines, render) {
  const all = String(text).split('\\n'), long = all.length > lines + 2, open = openMore.has(key)
  const shown = long && !open ? all.slice(0, lines).join('\\n') : String(text)
  return [render(shown), long ? h('button', { type: 'button', class: 'linkish', 'data-more': key }, open ? 'show less' : 'show all ' + all.length + ' lines') : null]
}

function transcriptView(sid, t0) {
  const got = sessionLogs.get(sid)
  if (!got || got.loading) return h('div', { class: 'tx' }, h('div', { class: 'tx-note' }, 'reading the session log…'))
  if (got.error) return h('div', { class: 'tx' }, h('div', { class: 'tx-note err' }, "Can't read the session log: " + got.error))
  const d = got.data
  if (d.status !== 'ok') return h('div', { class: 'tx' }, h('div', { class: 'tx-note' }, d.message))
  const md = (src) => h('div', { class: 'md' }, markdown(src, h, {}))
  const pre = (x) => h('pre', {}, x)
  const at = (ms) => h('span', { class: 'at' }, ms == null ? '' : '+' + dur(Math.max(0, ms - t0)))
  const row = (e, cls, ...kids) => h('div', { class: 'tx-e ' + cls + (e.sub ? ' sub' : '') }, at(e.at), h('div', {}, ...kids))
  const items = d.entries.map((e, i) => {
    const k = sid + ':' + i
    if (e.kind === 'prompt') return row(e, 'prompt', h('span', { class: 'lbl' }, 'prompt'), clamp(k, e.text, 8, pre))
    if (e.kind === 'user') return row(e, 'user', h('span', { class: 'lbl' }, e.sub ? 'to subagent' : 'user'), clamp(k, e.text, 8, pre))
    if (e.kind === 'thinking') return row(e, 'thinking', h('span', { class: 'lbl' }, 'thinking'), h('div', { class: 'body' }, clamp(k, e.text, 12, md)))
    if (e.kind === 'text') return row(e, 'text', clamp(k, e.text, 30, md))
    if (e.kind === 'tool') return row(e, 'tx-tool',
      h('span', { class: 'nm' }, e.name), e.result === null ? h('span', { class: 'pill warn', style: 'margin-left:6px' }, 'no result') : null,
      e.input ? h('div', { class: 'in' }, clamp(k + ':in', e.input, 6, pre)) : null,
      e.result !== null ? h('div', { class: 'out' + (e.error ? ' err' : '') }, e.result ? clamp(k + ':out', e.result, 4, pre) : h('span', { class: 'faint' }, '(empty)')) : null)
    if (e.kind === 'result') return row(e, 'result', h('span', { class: 'pill ' + (e.error ? 'err' : 'ok') }, e.subtype),
      e.turns != null ? h('span', { class: 'muted' }, ' ' + plural(e.turns, 'turn', 'turns')) : null,
      e.costUsd != null ? h('span', { class: 'muted' }, ' · ' + usd(e.costUsd)) : null,
      e.text ? clamp(k, e.text, 20, md) : null)
    return null
  })
  return h('div', { class: 'tx' },
    items.length ? items : h('div', { class: 'tx-note' }, 'The log has nothing the worker said or did.'),
    h('div', { class: 'tx-note mono' }, 'from ', d.path, d.source === 'claude' ? " (Claude Code's transcript; cambium's copy has rotated away)" : '',
      d.malformed ? ' · ' + plural(d.malformed, 'line', 'lines') + " couldn't be parsed" : ''))
}

async function openSession(sid) {
  if (openSessions.has(sid)) { openSessions.delete(sid); return }
  openSessions.add(sid)
  const got = sessionLogs.get(sid)
  if (got && !got.error) return
  const trace = traceSel
  sessionLogs.set(sid, { loading: true })
  if (last) render(last)
  try {
    const r = await fetch('/api/traces/' + trace + '/sessions/' + sid, { cache: 'no-store' })
    const j = await r.json()
    if (trace !== traceSel) return
    sessionLogs.set(sid, r.ok ? { data: j } : { error: j.error || 'HTTP ' + r.status })
  } catch (err) {
    sessionLogs.set(sid, { error: (err && err.message) || 'no answer' })
  }
}

// Where the time went (traces-view.mjs flameModel): spans with the same path of names fold into one frame, as wide
// as their summed time.
function flameView(spans) {
  const m = flameModel(spans, flameKey)
  const ROW = 20
  const crumbs = [h('button', { type: 'button', class: 'linkish', 'data-frame': '' }, 'all spans'),
    m.crumbs.map((c) => [' › ', c.key == null ? h('span', {}, c.label) : h('button', { type: 'button', class: 'linkish', 'data-frame': c.key }, c.label)])]
  const boxes = m.boxes.map((f) => h('button', { type: 'button', class: f.cls, 'data-frame': f.key,
    style: 'left:' + f.left + ';width:' + f.width + ';top:' + f.level * ROW + 'px', title: f.title }, h('span', {}, f.text)))
  return h('aside', { class: 'flame', 'aria-label': 'Flame graph' }, h('h2', {}, 'Where time went'),
    h('div', { class: 'crumbs' }, crumbs),
    h('div', { class: 'fl', style: 'height:' + m.levels * ROW + 'px' }, boxes),
    h('div', { class: 'fl-note' }, 'Width is time summed over every span on that path, so parallel work adds up. Click a frame to zoom in.'))
}

function tracesTab(now) {
  if (!traceState || traceState.key !== traceKey()) return section('Traces', null, h('div', { class: 'empty' }, 'reading traces…'))
  if (traceState.error) return h('div', { class: 'banner err' }, h('b', {}, traceSel ? "Can't load this trace: " : "Can't load traces: "), traceState.error,
    traceSel ? [' · ', h('a', { href: '#traces' }, 'all runs')] : null)
  return traceSel ? traceView(traceState.data) : runsView(traceState.data, now)
}

// Graphs tab. The drawing is built once per graph and direction and then kept: each poll patches its figures
// (traffic, who is where) and feeds it new moves, so the replay runs on without a restart.
// The SVG namespace is a name, not a request; spelled in parts so the page holds no outside URL.
const SVGNS = ['http:', '', 'www.w3.org', '2000', 'svg'].join('/')
function sv(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag)
  for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) el.setAttribute(k, v)
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k))
  return el
}
const GX_LOOP_MS = 24000 // the replay plays the window (24 h) in 24 s: a second is an hour
const GX_SPEED = 0.2 // px per ms a pulse travels
const GX_TAIL = 30
const GX_MAX_PULSES = 48
const QUEUE_COLOR = { 'q:intake': 'var(--flow-1)', 'q:task': 'var(--flow-2)', 'q:promote': 'var(--flow-4)', 'q:human': 'var(--warn)' }
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
let gxSel = store.get('graphs.sel', null), gxDock = store.get('graphs.dock', true) !== false, gxOpen = false
let gxPaused = false, gxHover = null, gxPin = null, gxIssues = new Map(), gx = null
const ICONS = {
  drawer: 'M2.5 3.5h11v9h-11zM6 3.5v9',
  close: 'M4 4l8 8M12 4l-8 8',
  pause: 'M5.5 3.5v9M10.5 3.5v9',
  play: 'M5 3.2v9.6l7.5-4.8z',
}
const icon = (k) => sv('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' }, sv('path', { d: ICONS[k] }))
// LR reads like the flow; it is kept while it draws at 90% scale or more, else whichever direction draws larger.
// The drawing may grow to 1.3x where the stage has room, so a small graph still reads from across the desk.
const GX_GROW = 1.3
const GX_MIN = 0.72
function gxAvail() {
  const main = $('main'), wide = !matchMedia('(max-width:900px)').matches
  const narrow = matchMedia('(max-width:480px)').matches
  return Math.max(240, (main ? main.clientWidth : innerWidth) - (narrow ? 24 : 32) - (wide && gxDock ? 264 + 16 : 0) - (narrow ? 26 : 34))
}
function gxLayout(g) {
  const avail = gxAvail()
  const lr = layoutGraph(g, { dir: 'LR' })
  const fit = (l) => Math.min(1, avail / l.width)
  if (fit(lr) >= 0.9) return lr
  const td = layoutGraph(g, { dir: 'TD' })
  return fit(td) > fit(lr) ? td : lr
}
function gxSize(svg, layout) {
  const tall = Math.max(260, innerHeight - 300)
  // Never below GX_MIN: past that the names stop being readable, so a narrow screen pans the drawing instead.
  const vb = layout.vb || { w: layout.width, h: layout.height }
  const k = Math.max(GX_MIN, Math.min(GX_GROW, gxAvail() / vb.w, Math.max(1, tall / vb.h)))
  svg.setAttribute('width', Math.round(vb.w * k))
  svg.setAttribute('height', Math.round(vb.h * k))
}

function gxDrawer(graphs, flow, cur) {
  const items = drawerItems(graphs, flow, gxIssues).map((g) =>
    h('li', {}, h('button', { type: 'button', class: 'gx-item', 'data-graph': g.name, 'data-fk': 'graph:' + g.name, 'aria-current': String(g.name === cur) },
      h('span', { class: 'gx-nm' }, h('b', {}, g.name), g.version ? h('span', { class: 'faint' }, g.version) : null),
      g.about ? h('span', { class: 'gx-about' }, g.about) : null,
      h('span', { class: 'meta' }, h('span', {}, g.size),
        g.here ? h('span', {}, h('b', {}, g.here), ' in the loop') : null,
        g.moves ? h('span', { class: 'faint' }, g.moves) : null))))
  return h('aside', { class: 'gx-drawer', id: 'gx-drawer', 'aria-label': 'Graphs' },
    h('div', { class: 'gx-dh' }, h('h2', {}, 'Graphs', h('span', { class: 'n' }, graphs.length)),
      h('button', { type: 'button', class: 'icon-btn', 'data-gx-close': '', 'data-fk': 'gx-close', 'aria-label': 'Close the list of graphs' }, icon('close'))),
    h('ul', { class: 'gx-list' }, items),
    h('p', { class: 'gx-src' }, "From cambium's heartbeat. Moves come from its traces."))
}

function gxHead(g) {
  const wide = !matchMedia('(max-width:900px)').matches
  const toggle = h('button', { type: 'button', class: 'icon-btn', 'data-gx-drawer': '', 'data-fk': 'gx-drawer',
    'aria-expanded': String(wide ? gxDock : gxOpen), 'aria-controls': 'gx-drawer', title: wide ? (gxDock ? 'Hide the list of graphs' : 'Show the list of graphs') : 'Choose a graph' },
    icon('drawer'), wide ? null : 'Graphs')
  const queues = [...new Set(g.nodes.map((n) => n.queue).filter(Boolean))]
  const shape = (d, cls) => sv('svg', { width: 16, height: 12, viewBox: '0 0 16 12', 'aria-hidden': 'true' }, sv('path', { d, class: cls }))
  const legend = h('div', { class: 'gx-legend', 'aria-hidden': 'true' },
    h('span', {}, shape('M2 1.5h12a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H2A1.5 1.5 0 0 1 .5 9V3A1.5 1.5 0 0 1 2 1.5z', 'lg-step'), 'step'),
    h('span', {}, shape('M3.5 1.5h9l3 4.5-3 4.5h-9l-3-4.5z', 'lg-wait'), 'wait'),
    h('span', {}, sv('svg', { width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': 'true' }, sv('circle', { cx: 6, cy: 6, r: 5, class: 'lg-end' }), sv('circle', { cx: 6, cy: 6, r: 2.4, class: 'lg-end-dot' })), 'ends'),
    h('span', {}, sv('svg', { width: 22, height: 12, viewBox: '0 0 22 12', 'aria-hidden': 'true' }, sv('path', { d: 'M1 6h14', class: 'lg-pulse' }), sv('circle', { cx: 17, cy: 6, r: 3, class: 'lg-head' })), 'a move'),
    queues.map((q) => h('span', {}, h('i', { class: 'sw', style: '--c:' + (QUEUE_COLOR[q] || 'var(--faint)') }), h('span', { class: 'mono' }, q))))
  return h('div', { class: 'gx-head' }, toggle, h('h2', { class: 'gx-title', id: 'gx-title' }, g.name),
    g.version != null ? h('span', { class: 'pill' }, 'v' + g.version) : null, legend,
    g.about ? h('p', { class: 'gx-about' }, g.about) : null)
}

function gxBar(gf, flow, g) {
  const btn = h('button', { type: 'button', class: 'icon-btn', 'data-gx-play': '', 'data-fk': 'gx-play', 'aria-pressed': String(gxPaused) },
    icon(gxPaused ? 'play' : 'pause'), gxPaused ? 'Play' : 'Pause')
  const m = replayBar(gf, flow, last && last.traces ? last.traces.message || null : null, Date.now())
  if (m.why) return h('div', { class: 'gx-play' }, btn, h('span', {}, m.why))
  return h('div', { class: 'gx-play' }, btn,
    h('span', { class: 'faint' }, m.span + ' ago'),
    h('div', { class: 'gx-tl', id: 'gx-tl', role: 'slider', tabindex: 0, 'data-fk': 'gx-tl', 'aria-label': 'Replay position', 'aria-valuemin': 0, 'aria-valuemax': 100,
      'aria-valuenow': 0, title: 'Click to jump the replay to that time' }, m.ticks.map((t) => h('i', { class: t.err ? 'err' : null, style: 'left:' + t.left })), h('b', { id: 'gx-head' })),
    h('span', { class: 'faint' }, 'now'),
    h('span', { class: 'what' }, 'Replaying the last ' + m.span + ' of the ', h('span', { class: 'mono' }, g.name), ' graph: ' + m.shown + ', a second for each hour. Moves that land while you watch run as they happen.'))
}

function gxBuild(g, layout, pre = 'gx') {
  const defs = sv('defs', {}, sv('marker', { id: pre + '-arrow', viewBox: '0 0 10 10', refX: 8.5, refY: 5, markerWidth: 9, markerHeight: 9, orient: 'auto-start-reverse', markerUnits: 'userSpaceOnUse' },
    sv('path', { d: 'M1 1.5L9 5L1 8.5z', class: 'g-arrow' })))
  const edgesG = sv('g', {}), labelsG = sv('g', {}), nodesG = sv('g', {}), pulsesG = sv('g', {})
  const paths = new Map(), nodes = new Map(), ends = new Map(), labels = new Map()
  for (const e of layout.edges) {
    const p = sv('path', { d: e.d, class: 'g-edge' + (e.back ? ' loop' : ''), 'marker-end': e.to !== null ? 'url(#' + pre + '-arrow)' : null, 'data-edge': e.id })
    edgesG.append(p)
    paths.set(e.id, p)
    if (e.end) {
      const m = sv('g', { class: 'g-end' }, sv('circle', { cx: e.end.x, cy: e.end.y, r: 5 }), sv('circle', { cx: e.end.x, cy: e.end.y, r: 2.4 }))
      edgesG.append(m)
      ends.set(e.id, m)
    }
    if (e.label) {
      const w = Math.round(e.label.text.length * 6.6 + 8)
      const lg = sv('g', { class: 'g-lbl' }, sv('rect', { x: e.label.x - w / 2, y: e.label.y - 8, width: w, height: 16, rx: 3 }),
        sv('text', { x: e.label.x, y: e.label.y + 3.5, 'text-anchor': 'middle' }, e.label.text))
      labelsG.append(lg)
      labels.set(e.id, lg)
    }
  }
  for (const n of layout.nodes) {
    const isStart = n.kind === 'start', d = isStart ? null : g.nodes.find((x) => x.name === n.name)
    const kids = [sv('path', { d: n.shape, class: 'body' }), sv('path', { d: n.shape, class: 'g-ring' })]
    if (isStart) kids.push(sv('text', { x: n.cx, y: n.cy + 4, 'text-anchor': 'middle', class: 'nm' }, n.label))
    else {
      const sw = d.queue ? 9 : 0, mw = n.meta.length * 6.4
      kids.push(sv('text', { x: n.cx, y: n.cy - 3, 'text-anchor': 'middle', class: 'nm' }, n.label))
      if (sw) kids.push(sv('circle', { cx: n.cx - (mw + sw) / 2 + 3.5, cy: n.cy + 10.5, r: 3.5, class: 'sw', style: '--c:' + (QUEUE_COLOR[d.queue] || 'var(--faint)') }))
      kids.push(sv('text', { x: n.cx + sw / 2, y: n.cy + 14, 'text-anchor': 'middle', class: 'mt' }, n.meta))
    }
    const label = isStart ? 'Entry: issues start here from ' + n.label : n.name + ', ' + (d.kind === 'wait' ? 'wait' : 'step') + (d.queue ? ', in ' + d.queue : '')
    const el = sv('g', { class: 'g-node ' + n.kind, tabindex: 0, role: 'button', 'data-node': n.id, 'data-fk': 'gnode:' + n.id, 'aria-label': label + '. Show details', 'aria-expanded': 'false' }, kids)
    nodesG.append(el)
    nodes.set(n.id, { el, n, ring: kids[1] })
  }
  // Labels may reach past the layout's box (a wide one on an edge near the margin): the view takes them in.
  let x0 = 0, y0 = 0, x1 = layout.width, y1 = layout.height
  for (const e of layout.edges) if (e.label) {
    const hw = (e.label.text.length * 6.6 + 8) / 2 + 4
    x0 = Math.min(x0, e.label.x - hw); x1 = Math.max(x1, e.label.x + hw); y0 = Math.min(y0, e.label.y - 12); y1 = Math.max(y1, e.label.y + 12)
  }
  layout.vb = { x: Math.floor(x0), y: Math.floor(y0), w: Math.ceil(x1 - x0), h: Math.ceil(y1 - y0) }
  const svg = sv('svg', { class: 'gx-svg', id: pre + '-svg', width: layout.vb.w, height: layout.vb.h, viewBox: [layout.vb.x, layout.vb.y, layout.vb.w, layout.vb.h].join(' '),
    role: 'group', 'aria-label': g.name + ' graph: ' + plural(g.nodes.length, 'node', 'nodes') + '. Each node shows its details on focus.' },
    defs, edgesG, labelsG, nodesG, pulsesG)
  return { svg, paths, nodes, ends, labels, pulsesG }
}

// Traffic and who is where, patched into the kept drawing on every poll.
function gxOverlay(gf, here) {
  const { by: traffic, max } = trafficOf(gf)
  for (const [id, p] of gx.paths) {
    const n = traffic.get(id) || 0
    p.style.setProperty('--sw', (1.25 + (n ? 2.25 * Math.sqrt(n / max) : 0)).toFixed(2))
    p.classList.toggle('idle', gx.mode === 'replay' && !n && !id.endsWith('>'))
  }
  for (const [id, x] of gx.nodes) {
    const xs = here[id] || [], old = x.el.querySelector('.g-badge')
    if (!xs.length) { if (old) old.remove(); continue }
    const r = 9, cx = x.n.x + x.n.w - 4, cy = x.n.y + 4, human = x.n.meta && x.n.meta.startsWith('q:human')
    const badge = sv('g', { class: 'g-badge' + (human ? ' human' : ''), 'aria-hidden': 'true' }, sv('circle', { cx, cy, r: xs.length > 9 ? r + 2 : r }),
      sv('text', { x: cx, y: cy + 3.6, 'text-anchor': 'middle' }, xs.length))
    if (old) old.replaceWith(badge)
    else x.el.append(badge)
    x.el.setAttribute('aria-label', x.el.getAttribute('aria-label').replace(/ · \\d+ in the loop here/, '').replace('. Show details', ' · ' + xs.length + ' in the loop here. Show details'))
  }
}

// What the replay plays (graphs-view.mjs replaySchedule): the real moves in the window, or, with none, a walk along
// every edge from the entry.
const gxSchedule = (gf, flow, g) => replaySchedule(gf, flow, g, Date.now(), GX_LOOP_MS)

const easeInOut = (t) => 0.5 - Math.cos(Math.PI * t) / 2
function gxBlip(id, err) {
  const x = gx && gx.nodes.get(id)
  if (!x || !x.ring.animate) return
  x.ring.classList.toggle('err', !!err)
  x.ring.animate(reducedMotion.matches ? [{ opacity: 0.9 }, { opacity: 0 }] : [{ opacity: 0.9, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.18)' }],
    { duration: 700, easing: 'cubic-bezier(.16,1,.3,1)' })
}
function gxFlash(p) {
  p.classList.add('flash')
  setTimeout(() => p.classList.remove('flash'), 600)
}
function gxPulse(id, opts) {
  const p = gx.paths.get(id)
  const to = id.slice(id.indexOf('>') + 1)
  if (!p) { if (to) gxBlip(to, opts.error); return }
  if (reducedMotion.matches) { gxFlash(p); if (to) gxBlip(to, opts.error); return }
  if (gx.pulses.length >= GX_MAX_PULSES) { if (to) gxBlip(to, opts.error); return }
  const len = p.getTotalLength()
  const cls = opts.error ? ' err' : opts.live ? ' live' : ''
  const tail = sv('path', { d: p.getAttribute('d'), class: 'g-pulse' + cls, 'stroke-dasharray': GX_TAIL + ' ' + (len + GX_TAIL * 2), 'stroke-dashoffset': GX_TAIL })
  const p0 = p.getPointAtLength(0)
  const head = sv('circle', { r: opts.live ? 4 : 3.2, class: 'g-head' + cls, cx: p0.x.toFixed(1), cy: p0.y.toFixed(1) })
  gx.pulsesG.append(tail, head)
  gx.pulses.push({ p, len, tail, head, to, start: performance.now(), dur: Math.max(420, Math.min(1800, len / GX_SPEED)), opts })
}
function gxFrame(ts) {
  if (!gx || !gx.svg.isConnected) { if (gx) gx.raf = 0; return }
  gx.raf = requestAnimationFrame(gxFrame)
  if (document.hidden) { gx.lastTs = ts; return }
  const S = gx.sched
  if (!gxPaused) {
    if (gx.lastTs != null) gx.clock = (gx.clock + Math.min(250, ts - gx.lastTs)) % S.loop
    const prev = gx.played, now = gx.clock
    for (const m of S.moves) {
      const hit = prev <= now ? m.phase > prev && m.phase <= now : m.phase > prev || m.phase <= now
      if (hit) gxPulse(edgeId(m.from, m.to), { error: m.error, walk: m.walk })
    }
    gx.played = now
  }
  gx.lastTs = ts
  const head = $('gx-head')
  if (head && S.mode === 'replay') {
    head.style.left = ((gx.clock / S.loop) * 100).toFixed(2) + '%'
    const tl = $('gx-tl')
    if (tl) tl.setAttribute('aria-valuenow', Math.round((gx.clock / S.loop) * 100))
  }
  gx.pulses = gx.pulses.filter((u) => {
    const t = Math.min(1, (ts - u.start) / u.dur), at = easeInOut(t) * u.len
    u.tail.setAttribute('stroke-dashoffset', (GX_TAIL - at).toFixed(1))
    const pt = u.p.getPointAtLength(at)
    u.head.setAttribute('cx', pt.x.toFixed(1))
    u.head.setAttribute('cy', pt.y.toFixed(1))
    if (t < 1) return true
    u.tail.remove()
    u.head.remove()
    if (u.to) {
      gxBlip(u.to, u.opts.error)
      if (!u.opts.walk && onlyEnds(gx.g, u.to)) gxPulse(edgeId(u.to, null), u.opts)
    }
    return false
  })
}

// Moves traced since the last poll run now, ahead of the replay, as they happen.
function gxIngest(gf, first) {
  const latest = gf && gf.moves.length ? gf.moves[gf.moves.length - 1].at : 0
  if (first || gx.seen == null) { gx.seen = latest; return }
  if (!gf) return
  for (const m of gf.moves) if (m.at > gx.seen) gxPulse(edgeId(m.from, m.to), { error: m.error, live: true })
  gx.seen = Math.max(gx.seen, latest)
}

function gxTipContent(id) {
  const m = nodeTip(gx.g, gx.gf, gx.flow, id, gx.here[id] || [], gxIssues, Date.now())
  const hint = h('span', { class: 'hint' }, gxPin === id ? 'Esc to close' : 'click to pin')
  if (m.entry) return [h('div', { class: 'tip-h' }, h('b', {}, 'entry'), hint),
    h('p', { class: 'tip-about' }, m.queue ? ['Issues labelled ', h('code', {}, m.queue), ' enter at ', h('code', {}, m.node), '.'] : ['A run starts at ', h('code', {}, m.node), '.']),
    m.n != null ? h('div', { class: 'tip-sec' }, h('h3', {}, m.window), h('div', { class: 'tip-figs' }, h('span', {}, h('b', {}, m.n), m.word))) : null]
  const cond = (e) => (e.when ? h('i', {}, e.when) : h('span', { class: 'faint' }, 'otherwise'))
  const n = (e) => (e.n ? h('span', { class: 'n' }, e.n) : null)
  const outs = m.outs.map((e) => h('li', {}, h('span', { class: 't' }, e.to === null ? h('span', { class: 'muted' }, 'the end') : h('code', {}, e.to), ' ', h('span', { class: 'faint' }, 'when'), ' ', cond(e)), n(e)))
  const ins = m.ins.map((e) => e.entry != null
    ? h('li', {}, h('span', { class: 't' }, h('span', { class: 'muted' }, 'entry'), e.entry ? [' ', h('span', { class: 'faint' }, 'from'), ' ', h('code', {}, e.entry)] : null), n(e))
    : h('li', {}, h('span', { class: 't' }, h('code', {}, e.from), ' ', h('span', { class: 'faint' }, 'when'), ' ', cond(e)), n(e)))
  const labels = m.queue ? [h('code', {}, m.queue), m.running ? [' and ', h('code', {}, 'running')] : null] : [h('span', { class: 'faint' }, 'none')]
  const v = m.visits
  const figs = v.note != null ? h('p', { class: 'faint', style: 'margin:0' }, v.note)
    : h('div', { class: 'tip-figs' },
      h('span', {}, h('b', {}, v.n), v.word),
      v.errors ? h('span', { class: 'err' }, h('b', {}, v.errors), 'failed') : null,
      v.median ? h('span', { title: v.median.title }, h('b', {}, v.median.text), v.median.word) : null,
      v.last ? h('span', { class: 'faint', title: v.last.at }, v.last.text) : null)
  return [
    h('div', { class: 'tip-h' }, h('b', {}, m.name), h('span', { class: 'pill' }, m.kind), m.isEntry ? h('span', { class: 'pill' }, 'entry') : null, hint),
    m.about ? h('p', { class: 'tip-about' }, m.about) : null,
    h('div', { class: 'tip-sec' }, h('h3', {}, 'Labels', h('span', {}, 'an issue resting here carries')), h('div', {}, labels)),
    h('div', { class: 'tip-sec' }, h('h3', {}, m.window), figs),
    m.hereN ? h('div', { class: 'tip-sec' }, h('h3', {}, 'Last step here', h('span', {}, m.hereN + ' still in the loop')),
      h('ul', { class: 'tip-list' }, m.here.map((x) => h('li', {}, link(x.url, h('span', { class: 't t1', title: x.hover }, h('span', { class: 'faint' }, x.n), x.title)),
        h('span', { class: 'n', title: x.at }, x.ago))), m.more ? h('li', { class: 'faint' }, m.more) : null)) : null,
    outs.length ? h('div', { class: 'tip-sec' }, h('h3', {}, 'Leads to', h('span', {}, 'tried in order')), h('ul', { class: 'tip-list' }, outs)) : null,
    ins.length ? h('div', { class: 'tip-sec' }, h('h3', {}, 'Comes from'), h('ul', { class: 'tip-list' }, ins)) : null]
}

function gxShowTip(id) {
  const tip = $('gx-tip'), stage = tip && tip.parentElement
  if (!gx || !tip || !stage) return
  const shown = gxPin || id
  for (const [k, x] of gx.nodes) { x.el.classList.toggle('on', k === shown); x.el.setAttribute('aria-expanded', String(k === gxPin)) }
  // Focus: the node, its edges and their ends stay lit; the rest of the drawing steps back.
  gx.svg.classList.toggle('focus', !!shown)
  const hot = new Set(shown ? [shown] : [])
  for (const [eid, p] of gx.paths) {
    const [from, to] = eid.split('>'), f = from || '\\u0000start'
    const on = !!shown && (f === shown || to === shown)
    p.classList.toggle('hot', on)
    gx.labels.get(eid)?.classList.toggle('hot', on)
    gx.ends.get(eid)?.classList.toggle('hot', on)
    if (on) { hot.add(f); if (to) hot.add(to) }
  }
  for (const [k, x] of gx.nodes) x.el.classList.toggle('hot', hot.has(k))
  if (!shown) { tip.classList.remove('shown', 'pinned'); tip.hidden = true; tip.dataset.node = ''; return }
  tip.replaceChildren(...gxTipContent(shown).filter(Boolean))
  tip.dataset.node = shown
  tip.hidden = false
  tip.classList.toggle('pinned', !!gxPin)
  const node = gx.nodes.get(shown).el.querySelector('.body').getBoundingClientRect(), box = stage.getBoundingClientRect()
  const tw = tip.offsetWidth, th = tip.offsetHeight, gap = 10
  let left = node.right - box.left + gap
  if (left + tw > box.width - 8) left = node.left - box.left - tw - gap
  let top = node.top - box.top
  if (left < 8) { left = Math.max(8, Math.min(box.width - tw - 8, node.left - box.left + node.width / 2 - tw / 2)); top = node.bottom - box.top + gap }
  top = Math.max(8, Math.min(top, Math.max(8, box.height - th - 8)))
  tip.style.left = Math.round(left) + 'px'
  tip.style.top = Math.round(top) + 'px'
  requestAnimationFrame(() => tip.classList.add('shown'))
}

function graphsTab(s) {
  const d = s.heartbeat.data
  if (!d) return [calmBox('Graphs appear once cambium writes a readable heartbeat.', 'See the message above.')]
  if (!d.graphs) return [calmBox("This cambium doesn't publish its graphs.", 'Newer versions of @oakgreencc/cambium list every graph in the heartbeat; upgrade it and restart the daemon.')]
  if (!d.graphs.length) return [calmBox('cambium lists no graphs.', 'Its heartbeat has an empty graphs list.')]
  const graphs = d.graphs, g = graphs.find((x) => x.name === gxSel) || graphs[0]
  const flow = traceFlow(s)
  const gf = (flow && flow.graphs[g.name]) || null
  gxIssues = loopIssues(s.github)
  const here = hereNow(flow, g.name, gxIssues)
  const out = []
  if (d.engine === 'legacy') out.push(h('div', { class: 'banner warn' }, h('b', {}, 'cambium runs the legacy engine: '),
    'these graphs describe its code, but no issue moves through them. Set ', h('code', {}, '"engine": "graph"'), " in cambium's config to run them."))
  const cls = 'gx' + (gxDock ? '' : ' undocked') + (gxOpen ? ' drawer-open' : '')
  const drawer = gxDrawer(graphs, flow, g.name), head = gxHead(g), bar = gxBar(gf, flow, g)
  const old = $('gx'), layout = gx && old && gx.g.name === g.name && JSON.stringify(gx.g) === JSON.stringify(g) ? gx.layout : null
  const fresh = layout ? null : gxLayout(g)
  // Kept: the same graph, drawn the same way. Only the figures around and on it change.
  if (old && gx && layout && gxLayout(g).dir === layout.dir) {
    old.className = cls
    old.querySelector(':scope > .gx-drawer').replaceWith(drawer)
    old.querySelector('.gx-head').replaceWith(head)
    old.querySelector('.gx-play').replaceWith(bar)
    const sched = gxSchedule(gf, flow, g)
    if (sched.mode !== gx.sched.mode || sched.moves.length !== gx.sched.moves.length) { gx.sched = sched; gx.played = gx.clock % sched.loop }
    Object.assign(gx, { gf, flow, here, mode: sched.mode })
    gxOverlay(gf, here)
    gxIngest(gf, false)
    gxSize(gx.svg, gx.layout)
    if ($('gx-tip') && $('gx-tip').dataset.node) gxShowTip(gxHover)
    out.push(old)
    return out
  }
  const lay = fresh || gxLayout(g)
  const built = gxBuild(g, lay)
  const tip = h('div', { class: 'gx-tip', id: 'gx-tip', role: 'tooltip', hidden: '' })
  const el = h('div', { class: cls, id: 'gx' }, drawer, h('div', { class: 'gx-scrim', 'data-gx-close': '' }),
    h('section', { class: 'gx-stage', 'aria-labelledby': 'gx-title' }, head, h('div', { class: 'gx-canvas' }, built.svg), bar, tip))
  if (gx && gx.raf) cancelAnimationFrame(gx.raf)
  const sched = gxSchedule(gf, flow, g)
  gx = { g, layout: lay, ...built, gf, flow, here, sched, mode: sched.mode, clock: 0, played: -1, lastTs: null, pulses: [], seen: null, raf: 0 }
  // The replay starts at the window's newest end, so a fresh view first shows what just happened.
  if (sched.mode === 'replay') { gx.clock = Math.max(0, sched.loop - 6000); gx.played = gx.clock }
  gxOverlay(gf, here)
  gxIngest(gf, true)
  gxSize(built.svg, lay)
  gxHover = null
  if (gxPin && !gx.nodes.has(gxPin)) gxPin = null
  gx.raf = requestAnimationFrame(gxFrame)
  out.push(el)
  return out
}

function gxPick(name) {
  gxSel = name
  store.set('graphs.sel', name)
  gxPin = null
  gxHover = null
  const was = gxOpen
  gxOpen = false
  history.replaceState(null, '', '#graphs/' + encodeURIComponent(name))
  if (last) render(last)
  if (was) document.querySelector('[data-gx-drawer]')?.focus({ preventScroll: true })
}
function gxToggleDrawer() {
  if (matchMedia('(max-width:900px)').matches) {
    gxOpen = !gxOpen
    if (last) render(last)
    if (gxOpen) (document.querySelector('.gx-item[aria-current=true]') || document.querySelector('.gx-item'))?.focus({ preventScroll: true })
  } else {
    gxDock = !gxDock
    store.set('graphs.dock', gxDock)
    if (last) render(last)
  }
}
function gxCloseDrawer() {
  if (!gxOpen) return
  gxOpen = false
  if (last) render(last)
  document.querySelector('[data-gx-drawer]')?.focus({ preventScroll: true })
}

$('main').addEventListener('pointerover', (e) => {
  const n = e.target.closest && e.target.closest('.g-node')
  if (!n || tab !== 'graphs' || e.pointerType === 'touch') return
  if (gxHover !== n.dataset.node) { gxHover = n.dataset.node; gxShowTip(gxHover) }
})
$('main').addEventListener('pointerout', (e) => {
  const n = e.target.closest && e.target.closest('.g-node')
  if (!n || tab !== 'graphs' || (e.relatedTarget && n.contains(e.relatedTarget))) return
  if (gxHover === n.dataset.node) { gxHover = null; gxShowTip(null) }
})
$('main').addEventListener('focusin', (e) => {
  const n = e.target.closest && e.target.closest('.g-node')
  if (n && tab === 'graphs') { gxHover = n.dataset.node; gxShowTip(gxHover) }
})
$('main').addEventListener('focusout', (e) => {
  const n = e.target.closest && e.target.closest('.g-node')
  if (!n || tab !== 'graphs' || (e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.gx-tip'))) return
  if (gxHover === n.dataset.node) { gxHover = null; gxShowTip(null) }
})
document.addEventListener('keydown', (e) => {
  if (tab !== 'graphs' || e.defaultPrevented) return
  if (e.key === 'Escape') {
    if (gxOpen) { e.preventDefault(); return gxCloseDrawer() }
    if (gxPin) { e.preventDefault(); const id = gxPin; gxPin = null; gxShowTip(gxHover); return document.querySelector('[data-node="' + CSS.escape(id) + '"]')?.focus({ preventScroll: true }) }
  }
  const n = e.target.closest && e.target.closest('.g-node')
  if (n && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); gxPin = gxPin === n.dataset.node ? null : n.dataset.node; gxShowTip(n.dataset.node) }
  const tl = e.target.closest && e.target.closest('#gx-tl')
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
  if (tl && step && gx) { e.preventDefault(); gx.clock = (gx.clock + step * gx.sched.loop / 24 + gx.sched.loop) % gx.sched.loop; gx.played = gx.clock }
})
// A click outside a pinned card lets it go.
document.addEventListener('click', (e) => {
  if (tab !== 'graphs' || !gxPin || (e.target.closest && e.target.closest('.g-node,.gx-tip'))) return
  gxPin = null
  gxShowTip(gxHover)
})
let gxResize = 0
new ResizeObserver(() => {
  if (tab !== 'graphs' || !gx || gxResize) return
  gxResize = requestAnimationFrame(() => {
    gxResize = 0
    if (gx && gx.svg.isConnected && gxLayout(gx.g).dir !== gx.layout.dir && last) return render(last)
    if (gx && gx.svg.isConnected) gxSize(gx.svg, gx.layout)
    if (gxHover || gxPin) gxShowTip(gxHover)
  })
}).observe($('main'))

// Live tab. Every graph holding or moving work, drawn whole at once (liveModel says what is where). A node a worker
// is on now is lit and carries the issue numbers; issues resting at a node are a count; edges warm with the last
// half hour's moves and cool as it passes; moves traced between polls run along them as they land. The drawings
// are kept across polls, so the lit node's breath never restarts. A node opens in the Graphs tab, its card pinned.
const LV_RECENT_MS = 30 * 60000
const LV_MIN = 0.62 // never drawn smaller than this: past it the names stop being readable, so the panel pans
const LV_FLAGS = 3
const lvViews = new Map()
let lvRaf = 0
const isoOf = (ms) => new Date(ms).toISOString()
const issueHref = (key) => {
  const id = traceIdx[key]
  if (id) return { href: '#traces/' + id }
  const [repo, n] = key.split('#')
  return { href: 'https://github.com/' + repo + '/issues/' + n, target: '_blank', rel: 'noopener' }
}

function lvLayout(g) {
  const main = $('main'), avail = Math.max(240, (main ? main.clientWidth : innerWidth) - 32 - 34)
  const lr = layoutGraph(g, { dir: 'LR' })
  if (lr.width <= avail) return lr
  const td = layoutGraph(g, { dir: 'TD' })
  return Math.min(1, avail / td.width) > Math.min(1, avail / lr.width) * 1.15 ? td : lr
}

function lvHead(g, lg, now) {
  const when = liveWhen(lg, now)
  return h('div', { class: 'lv-top' }, h('div', { class: 'lv-head' },
    h('h2', { class: 'lv-title', id: 'lv-t-' + g.name }, g.name),
    h('span', { class: 'lv-figs' },
      lg.liveN ? h('span', { class: 'lv-on' }, h('i', { class: 'lv-beat', 'aria-hidden': 'true' }), h('b', {}, lg.liveN), ' being worked') : null,
      lg.restingN ? h('span', {}, h('b', {}, lg.restingN), ' resting') : null,
      h('span', { class: 'faint', title: lg.lastAt ? 'Last move ' + isoOf(lg.lastAt) : null }, when)),
    h('a', { class: 'lv-open', href: '#graphs/' + encodeURIComponent(g.name), 'data-fk': 'lv-open:' + g.name, title: 'Open ' + g.name + ' in the Graphs tab: what each node does, and the day replayed' }, 'Details')),
    g.about ? h('p', { class: 'lv-about', title: g.about }, g.about) : null)
}

function lvFlags(x, live) {
  const shown = live.slice(0, live.length > LV_FLAGS ? LV_FLAGS - 1 : LV_FLAGS)
  const more = live.length - shown.length
  const W = (t) => Math.round(t.length * 6.4 + 12)
  const items = shown.map((w) => ['#' + w.key.split('#')[1], w]).concat(more ? [['+' + more, null]] : [])
  const total = items.reduce((n, [t]) => n + W(t), 0) + (items.length - 1) * 4
  const n = x.n
  let x0 = n.cx - total / 2
  const y = n.y - 21
  const g = sv('g', { class: 'lv-flags' })
  for (const [t, w] of items) {
    const kids = [sv('rect', { x: x0, y, width: W(t), height: 16, rx: 8 }), sv('text', { x: x0 + W(t) / 2, y: y + 11.5, 'text-anchor': 'middle' }, t)]
    if (w) {
      const tip = liveFlagTip(w, gxIssues.get(w.key), Date.now())
      g.append(sv('a', { class: 'lv-flag', ...issueHref(w.key), 'aria-label': tip + (traceIdx[w.key] ? '. Open its trace' : '. Open on GitHub'), 'data-fk': 'lv-flag:' + w.key }, sv('title', {}, tip), kids))
    } else g.append(sv('g', { class: 'lv-flag more' }, sv('title', {}, more + ' more: ' + live.slice(shown.length).map((w) => w.key).join(', ')), kids))
    x0 += W(t) + 4
  }
  return g
}

// Who is where and what moved, patched into a kept drawing on every poll.
function lvOverlay(v, lg, now) {
  for (const [id, p] of v.paths) {
    const t = lg.edges[id], heat = t ? Math.max(0, 1 - (now - t) / LV_RECENT_MS) : 0
    p.classList.toggle('warm', heat > 0)
    p.style.setProperty('--heat', heat.toFixed(3))
    p.style.setProperty('--sw', (1.25 + 1.75 * heat).toFixed(2))
  }
  v.flagsG.replaceChildren()
  for (const [id, x] of v.nodes) {
    if (x.n.kind === 'start') continue
    const live = lg.live[id] || [], rest = lg.resting[id] || [], t = lg.nodes[id]
    const heat = t ? Math.max(0, 1 - (now - t) / LV_RECENT_MS) : 0
    x.el.classList.toggle('live', live.length > 0)
    x.el.classList.toggle('warm', heat > 0 && !live.length)
    x.el.classList.toggle('still', !live.length && !rest.length && !heat)
    x.el.style.setProperty('--heat', heat.toFixed(3))
    const old = x.el.querySelector('.g-badge')
    if (rest.length) {
      const r = rest.length > 99 ? 12 : rest.length > 9 ? 10.5 : 9, cx = x.n.x + x.n.w - 4, cy = x.n.y + 4, human = x.n.meta && x.n.meta.startsWith('q:human')
      const badge = sv('g', { class: 'g-badge' + (human ? ' human' : ''), 'aria-hidden': 'true' }, sv('circle', { cx, cy, r }), sv('text', { x: cx, y: cy + 3.6, 'text-anchor': 'middle' }, rest.length))
      if (old) old.replaceWith(badge)
      else x.el.append(badge)
    } else if (old) old.remove()
    if (live.length) v.flagsG.append(lvFlags(x, live))
    const label = liveNodeLabel(x.n.name, live, rest, t, now)
    x.el.setAttribute('aria-label', label + '. Open in the Graphs tab')
    let title = x.el.querySelector(':scope > title')
    if (!title) { title = sv('title', {}); x.el.prepend(title) }
    title.textContent = label + '\\nClick for details in the Graphs tab'
  }
}

function lvPulse(v, id, err) {
  const p = v.paths.get(id)
  const to = id.slice(id.indexOf('>') + 1)
  const blip = () => {
    const x = to && v.nodes.get(to)
    if (!x || !x.ring.animate) return
    const c = err ? 'var(--err)' : 'var(--flow-3)'
    x.ring.animate([{ opacity: 0.9, transform: 'scale(1)', stroke: c }, { opacity: 0, transform: reducedMotion.matches ? 'scale(1)' : 'scale(1.18)', stroke: c }],
      { duration: 700, easing: 'cubic-bezier(.16,1,.3,1)' })
  }
  if (!p) return blip()
  if (reducedMotion.matches || v.pulses.length >= GX_MAX_PULSES) { gxFlash(p); return blip() }
  const len = p.getTotalLength(), p0 = p.getPointAtLength(0)
  const cls = err ? ' err' : ' live'
  const tail = sv('path', { d: p.getAttribute('d'), class: 'g-pulse' + cls, 'stroke-dasharray': GX_TAIL + ' ' + (len + GX_TAIL * 2), 'stroke-dashoffset': GX_TAIL })
  const head = sv('circle', { r: 4, class: 'g-head' + cls, cx: p0.x.toFixed(1), cy: p0.y.toFixed(1) })
  v.pulsesG.append(tail, head)
  v.pulses.push({ p, len, tail, head, to, err, blip, start: performance.now(), dur: Math.max(420, Math.min(1800, len / GX_SPEED)) })
  if (!lvRaf) lvRaf = requestAnimationFrame(lvFrame)
}
function lvFrame(ts) {
  lvRaf = 0
  let any = false
  for (const v of lvViews.values()) {
    if (!v.svg.isConnected) { for (const u of v.pulses) { u.tail.remove(); u.head.remove() } v.pulses = []; continue }
    v.pulses = v.pulses.filter((u) => {
      const t = Math.min(1, (ts - u.start) / u.dur), at = easeInOut(t) * u.len
      u.tail.setAttribute('stroke-dashoffset', (GX_TAIL - at).toFixed(1))
      const pt = u.p.getPointAtLength(at)
      u.head.setAttribute('cx', pt.x.toFixed(1))
      u.head.setAttribute('cy', pt.y.toFixed(1))
      if (t < 1) return true
      u.tail.remove()
      u.head.remove()
      u.blip()
      if (u.to && onlyEnds(v.g, u.to)) lvPulse(v, edgeId(u.to, null), u.err)
      return false
    })
    if (v.pulses.length) any = true
  }
  if (any) lvRaf = requestAnimationFrame(lvFrame)
}
// Moves traced since the last poll run now, as they land.
function lvIngest(v, gf) {
  const moves = (gf && gf.moves) || [], latest = moves.length ? moves[moves.length - 1].at : 0
  if (v.seen == null) { v.seen = latest; return }
  if (!document.hidden) for (const m of moves) if (m.at > v.seen) lvPulse(v, edgeId(m.from, m.to), m.error)
  v.seen = Math.max(v.seen, latest)
}

function lvPanel(g, lg, flow, now) {
  const sig = JSON.stringify(g)
  let v = lvViews.get(g.name)
  const layout = lvLayout(g)
  if (!v || v.sig !== sig || layout.dir !== v.layout.dir) {
    const built = gxBuild(g, layout, 'lv-' + g.name.replace(/[^a-z0-9_-]/gi, '_'))
    const flagsG = sv('g', { class: 'lv-flag-layer' })
    built.svg.insertBefore(flagsG, built.pulsesG)
    built.svg.removeAttribute('id')
    built.svg.setAttribute('aria-labelledby', 'lv-t-' + g.name)
    built.svg.removeAttribute('aria-label')
    built.svg.style.minWidth = Math.round(layout.vb.w * LV_MIN) + 'px'
    for (const x of built.nodes.values()) x.el.removeAttribute('aria-expanded')
    const el = h('section', { class: 'lv-graph', 'data-lv': g.name, style: 'flex-basis:' + (layout.vb.w + 34) + 'px', 'aria-labelledby': 'lv-t-' + g.name },
      lvHead(g, lg, now), h('div', { class: 'lv-canvas' }, built.svg))
    if (v) for (const u of v.pulses) { u.tail.remove(); u.head.remove() }
    v = { g, sig, layout, ...built, flagsG, el, pulses: [], seen: v ? v.seen : null }
    lvViews.set(g.name, v)
  } else {
    v.el.querySelector(':scope > .lv-top').replaceWith(lvHead(g, lg, now))
  }
  v.el.classList.toggle('on', lg.liveN > 0)
  lvOverlay(v, lg, now)
  lvIngest(v, flow && flow.graphs[g.name])
  return v.el
}

function lvBand(m, flow, d) {
  const n = m.graphs.length
  const now = h('p', { class: 'lv-now' },
    h('span', {}, h('b', {}, m.liveN), m.liveN === 1 ? ' issue being worked' : ' issues being worked'),
    h('span', {}, h('b', {}, m.restingN), ' resting'),
    h('span', {}, 'across ', h('b', {}, n), n === 1 ? ' graph' : ' graphs'),
    flow ? h('span', {}, h('b', {}, m.hourN), m.hourN === 1 ? ' move in the last hour' : ' moves in the last hour') : null)
  const legend = h('div', { class: 'gx-legend lv-legend', 'aria-hidden': 'true' },
    h('span', {}, sv('svg', { width: 18, height: 14, viewBox: '0 0 18 14' }, sv('path', { d: 'M3 2.5h12a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2z', class: 'lg-live' })), 'worker on it now'),
    h('span', {}, sv('svg', { width: 16, height: 14, viewBox: '0 0 16 14' }, sv('circle', { cx: 8, cy: 7, r: 6, class: 'lg-rest' })), 'resting here'),
    h('span', {}, sv('svg', { width: 22, height: 14, viewBox: '0 0 22 14' }, sv('path', { d: 'M1 7h20', class: 'lg-warm' })), 'moved in the last 30 min'),
    h('span', {}, sv('svg', { width: 22, height: 14, viewBox: '0 0 22 14' }, sv('path', { d: 'M1 7h14', class: 'lg-pulse' }), sv('circle', { cx: 17, cy: 7, r: 3.2, class: 'lg-head' })), 'a move as it lands'))
  const notes = []
  if (d.engine === 'legacy') notes.push(h('p', {}, h('b', {}, 'cambium runs the legacy engine: '), 'these graphs describe its code, but no issue moves through them. Set ', h('code', {}, '"engine": "graph"'), " in cambium's config to run them."))
  if (!flow) notes.push(h('p', {}, (last && last.traces && last.traces.message ? last.traces.message + '. ' : 'Tracing is off. ') + 'Only issues a worker is on are placed; where the rest wait, and how work moves, come from the traces.'))
  if (m.unplaced.length) notes.push(h('p', {}, 'A worker is on ', m.unplaced.map((k, i) => [i ? ', ' : '', h('a', issueHref(k), k)]), ' but no graph could place it: its phase names no graph and it has no traced step yet.'))
  return h('div', { class: 'lv-band' }, now, legend, notes.length ? h('div', { class: 'lv-notes' }, notes) : null)
}

function liveTab(s, now) {
  const d = s.heartbeat.data
  if (!d) return [calmBox('The live map appears once cambium writes a readable heartbeat.', 'See the message above.')]
  if (!d.graphs) return [calmBox("This cambium doesn't publish its graphs.", 'Newer versions of @oakgreencc/cambium list every graph in the heartbeat; upgrade it and restart the daemon.')]
  const flow = traceFlow(s)
  gxIssues = loopIssues(s.github)
  const m = liveModel(d.graphs, flow, d.workers || [], new Set(gxIssues.keys()), now, { recentMs: LV_RECENT_MS })
  const panels = m.graphs.map((lg) => lvPanel(d.graphs.find((g) => g.name === lg.name), lg, flow, now))
  for (const name of [...lvViews.keys()]) if (!m.graphs.some((x) => x.name === name)) lvViews.delete(name)
  const quiet = m.quiet.length ? h('p', { class: 'lv-quiet' }, h('span', { class: 'muted' }, 'Quiet now'),
    m.quiet.map((q) => h('a', { href: '#graphs/' + encodeURIComponent(q), class: 'mono', 'data-fk': 'lv-quiet:' + q }, q)),
    h('span', { class: 'faint' }, flow ? 'nothing resting in them, no move in the last hour' : 'no worker on them')) : h('p', { class: 'lv-quiet', hidden: '' })
  const el = $('lv') || h('div', { class: 'lv', id: 'lv' }, h('div', { class: 'lv-band' }), h('div', { class: 'lv-grid' }), h('p', { class: 'lv-quiet', hidden: '' }))
  el.querySelector(':scope > .lv-band').replaceWith(lvBand(m, flow, d))
  const grid = el.querySelector(':scope > .lv-grid'), cur = [...grid.children]
  const body = panels.length ? panels : [calmBox('Nothing is moving.', 'No worker is running and no issue in the loop has a traced step. Work shows here the moment cambium picks some up.')]
  // Reordering moves nodes, which restarts their breath: only when the order really changed.
  if (cur.length !== body.length || cur.some((c, i) => c !== body[i])) grid.replaceChildren(...body)
  el.querySelector(':scope > .lv-quiet').replaceWith(quiet)
  return [el]
}

function lvJump(graph, node) {
  gxSel = graph
  store.set('graphs.sel', graph)
  gxPin = node && node !== '\\u0000start' ? node : null
  gxHover = gxPin
  go('graphs')
  if (gxPin) requestAnimationFrame(() => {
    gxShowTip(gxPin)
    document.querySelector('#gx-svg [data-node="' + CSS.escape(gxPin) + '"]')?.focus({ preventScroll: true })
  })
}
document.addEventListener('keydown', (e) => {
  if (tab !== 'live' || e.defaultPrevented || (e.key !== 'Enter' && e.key !== ' ')) return
  const n = e.target.closest && e.target.closest('.lv .g-node')
  if (n) { e.preventDefault(); lvJump(n.closest('[data-lv]').dataset.lv, n.dataset.node) }
})
let lvResize = 0
new ResizeObserver(() => {
  if (tab !== 'live' || lvResize || !last) return
  lvResize = requestAnimationFrame(() => {
    lvResize = 0
    if ([...lvViews.values()].some((v) => v.svg.isConnected && lvLayout(v.g).dir !== v.layout.dir)) render(last)
  })
}).observe($('main'))

// ---- Census: one count of the loop that every part of the page agrees on (census.mjs, computed by the server). ----
const censusOf = (s, now) => s.census || census(s, now)
function censusBand(s, now) {
  const c = censusOf(s, now), v = c.verdict
  const cell = (k, label, val, sub, go, tone, opt) => h('button', { type: 'button', class: 'cell' + (tone ? ' ' + tone : '') + (opt ? ' ' + opt : '') + (val === 0 ? ' zero' : ''), 'data-go': go, title: DEFS[k] || '' },
    h('span', { class: 'k' }, label), h('span', { class: 'v' }, val, sub && sub.small ? h('small', {}, sub.small) : null), h('span', { class: 's' }, sub && sub.s ? sub.s : ' '))
  const oldest = (t) => (t ? 'opened ' + ago(t, now) : ' ')
  const ci = c.ci || { passing: 0, failing: 0, unknown: 0, total: 0 }
  return h('div', { class: 'census', role: 'region', 'aria-label': 'The loop now' },
    h('div', { class: 'verdict ' + v.tone, title: DEFS.verdict }, h('strong', {}, v.text), h('span', {}, v.detail)),
    cell('needsYou', 'Needs you', c.needsYou.n, { s: oldest(c.needsYou.oldestAt) }, 'inbox', c.needsYou.n ? 'attn' : ''),
    cell('working', 'Working', c.working.n, { small: c.working.cap != null ? 'of ' + c.working.cap : '', s: 'worker slots' }, 'status'),
    cell('ready', 'Ready to work', c.ready.n, { s: 'intake + task' }, 'status'),
    cell('parked', 'Parked', c.parked.n, { s: 'deferred / blocked' }, 'status', '', 'c-opt'),
    cell('review', 'In review', c.review.n, { s: 'agent PRs' }, 'status', '', 'c-opt'),
    cell('release', 'Awaiting release', c.release.n, { s: c.release.oldestAt ? 'closed ' + ago(c.release.oldestAt, now) : ' ' }, 'status'),
    cell('ci', 'CI', ci.total ? ci.failing ? ci.failing : ci.passing + '/' + ci.total : '–', { s: ci.failing ? 'failing' : ci.total ? 'passing' : 'none watched' }, 'health', ci.failing ? 'attn' : '', 'c-opt'))
}

// The truth strip: whatever makes a number above less than the whole story, said plainly (health-view bannersOf,
// plus GitHub and tracing from the census).
function truthStrip(s, now) {
  const c = censusOf(s, now), out = []
  for (const b of bannersOf(s, now)) out.push(h('div', { class: b.tone || 'info' }, b.lead ? h('b', {}, b.lead) : null, b.parts.map(part)))
  if (c.github && !c.github.ok) out.push(h('div', { class: 'err' }, h('b', {}, 'GitHub reads failing: '), (c.github.failing || []).join(', ') || 'a repository',
    c.github.lastError ? ' — ' + String(c.github.lastError).slice(0, 160) : '', '. Counts below may be out of date.'))
  if (c.tracing && !c.tracing.on) out.push(h('div', { class: 'info' }, h('b', {}, 'Tracing is off: '),
    c.tracing.lastSpanAt ? 'cambium has sent no spans since ' + ago(c.tracing.lastSpanAt, now) + '.' : 'cambium has sent no spans.',
    ' Live, Graphs and Traces only show what was traced. Set OTEL_EXPORTER_OTLP_ENDPOINT for cambium to turn it on.'))
  return out
}

// ---- Timeline: canopy's own record of the last day (/api/history), one lane per kind of event. ----
let hist = null, histAt = 0, tlWin = null, tlAsked = null, tlDrag = null
let tlClosed = store.get('timeline.closed', false) === true
const TL_HOURS = 24
async function loadHistory(force) {
  if (!force && Date.now() - histAt < 30000) return
  histAt = Date.now()
  try {
    const r = await fetch('/api/history?hours=' + TL_HOURS, { cache: 'no-store' })
    if (r.ok) hist = await r.json()
  } catch {}
  drawTimeline()
  // Status draws its history bars and merges from it: redraw once it lands.
  if (last && tab === 'status') render(last)
}
const tlRange = () => { const to = Date.now(); return [to - TL_HOURS * 36e5, to] }
const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
const tlWinText = () => (tlWin ? hhmm(tlWin[0]) + '–' + hhmm(tlWin[1]) : '')
function setWindow(win) {
  tlWin = win
  tlAsked = null
  if (win && hist) tlAsked = new Set((hist.asked || []).filter((a) => { const t = Date.parse(a.at); return t >= win[0] && t <= win[1] }).map((a) => a.key))
  drawTimeline()
  if (last) render(last)
}
function drawTimeline() {
  const el = $('tl')
  if (!el) return
  const [from, to] = tlRange()
  const m = timelineModel(hist, from, to)
  const pct = (f) => (f * 100).toFixed(3) + '%'
  const lane = (L) => {
    const kids = []
    if (m.recordedFrom > 0 && L.sampled) kids.push(h('span', { class: 'unrec', style: 'width:' + pct(m.recordedFrom), title: 'Before canopy started recording' }))
    for (const t of L.ticks || []) kids.push(h('i', { class: 'tick' + (t.ok ? '' : ' bad'), style: 'left:' + pct(t.x) }))
    for (const sp of L.spans || []) kids.push(h('i', { class: L.id === 'github' ? 'gh' : 'span' + (sp.live ? ' live' : ''), style: 'left:' + pct(sp.x) + ';width:' + pct(sp.w), title: sp.title || (L.id === 'github' ? 'GitHub reads failing' : '') }))
    for (const k of L.marks || []) kids.push(h('i', { class: 'mk ' + (L.id === 'errors' ? k.level : L.id), style: 'left:' + pct(k.x), title: k.title }))
    return h('div', { class: 'lane' }, h('span', {}, L.label), h('div', { class: 'track' }, kids))
  }
  const n = m.counts, partial = m.recordedFrom > 0, since = hist && hist.recordingSince ? ' since ' + hhmm(Date.parse(hist.recordingSince)) : ''
  // Counts canopy samples itself only cover the time it has been recording: say so rather than claim a day of zeros.
  const sampled = (v, what) => h('span', { title: partial ? 'canopy has only recorded' + since + '; earlier ' + what + ' are not known' : '' }, h('span', { class: 'n' }, v), ' ' + what + (partial ? since : ''))
  const head = h('div', { class: 'tl-h' }, h('b', {}, 'Last ' + TL_HOURS + ' hours'),
    hist ? [h('span', {}, h('span', { class: 'n' }, n.merged), ' merged'), sampled(n.workers, 'worker runs'),
      sampled(n.asked, 'new asks for you'), h('span', {}, h('span', { class: 'n' + (n.errors ? ' err' : '') }, n.errors), ' errors'),
      n.failedTicks ? h('span', {}, h('span', { class: 'n err' }, n.failedTicks), ' failed ticks') : null,
      null]
      : h('span', { class: 'faint' }, 'Reading canopy’s history…'),
    h('span', { class: 'tl-sp' }, tlWin ? [h('span', {}, 'window ' + tlWinText() + ' · '), h('button', { type: 'button', class: 'linkish', 'data-tlclear': '' }, 'clear')] : h('span', { class: 'faint' }, 'drag across to set a window'),
      ' · ', h('button', { type: 'button', class: 'linkish', 'data-tltoggle': '', 'aria-expanded': String(!tlClosed) }, tlClosed ? 'show' : 'hide')))
  const win = tlWin ? h('div', { class: 'tl-win', style: 'left:calc(96px + (100% - 96px) * ' + ((tlWin[0] - from) / (to - from)).toFixed(4) + ');width:calc((100% - 96px) * ' + ((tlWin[1] - tlWin[0]) / (to - from)).toFixed(4) + ')' }) : null
  el.className = 'tl' + (tlClosed ? ' closed' : '')
  el.replaceChildren(head, h('div', { class: 'tl-body' }, m.lanes.map(lane), win, h('div', { class: 'tl-hit', id: 'tl-hit', role: 'presentation' })),
    h('div', { class: 'axis', 'aria-hidden': 'true' }, axisTicks(from, to, 3).map((t) => h('span', { style: 'left:' + pct(t.x) }, t.text))))
}
const tlAt = (e) => { const r = $('tl-hit').getBoundingClientRect(), [from, to] = tlRange(); return from + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (to - from) }
$('tl').addEventListener('pointerdown', (e) => { if (e.target.id !== 'tl-hit') return; e.preventDefault(); e.target.setPointerCapture(e.pointerId); tlDrag = tlAt(e) })
$('tl').addEventListener('pointermove', (e) => { if (tlDrag == null) return; const t = tlAt(e); if (Math.abs(t - tlDrag) > 6e4) { tlWin = [Math.min(t, tlDrag), Math.max(t, tlDrag)]; drawTimeline() } })
$('tl').addEventListener('pointerup', (e) => {
  if (tlDrag == null) return
  const t = tlAt(e), a = tlDrag
  tlDrag = null
  // A click without a drag picks the hour around it.
  setWindow(Math.abs(t - a) > 6e4 ? [Math.min(t, a), Math.max(t, a)] : [t - 18e5, t + 18e5])
})
$('tl').addEventListener('click', (e) => {
  if (e.target.closest('[data-tlclear]')) return setWindow(null)
  if (e.target.closest('[data-tltoggle]')) { tlClosed = !tlClosed; store.set('timeline.closed', tlClosed); drawTimeline() }
})

// ---- Status: the loop as a wall display — the verdict, the stages, what shipped, CI, backlog age and spend. ----
function statusTab(s, now) {
  const c = censusOf(s, now), gh = s.github
  const samples = (hist && hist.samples) || []
  const [from, to] = tlRange()
  const inDay = samples.filter((x) => { const t = Date.parse(x.at); return t >= from && t <= to })
  // History bars only once there is an hour of samples to draw; before that they would be a picture of nothing.
  const enough = inDay.length >= 6 && Date.parse(inDay[inDay.length - 1].at) - Date.parse(inDay[0].at) >= 36e5
  const spark = (k) => {
    if (!enough || !k) return h('span', { class: 'faint' }, '–')
    const N = 24, bins = Array(N).fill(null)
    for (const x of inDay) { const i = Math.min(N - 1, Math.floor((Date.parse(x.at) - from) / (to - from) * N)); bins[i] = Math.max(bins[i] ?? 0, x[k] ?? 0) }
    const max = Math.max(1, ...bins.map((v) => v ?? 0))
    return h('div', { class: 'spark', role: 'img', 'aria-label': 'Hourly peak over the last 24 hours' }, bins.map((v) => h('i', { style: 'height:' + (v == null ? 0 : Math.max(6, (v / max) * 100)) + '%' })))
  }
  const oldestOf = (xs, f) => { const ts = xs.map((i) => Date.parse(f(i))).filter(Number.isFinite); return ts.length ? new Date(Math.min(...ts)).toISOString() : null }
  const STAGES = [
    ['Awaiting triage', gh.columns.intake.length, null, 'q:intake: filed, not yet triaged', 'status', oldestOf(gh.columns.intake, (i) => i.createdAt), 'opened'],
    ['Parked', c.parked.n, 'parked', DEFS.parked, 'status', oldestOf(gh.columns.waiting, (i) => i.createdAt), 'opened'],
    ['Ready to work', gh.columns.task.length, 'ready', 'q:task: triaged, waiting for a worker slot', 'status', oldestOf(gh.columns.task, (i) => i.createdAt), 'opened'],
    ['Working', c.working.n + (c.working.cap != null ? ' / ' + c.working.cap : ''), 'working', DEFS.working, 'live', null, ''],
    ['Needs you', c.needsYou.n, 'needsYou', DEFS.needsYou, 'inbox', c.needsYou.oldestAt, 'opened'],
    ['In review', c.review.n, null, DEFS.review, 'status', oldestOf(gh.prs || [], (p) => p.createdAt), 'opened'],
    ['Awaiting release', c.release.n, 'release', DEFS.release, 'status', c.release.oldestAt, 'closed'],
  ]
  const flow = h('section', { class: 'st-sec' }, h('h2', {}, 'Where work is', h('span', { class: 'n' }, enough ? 'last 24 hours, hourly peak' : 'history bars appear after an hour of recording')),
    h('div', { class: 'flowt', role: 'table', 'aria-label': 'Where work is' },
      STAGES.map(([label, n, k, def, go, oldest, verb]) => h('button', { type: 'button', class: 'flowr' + (label === 'Needs you' && c.needsYou.n ? ' hot' : ''), role: 'row', 'data-go': go },
        h('span', { class: 'fl-l', role: 'cell' }, label), h('span', { class: 'fl-n', role: 'cell' }, n),
        h('span', { class: 'fl-o', role: 'cell' }, oldest ? 'oldest ' + verb + ' ' + ago(oldest, now) : ''),
        h('span', { class: 'fl-s', role: 'cell' }, spark(k)), h('span', { class: 'fl-d', role: 'cell' }, def)))))
  const days = mergedPerDay(hist, gh.columns.promote, now, 7), dmax = Math.max(1, ...days.map((d) => d.n)), dsum = days.reduce((a, d) => a + d.n, 0)
  const merged = h('section', { class: 'st-sec' }, h('h2', {}, 'Merged per day', h('span', { class: 'n' }, dsum + ' in 7 days')),
    h('div', { class: 'bars7', role: 'img', 'aria-label': days.map((d) => d.day + ' ' + d.n).join(', ') },
      days.map((d) => h('div', { title: d.n + ' merged' }, h('b', {}, d.n || '–'), h('i', { style: 'height:' + (d.n / dmax) * 76 + 'px' }), h('span', {}, d.day)))),
    h('p', { class: 'st-note' }, 'By when each issue closed on a merged PR, from GitHub, plus merges canopy saw happen.'))
  const age = backlogAge(gh.columns, now), AC = ['var(--flow-1)', 'var(--flow-2)', 'var(--flow-3)', 'var(--flow-4)']
  const backlog = h('section', { class: 'st-sec' }, h('h2', {}, 'Backlog age', h('span', { class: 'n' }, age.total + ' open in the loop')),
    h('div', { class: 'agebar', role: 'img', 'aria-label': age.parts.map((p) => p.label + ' ' + p.n).join(', ') }, age.parts.map((p, i) => p.n ? h('i', { style: 'flex:' + p.n + ';background:' + AC[i], title: p.label + ': ' + p.n }) : null)),
    h('div', { class: 'key' }, age.parts.map((p, i) => h('span', {}, h('i', { style: '--c:' + AC[i] }), p.label, h('b', {}, p.n)))),
    h('p', { class: 'st-note' }, 'By when each open issue was opened: awaiting triage, parked, ready, working and needs you. Merged work is not backlog.'))
  const d = s.heartbeat.data, rows = d ? repoRows(d, now) : []
  const watches = rows.flatMap((r) => r.watch.map((w) => ({ r, w })))
  const WORD = { green: 'passing', red: 'failing', unknown: 'unknown' }
  const ci = h('section', { class: 'st-sec' }, h('h2', {}, 'CI', h('span', { class: 'n' }, watches.length ? watches.length + ' watched workflows' : 'none watched')), watches.length
    ? watches.map(({ r, w }) => h('div', { class: 'ci-row' }, h('span', {}, r.slug + ' · ', w.url ? link(w.url, w.name) : w.name, w.checked ? h('span', { class: 'faint' }, w.checked) : null), h('span', { class: 'pill ' + w.tone, title: w.title }, WORD[w.word] || w.word)))
    : h('p', { class: 'st-note' }, 'cambium watches no workflows; set watch in its config to see CI here.'))
  const spend = h('section', { class: 'st-sec' }, costFig(s.cost))
  return [flow, h('div', { class: 'st-grid' }, merged, ci, backlog, spend), ...queues(s, now).slice(1)]
}

const TABS = ['inbox', 'status', 'health', 'live', 'graphs', 'traces', 'intake']
const DEBUG = ['health', 'live', 'graphs', 'traces', 'intake']
const viewOfTab = (t) => (t === 'inbox' || t === 'status' ? t : 'debug')
// #inbox/<owner>/<name>/<n> selects an inbox item; #traces/<id> opens a trace; #graphs/<name> picks a graph.
// #queue (the old Queue tab) opens Status.
const parseHash = () => {
  let [t, id, name, n] = location.hash.slice(1).split('/')
  if (t === 'queue') t = 'status'
  if (t === 'debug') t = 'health'
  if (!TABS.includes(t)) return ['inbox', null, null, null]
  let graph = null
  try { graph = t === 'graphs' && id ? decodeURIComponent(id) : null } catch {}
  return [t, t === 'traces' && /^[0-9a-f]{32}$/.test(id || '') ? id : null, t === 'inbox' && name && /^[1-9][0-9]*$/.test(n || '') ? id + '/' + name + '#' + n : null, graph]
}
let [tab, traceSel, hashSel, hashGraph] = parseHash(), last = null, traceState = null
if (hashSel) { ibSel = hashSel; ibOpen = true }
if (hashGraph) gxSel = hashGraph
const traceKey = () => (traceSel ? '/api/traces/' + traceSel : '/api/traces')
async function loadTraces() {
  if (tab !== 'traces') return
  const key = traceKey()
  try {
    const r = await fetch(key, { cache: 'no-store' })
    const j = await r.json()
    traceState = { key, data: r.ok ? j : null, error: r.ok ? null : j.error || 'HTTP ' + r.status }
  } catch (err) {
    traceState = { key, data: null, error: (err && err.message) || 'no answer' }
  }
}

// The browser tab carries health too, by color and shape: the oakgreen tree ring when healthy, a triangle on a
// warning, a square on a failure, a plain hollow circle when the canopy server is unreachable.
const RING_PATHS = ['M480 250A230 230 0 1 1 20 250 230 230 0 1 1 480 250', 'M430 250A180 180 0 0 1 262.008 429.599 180 180 0 0 1 71.602 273.962 180 180 0 0 1 214.191 73.598 180 180 0 0 1 423.62 202.503',
  'M330 250H430', 'M370.161 299.613A130 130 0 0 1 224.154 377.405 130 130 0 0 1 120.005 248.866 130 130 0 0 1 226.382 122.163 130 130 0 0 1 371.008 202.492',
  'M314.416 297.44A80 80 0 0 1 225.033 326.004 80 80 0 0 1 170 250a80 80 0 0 1 55.033-76.004 80 80 0 0 1 89.383 28.565']
const ICON = {
  ok: ['#3c9057', (g) => { g.scale(32 / 500, 32 / 500); Object.assign(g, { lineWidth: 44, lineCap: 'round', lineJoin: 'round' }); for (const d of RING_PATHS) g.stroke(new Path2D(d)) }],
  warn: ['#d9a640', (g) => { g.beginPath(); g.moveTo(16, 3); g.lineTo(30, 29); g.lineTo(2, 29); g.closePath(); g.fill() }],
  err: ['#e0624f', (g) => { g.beginPath(); g.roundRect(3, 3, 26, 26, 6); g.fill() }],
  down: ['#87a08d', (g) => { g.beginPath(); g.arc(16, 16, 11, 0, 2 * Math.PI); g.lineWidth = 5; g.stroke() }],
}
let iconTone = null
function setIcon(tone) {
  if (tone === iconTone || !ICON[tone]) return
  const cv = Object.assign(document.createElement('canvas'), { width: 32, height: 32 }), g = cv.getContext('2d')
  if (!g) return
  iconTone = tone
  const [c, draw] = ICON[tone]
  Object.assign(g, { fillStyle: c, strokeStyle: c })
  draw(g)
  let el = document.querySelector('link[rel=icon]')
  if (!el) document.head.append((el = Object.assign(document.createElement('link'), { rel: 'icon' })))
  el.href = cv.toDataURL('image/png')
}

// The rail: Inbox with what needs you, Status with the loop's lamp, Debug with what has gone wrong lately.
function tabs(s, now) {
  const m = tabsOf(s), c = censusOf(s, now), [tone, why] = m.health, n = c.needsYou.n
  document.body.dataset.health = tone
  setIcon(tone)
  $('n-inbox').textContent = n
  $('n-inbox').className = n ? 'attn' : ''
  $('nav-inbox').setAttribute('aria-label', 'Inbox: ' + plural(n, 'item needs', 'items need') + ' you')
  const lamp = { working: 'ok', idle: 'ok', waiting: 'warn', warn: 'warn', down: 'err' }[c.verdict.tone] || ''
  $('l-status').className = 'lamp ' + lamp
  $('nav-status').title = 'The loop: ' + c.verdict.text
  $('nav-status').setAttribute('aria-label', 'Status: ' + c.verdict.text)
  const errs = hist ? timelineModel(hist, Date.now() - 36e5, Date.now()).counts.errors : 0
  $('n-debug').textContent = errs
  $('n-debug').className = errs ? 'attn' : ''
  $('nav-debug').title = plural(errs, 'error', 'errors') + ' in the last hour · health: ' + why
  $('nav-debug').setAttribute('aria-label', 'Debug: ' + $('nav-debug').title)
  const view = viewOfTab(tab)
  for (const v of ['inbox', 'status', 'debug']) $('nav-' + v).removeAttribute('aria-current')
  $('nav-' + view).setAttribute('aria-current', 'page')
  const d = s.heartbeat.data
  $('foot').replaceChildren(d ? h('b', {}, d.mode) : h('b', {}, 'no heartbeat'), d && d.tick ? 'tick ' + (d.tick.n ?? '') : '', h('br'), s.heartbeat.ageMs != null ? dur(s.heartbeat.ageMs) + ' ago' : '')
  subnavBadges = m
}
let subnavBadges = null
function subnav() {
  const m = subnavBadges, LABEL = { health: 'Health', live: 'Live', graphs: 'Graphs', traces: 'Traces', intake: 'Intake' }
  const badge = (t) => {
    if (!m) return null
    if (t === 'health') return h('span', { class: 'dot ' + m.health[0], title: m.health[1] })
    if (t === 'live') return h('span', { class: 'count' }, m.live.n)
    // The count is cambium's runs only when cambium is tracing; other services' traces would read as loop activity.
    if (t === 'traces') return last && censusOf(last, Date.now()).tracing && !censusOf(last, Date.now()).tracing.on
      ? h('span', { class: 'count', title: 'cambium is not tracing; ' + m.traces.why + ' from other services' }, 'off')
      : h('span', { class: 'count' + (m.traces.attn ? ' attn' : ''), title: m.traces.why }, m.traces.n)
    if (t === 'intake') return h('span', { class: 'count' + (m.intake.attn ? ' attn' : ''), title: m.intake.why }, m.intake.n)
    return null
  }
  return h('nav', { class: 'subnav', role: 'tablist', 'aria-label': 'Debug views' }, DEBUG.map((t) =>
    h('button', { type: 'button', class: 'tab', role: 'tab', id: 'tab-' + t, 'data-tab': t, 'aria-selected': String(t === tab), tabindex: t === tab ? 0 : -1, 'data-fk': 'tab:' + t }, LABEL[t], badge(t))))
}

async function go(t, focus) {
  if (t === 'queue') t = 'status'
  if (t === 'debug') t = 'health'
  if (!TABS.includes(t)) return
  tab = t
  traceSel = null
  history.replaceState(null, '', t === 'inbox' && ibSel ? ibHash(ibSel) : t === 'graphs' && gxSel ? '#graphs/' + encodeURIComponent(gxSel) : '#' + t)
  $('main').scrollTo(0, 0)
  if (last) render(last)
  if (focus) ($('tab-' + t) || $('nav-' + viewOfTab(t)))?.focus()
  if (t === 'traces') {
    await loadTraces()
    if (last) render(last)
  }
}

$('rail').addEventListener('click', (e) => {
  const b = e.target.closest('[data-nav]')
  if (!b) return
  const v = b.dataset.nav
  go(v === 'debug' ? (DEBUG.includes(tab) ? tab : store.get('debug.tab', 'health')) : v)
})
$('top').addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) go(b.dataset.go) })
// Debug's pills: arrows move between them, as a tab list.
$('main').addEventListener('keydown', (e) => {
  if (!e.target.closest || !e.target.closest('.subnav')) return
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
  if (!step) return
  e.preventDefault()
  go(DEBUG[(DEBUG.indexOf(tab) + step + DEBUG.length) % DEBUG.length], true)
})
$('main').addEventListener('input', (e) => { if (e.target.id === 'answer') drafts.set(e.target.dataset.key, e.target.value) })
$('main').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-go]')
  if (b) return go(b.dataset.go, true)
  const tb = e.target.closest('.subnav [data-tab]')
  if (tb) { store.set('debug.tab', tb.dataset.tab); return go(tb.dataset.tab, true) }
  const ab = e.target.closest('[data-act]')
  if (ab) { e.stopPropagation(); return runAct(ab.dataset.act, ab.dataset.actKey) }
  if (e.target.closest('[data-tlclear]')) return setWindow(null)
  if (e.target.closest('.row a')) return
  if (tab === 'live') {
    const n = e.target.closest('.lv .g-node')
    if (n) return lvJump(n.closest('[data-lv]').dataset.lv, n.dataset.node)
  }
  const gb = e.target.closest('[data-graph],[data-gx-drawer],[data-gx-close],[data-gx-play],#gx-tl,.g-node')
  if (gb) {
    if (gb.dataset.graph) return gxPick(gb.dataset.graph)
    if (gb.dataset.gxDrawer != null) return gxToggleDrawer()
    if (gb.dataset.gxClose != null) return gxCloseDrawer()
    if (gb.dataset.gxPlay != null) { gxPaused = !gxPaused; if (last) render(last); return }
    if (gb.id === 'gx-tl' && gx) {
      const r = gb.getBoundingClientRect()
      gx.clock = Math.max(0, Math.min(0.999, (e.clientX - r.left) / r.width)) * gx.sched.loop
      gx.played = gx.clock
      return
    }
    if (gb.dataset.node) { gxPin = gxPin === gb.dataset.node ? null : gb.dataset.node; gxHover = gb.dataset.node; return gxShowTip(gxHover) }
  }
  const cp = e.target.closest('[data-copy]')
  if (cp) {
    const done = (t) => { cp.textContent = t }
    if (navigator.clipboard) navigator.clipboard.writeText(cp.dataset.copy).then(() => done('Copied'), () => done('Select it to copy'))
    else done('Select it to copy')
    return
  }
  const mb = e.target.closest('[data-menu]')
  if (mb) { ibMenu = ibMenu === mb.dataset.menu ? null : mb.dataset.menu; if (last) render(last); return }
  // .row only: the pane and the answer box carry data-key too, and a click in them must not hand focus back to the list.
  const ctl = e.target.closest('[data-sort],[data-tag],[data-clear],.row[data-key],[data-back],[data-retry]')
  if (ctl) {
    const ds = ctl.dataset
    if (ds.key) return select(ds.key, { open: true, focus: true })
    if (ds.back != null) { ibOpen = false; if (last) render(last); return ibSel && focusRow(ibSel) }
    if (ds.retry != null) { const it = ibShown.find((x) => x.key === ibSel); return it && loadDetail(it, true) }
    const chip = ctl.classList.contains('chip')
    if (ds.sort) { ibSort = ds.sort; ibMenu = null }
    else if (ds.tag) ibTags.has(ds.tag) ? ibTags.delete(ds.tag) : ibTags.add(ds.tag)
    else { ibTags.clear(); ibMenu = null }
    store.set('inbox.sort', ibSort)
    store.set('inbox.tags', [...ibTags])
    if (last) render(last)
    if (ds.sort) $('ib')?.querySelector('[data-menu=sort]')?.focus()
    // A removed chip or a clear takes its button away: land on the next chip, else the first filter.
    if (chip || ds.clear != null) ($('ib')?.querySelector('.ib-active .chip') || $('ib')?.querySelector('[data-menu]'))?.focus()
    return pump()
  }
  const fr = e.target.closest('[data-frame]')
  if (fr) {
    flameKey = fr.dataset.frame
    if (last) render(last)
    return document.querySelector('.fr[data-frame="' + CSS.escape(flameKey) + '"],.crumbs [data-frame="' + CSS.escape(flameKey) + '"]')?.focus({ preventScroll: true })
  }
  const more = e.target.closest('[data-more]')
  if (more) {
    const k = more.dataset.more
    openMore.has(k) ? openMore.delete(k) : openMore.add(k)
    if (last) render(last)
    return document.querySelector('[data-more="' + CSS.escape(k) + '"]')?.focus({ preventScroll: true })
  }
  const ses = e.target.closest('[data-session]')
  if (ses) {
    const sid = ses.dataset.session, jump = ses.dataset.jump != null
    if (jump && openSessions.has(sid)) return $('ses-' + sid)?.scrollIntoView({ block: 'start' })
    await openSession(sid)
    if (last) render(last)
    const el = $('ses-' + sid)
    if (jump) el?.scrollIntoView({ block: 'start' })
    return el?.focus({ preventScroll: true })
  }
  if (e.target.closest('[data-quiet]')) {
    showQuiet = !showQuiet
    if (last) render(last)
    return document.querySelector('[data-quiet]')?.focus({ preventScroll: true })
  }
  const sp = e.target.closest('[data-span]')
  if (!sp) return
  const id = sp.dataset.span
  if (openSpans.has(id)) openSpans.delete(id)
  else openSpans.add(id)
  if (last) render(last)
  document.querySelector('[data-span="' + id + '"]')?.focus({ preventScroll: true })
})
// An open filter or sort menu closes on a click anywhere outside it.
document.addEventListener('click', (e) => {
  if (!ibMenu || e.target.closest('.dd')) return
  ibMenu = null
  if (last) render(last)
})
// The answer box: ⌘/Ctrl-Enter sends. r jumps to it from the list.
document.addEventListener('keydown', (e) => {
  if (tab !== 'inbox' || e.defaultPrevented) return
  if (e.target.id === 'answer' && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); return runAct('answer', e.target.dataset.key) }
  if (e.key === 'r' && !e.metaKey && !e.ctrlKey && !e.altKey && !(e.target.closest && e.target.closest('input,textarea,select,[contenteditable]')) && $('answer')) {
    e.preventDefault(); ibOpen = true; return $('answer').focus()
  }
})
// Inbox keys: j/k (and arrows in the list) move, Enter reads, o opens on GitHub, Escape goes back on narrow screens.
document.addEventListener('keydown', (e) => {
  if (tab !== 'inbox' || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return
  const t = e.target
  if (ibMenu && e.key === 'Escape') {
    e.preventDefault()
    const id = ibMenu
    ibMenu = null
    if (last) render(last)
    return $('ib')?.querySelector('[data-menu="' + CSS.escape(id) + '"]')?.focus()
  }
  if (t.closest && t.closest('.dd')) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    const opts = [...($('ib')?.querySelectorAll('.menu .opt') || [])]
    if (step && opts.length) {
      e.preventDefault()
      const i = opts.indexOf(t)
      opts[i < 0 ? (step > 0 ? 0 : opts.length - 1) : (i + step + opts.length) % opts.length].focus()
    }
    return
  }
  if (t.closest && t.closest('input,textarea,select,[contenteditable],#tabs')) return
  const inList = !!(t.closest && t.closest('[role=listbox]'))
  const step = { j: 1, k: -1 }[e.key] || (inList ? { ArrowDown: 1, ArrowUp: -1 }[e.key] : 0)
  if (step) { e.preventDefault(); return move(step, inList) }
  if (inList && (e.key === 'Home' || e.key === 'End')) {
    e.preventDefault()
    const it = e.key === 'Home' ? ibShown[0] : ibShown[ibShown.length - 1]
    return it && select(it.key, { focus: true })
  }
  if (inList && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); return ibSel && select(ibSel, { open: true, focusPane: true }) }
  if (e.key === 'o' && !t.closest('a,button')) { const u = selectedUrl(); if (/^https:/.test(u || '')) { e.preventDefault(); window.open(u, '_blank', 'noopener') } return }
  if (e.key === 'Escape' && ibOpen && matchMedia('(max-width:900px)').matches) { ibOpen = false; if (last) render(last); if (ibSel) focusRow(ibSel) }
})
addEventListener('hashchange', async () => {
  const before = traceSel
  let sel
  let graph
  ;[tab, traceSel, sel, graph] = parseHash()
  if (sel) { ibSel = sel; ibOpen = true }
  if (graph && graph !== gxSel) { gxSel = graph; gxPin = null }
  if (traceSel !== before) { openSpans = new Set(); flameKey = ''; openSessions = new Set(); openMore = new Set(); sessionLogs = new Map(); window.scrollTo(0, 0) }
  if (last) render(last)
  await loadTraces()
  if (last) render(last)
})

let lastTraceSig = null
const traceSig = () => {
  const d = traceState && traceState.data
  return JSON.stringify([traceState && traceState.key, traceState && traceState.error, d && d.summary && [d.summary.spans, d.summary.end],
    [...openSpans], showQuiet, flameKey, [...openSessions], [...openMore], [...sessionLogs].map(([k, v]) => [k, !!v.loading, !!v.error])])
}
function render(s) {
  last = s
  traceIdx = (s.traces && s.traces.byIssue) || {}
  costFlagUsd = s.cost && s.cost.flagUsd != null ? s.cost.flagUsd : null
  const now = Date.parse(s.now) || Date.now()
  const d = s.heartbeat.data
  const body = []
  let split = null
  const view = viewOfTab(tab)
  if (view === 'debug') body.push(subnav())
  if (tab === 'inbox') for (const x of inbox(s, now)) if (x instanceof Node) body.push(x); else body.push((split = x).ib)
  if (tab === 'status') body.push(...statusTab(s, now))
  if (tab === 'live') body.push(...liveTab(s, now))
  if (tab === 'graphs') body.push(...graphsTab(s))
  if (tab === 'traces') body.push(tracesTab(now))
  if (tab === 'intake') body.push(...intakeTab(s, now))
  if (tab === 'health') {
    if (d) body.push(summary(d), repos(d, now), h('div', { class: 'detail' }, workers(d, s.heartbeat.ageMs), events(d)))
    else body.push(section('Health', null, h('div', { class: 'empty' }, 'Ticks, workers and events appear once cambium writes a readable heartbeat; see the message above.')))
  }
  tabs(s, now)
  for (let i = body.length - 1; i >= 0; i--) if (!body[i]) body.splice(i, 1)
  const focused = document.activeElement, href = focused && focused.getAttribute && focused.getAttribute('href')
  const fk = focused && focused.dataset && focused.dataset.fk
  const caret = focused && focused.id === 'answer' ? [focused.selectionStart, focused.selectionEnd] : null
  const scrolled = [...document.querySelectorAll('.events,.scroll,.menu,.ib-rows,#main')].map((el) => [el.id ? '#' + el.id : el.className, el.scrollTop, el.scrollLeft])
  $('census').replaceChildren(censusBand(s, now))
  $('truth').replaceChildren(...truthStrip(s, now))
  $('main').className = tab === 'inbox' && split ? 'board-view' : ''
  const ib = $('ib'), oldPane = $('ib-pane')
  const paneWas = oldPane && { key: oldPane.dataset.key, top: oldPane.scrollTop, open: [...oldPane.querySelectorAll('details')].map((x) => x.open) }
  if (split && !split.pane && ib && $('ib-pane')) {
    // The pane hasn't changed: patch around it so a selection, scroll position, a draft or open <details> survive the poll.
    ib.className = split.ib.className
    ib.querySelector(':scope > .ib-side').replaceWith(split.side)
    for (const c of [...$('main').children]) if (c !== ib) c.remove()
    ib.before(...body.filter((x) => x !== split.ib))
  } else if (($('gx') && body.includes($('gx'))) || ($('lv') && body.includes($('lv')))) {
    // The graph drawing is kept (graphsTab or liveTab patched it): swap what sits around it, leave it in place.
    const gxEl = body.includes($('gx')) ? $('gx') : $('lv')
    for (const c of [...$('main').children]) if (c !== gxEl) c.remove()
    gxEl.before(...body.filter((x) => x !== gxEl))
  } else if (tab === 'traces' && traceSel && traceSig() === lastTraceSig && $('main').querySelector('.trace-head') && !$('down')) {
    // An unchanged trace stays as it is, so reading or selecting in a session log survives the poll.
  } else {
    lastTraceSig = tab === 'traces' && traceSel ? traceSig() : null
    $('main').replaceChildren(...body)
    const p = $('ib-pane')
    if (p && paneWas && p.dataset.key === paneWas.key) {
      p.querySelectorAll('details').forEach((x, i) => { if (paneWas.open[i]) x.open = true })
      p.scrollTop = paneWas.top
    }
  }
  document.body.classList.remove('down')
  $('down')?.remove()
  for (const [sel, top, left] of scrolled) {
    const el = sel[0] === '#' ? $(sel.slice(1)) : document.getElementsByClassName(sel)[0]
    if (el) Object.assign(el, { scrollTop: top, scrollLeft: left })
  }
  if (fk) {
    const el = document.querySelector('[data-fk="' + CSS.escape(fk) + '"]')
    el?.focus({ preventScroll: true })
    if (el && caret && el.setSelectionRange) el.setSelectionRange(caret[0], caret[1])
  } else if (href) [...document.querySelectorAll('a')].find((a) => a.getAttribute('href') === href)?.focus({ preventScroll: true })
  if (tab === 'inbox') pump()
  const n = censusOf(s, now).needsYou.n
  document.title = (n ? '(' + n + ') ' : '') + 'canopy' + (d ? ' · ' + d.mode : '') + (s.heartbeat.stale ? ' · stale' : '')
}

// Poll /api/state. A request that takes longer than POLL_TIMEOUT_MS is abandoned and the page says the server is
// slow, rather than freezing on old data; an answer identical to the last one (bar its clock) is not redrawn more
// than every 30 s, so the page does nothing while nothing changes.
let pollMs = 5000, pollTimer = 0, lastText = '', lastDrawn = 0
const POLL_TIMEOUT_MS = 12000
function pollSoon(ms) { clearTimeout(pollTimer); pollTimer = setTimeout(poll, ms) }
async function poll() {
  clearTimeout(pollTimer)
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), POLL_TIMEOUT_MS)
  try {
    const r = await fetch('/api/state', { cache: 'no-store', signal: ctl.signal })
    const text = await r.text()
    const s = JSON.parse(text)
    if (!r.ok) throw new Error(s.error || r.status)
    pollMs = s.pollMs || pollMs
    await loadTraces()
    loadHistory()
    const sig = text.replace(/"now":"[^"]*"/, '')
    if (sig !== lastText || Date.now() - lastDrawn > 30000 || $('down') || $('bug') || tab === 'traces') {
      lastText = sig
      lastDrawn = Date.now()
      try {
        render(s)
        $('bug')?.remove()
      } catch (bug) {
        // A bug in the page, not an outage: say which, keep what is on screen, and try again on the next poll.
        console.error(bug)
        $('bug')?.remove()
        $('truth').prepend(h('div', { id: 'bug', class: 'err' }, h('b', {}, 'canopy hit a bug drawing ' + tab + ': '), String((bug && bug.message) || bug),
          '. The data is fine; other views still work. Retrying on the next poll.'))
      }
    }
  } catch (err) {
    $('down')?.remove()
    document.body.classList.add('down')
    setIcon('down')
    document.title = 'canopy · unreachable'
    const why = err && err.name === 'AbortError' ? 'no answer in ' + dur(POLL_TIMEOUT_MS) : (err && err.message) || 'no answer'
    $('truth').prepend(h('div', { id: 'down', class: 'err' }, h('b', {}, "Can't reach the canopy server: "), why,
      (last ? '. Showing the last data it sent, from ' + ago(last.now, Date.now()) + '; retrying' : '. Nothing read yet; retrying') + ' every ' + dur(pollMs) + '.'))
    if (!last) $('main').replaceChildren(h('section', { class: 'calm' }, h('p', {}, h('b', {}, 'No answer from canopy yet.')), h('p', { class: 'muted' }, 'Is it still running? oakgreen restart canopy starts it again.')))
  } finally {
    clearTimeout(timer)
  }
  pollTimer = setTimeout(poll, pollMs)
}
addEventListener('focus', () => pollSoon(0))
drawTimeline()
poll()
`

/** The whole page: inline CSS and JS, no external requests, no build step. */
export const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#1f6f68" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#123f3b" media="(prefers-color-scheme: dark)">
<title>canopy</title>
<style>${CSS}</style>
</head>
<body>
<nav id="rail" aria-label="canopy">
<span class="mark" aria-hidden="true">${RING}</span>
<button class="nav" type="button" id="nav-inbox" data-nav="inbox" aria-current="page"><b id="n-inbox">–</b>Inbox</button>
<button class="nav" type="button" id="nav-status" data-nav="status"><span class="lamp" id="l-status"></span>Status</button>
<button class="nav" type="button" id="nav-debug" data-nav="debug"><b id="n-debug">–</b>Debug</button>
<div class="foot" id="foot"></div>
</nav>
<div id="app">
<div id="top"><div id="census"><div class="census"><div class="verdict"><strong>Reading cambium and GitHub…</strong><span>The first read of each repo's queues can take a few seconds.</span></div></div></div></div>
<div id="truth" class="truth" aria-live="polite"></div>
<div id="tl" class="tl" aria-label="The last 24 hours"></div>
<main id="main" aria-live="off"><section class="calm"><span class="wm" aria-hidden="true">${RING}</span><p><b>Reading cambium and GitHub…</b></p></section></main>
</div>
<script>${JS}</script>
</body>
</html>
`
