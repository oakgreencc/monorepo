---

name: oakgreen-visual-review
description: Makes one interactive page that shows design options side by side, today's look next to the person's version in a working preview, and turns their taps into a short answer such as `1B 2A`. Styled from the project's own brand guide, checked in real browsers, published private. Use for any visual choice in any repo, whenever someone asks to see, compare or pick between looks, such as "show me options for the header", "A/B this design", "mock up a few versions", "what would it look like if…", "which of these layouts", or when you need a person to choose a colour, layout, icon, spacing, type or on-screen wording before you build it. Not for building a design that is already chosen, for checking finished work, or for choices nobody sees, such as an API or a library.
---

# oakgreen visual review

You make one page where a person taps options, sees them in a working preview beside today's look, and answers with codes. You start from a tested page and fill in the options; you do not write the mechanics.

- [assets/starter.html](assets/starter.html): the page. Layout, picker, code line and theme switch are done.
- [scripts/check.mjs](scripts/check.mjs): the check to pass before anyone sees the page.

## 1. Find the choice and the facts

- Name the questions: one per thing the person can choose on its own, at most five. Two to four options each. Options must differ in what is seen.
- **Today's look is always there.** It is the left side of the preview, and an option in every question where today has an answer.
- Read the real screen's source, and look at it running or in a current screenshot. Note every screen, step or state the choice touches, and every theme the project has.
- Find the project's guide, in this order: `DESIGN.md` and its `.impeccable/design.json`, a brand package or guide site, theme tokens in the code. Style the preview and the page from it. When the guide and the shipped code disagree, today's look follows the code, and you tell the person about the difference. With no guide, keep the neutral page style; the page says so.

## 2. Choose the most accurate preview you can build

Take the first that works, and set `preview` in the page to match, so the page says which it is:

1. `components`: the project's real components, bundled for the browser into the file. Mount them once per side in `draw` and render synchronously (React: `flushSync`).
2. `markup`: the project's real tokens, CSS, fonts, icons and assets, with the markup rebuilt from the component source.
3. `screenshots`: current screenshots as the base, with the change drawn on top.

Do not redraw from memory what you can copy from the repo. Use invented names, numbers and content only, never real people's data.

## 3. Fill in the starter

Copy `starter.html` out of the skill, to a temporary folder unless the person wants it in the repo. Edit only between the `EDIT` and `END` marks: the title, the page's colours, the preview's CSS, and `REVIEW`. The comments there explain each field. Then:

- **Few words.** A short label per option, at most one line on its cost.
- **Breaking the guide is allowed, hiding it is not.** Put the rule in `breaks`; the page marks the option.
- **Your pick is a label.** Set `pick` and `why`. Never put it in the answers, the preview or the code: nothing is chosen until the person taps it.
- **The preview works.** Tabs switch, sheets open, fields take text. Keep that state in `state` (`data-go`, `data-set`, `data-field`), so both sides always show the same thing.
- **When a choice shows only in an open sheet or a later step, make that a screen.** The person should not have to hunt for it.
- **The preview has its own size.** Media queries see the window, not the frame: keep the rules for the frame's width and drop the others. For a wide design, show the part that changes at a frame width of about 640 or less; two full desktop screens side by side are too small to judge.
- **One file.** Inline fonts, images and scripts as `data:` or text. A published page cannot load them.

## 4. Check it

```sh
node <this skill>/scripts/check.mjs page.html
```

It opens the page in an iframe at 1440, 1024 and 390 px wide, tall and 600 px short, in every theme, in Chromium and WebKit. It taps every option and compares highlight, preview and code, also after a theme change and a reload. It also fails on preview content that is cut off or cannot be reached. `data-clip-ok` on an element excuses a crop the real design has.

- If Playwright is missing it prints how to install it outside the project; ask before installing.
- Fix every failure in your parts of the page. A `SKIPPED` browser was not checked: say so when you hand over the page. Exit 2 means nothing was checked, so do not call the page checked.
- Then look for yourself: `check.mjs page.html --shots <dir>` saves every screen and theme, wide and narrow. Compare "Today" with the real screen. Try the preview's own controls; the check does not.

## 5. Publish it

- Publish it **private**, with the host's page tool (Claude Code: `Artifact`). Never change who can see it; that is the person's to do.
- Later versions go to the **same link**. If the page has been made public since, updating it needs the person's approval in this session, even if they approved an update before.
- Open the published page yourself if you can and tap one option: a page can pass as a file and fail once published.
- If you cannot publish, hand over the one self-contained HTML file and say where it is.

Send the link, one line on what to choose, what the preview is made of, and any browser that was skipped.

## 6. Take the answer

- **A code is provisional.** `1B 2A` says what they like now. Repeat it in words, ask if it is final, and build, file or close nothing until the person says yes.
- A question they left out is open. Ask; do not fill it with your pick.
- **When an answer clashes** with another answer, an earlier decision or the guide, show the clash and ask. Do not settle it.
- Only the person who asked has to agree, unless they name someone else.
- If they want something else, add it as an option and update the page at the same link. Changed questions clear the saved answers, since the letters may mean something new.

On the final yes, write the decision into every issue that will build it:

- each choice in words and as a code, since the page may change or go away;
- exact values: colours, sizes, spacing, wording, per theme;
- pictures of the chosen look: `check.mjs page.html --shots <dir> --codes "1B 2A"`;
- anything you filled in that they did not choose, labelled as yours.

Then close the decision, if it has an issue. A cambium `ask:decide` issue has its own steps, in the `oakgreen-decide` skill: this page only helps the person choose there.
