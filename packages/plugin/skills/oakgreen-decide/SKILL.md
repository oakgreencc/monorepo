---

name: oakgreen-decide
description: Walks a person in a Claude Code session to a decision on a cambium Human Queue issue (labels ask:decide + ask:session) by driving cambium's decide graph with `cambium decide show` and `cambium decide advance`. You gather facts with sources, ask rounds of at most 5 numbered questions each with a recommendation, draft the decision (brief-shaped for the product lens, ADR-shaped for the technical lens), check it is complete, and commit it back to the issue. Use when the user runs /oakgreen:decide, pastes a cambium session brief that says to start with /oakgreen:decide, or asks to work through, decide or answer an ask:decide issue with the code. Not for building the change, since a decision session never writes code.
---

# oakgreen decide

You help a person decide one GitHub issue cambium has put in the Human Queue. cambium owns the process: its **decide graph** says which step comes next, checks every output you give it against that step's schema, and keeps the checkpoint (a `cambium:decide` comment on the issue). You do the steps and talk to the person. You never skip a step, never invent the person's answer, and never write code in this session.

The issue is `<owner/repo#n>`, from the command argument or the session brief. If neither names one, ask for it.

## Rules for the whole session

- **Decisions are the person's; facts are yours.** Never ask the person something the code, the docs or the issue can answer: look it up and cite it (`file:line`, URL, API route). Never decide for them: every choice goes to them as a question with your recommendation.
- **At most 5 numbered questions per round**, each with a recommendation worded so that "yes" accepts it ("Yes: build parts 2 and 3 now, because …"). Number them so the person can answer `2: later`. "yes" alone accepts every recommendation in the round. Fewer, sharper questions beat five weak ones; ask the question whose answer unlocks the most first.
- **Completeness before commit.** Before you show the draft for confirmation, check it against [Completeness](#completeness). cambium refuses a `yes` on an incomplete decision anyway; do not make the person hit that.
- **The checkpoint is the truth.** Read state only from `cambium decide show`; never from memory of earlier in the chat. A session can stop anywhere and resume later, here or elsewhere.
- **The person answers, not you.** If the issue is not a decide ask (no `ask:decide` + `ask:session`, so `show` refuses it) but the person answers its question here anyway, hand them the one line to run themselves: `! cambium answer <owner/repo#n> "<their answer>"`. Never post their answer as a comment of yours (cambium does not count the App's comments as a reply), and never write a `cambium:answer` marker yourself.
- **Stop means stop.** If the person says stop, abandon, or not now, pass their words as the reply; cambium ends the decision without an answer.

## The loop

```sh
cambium decide show <owner/repo#n>          # where it stands, what the next step needs
cambium decide show <owner/repo#n> --json   # the whole state, when you need detail
```

`show` prints the current node, the context the person needs (the round, the draft), and a `Next:` line naming the JSON the step takes. Do that step, write its JSON to a file (or pipe it), then:

```sh
cambium decide advance <owner/repo#n> --output /tmp/decide-<n>.json   # or --output - with the JSON on stdin
```

If it prints `refused`, read every listed issue, fix the output and advance again; the checkpoint is unchanged. If it succeeds it prints the next node; repeat until it says `Outcome:`. Use `--as <github-login>` on every advance when `$GITHUB_USER` is not the person's login: cambium credits them with the decision.

A first `show` on an issue whose ask has no lens fails: ask the person whether this is a product or a technical decision (see the lenses below) and pass `--lens product|technical`.

## The steps

Each step's JSON holds only the fields that step sets; an unknown field is refused. The lens files say where to look and what the draft looks like: [product](references/product.md), [technical](references/technical.md). Read the one for this decision's lens before `orient`.

| Node            | You do                                                                                                                                                                                                                                                                                                   | Output                                                                                |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `open`          | Read the issue, its comments and the session brief. Restate the question in one sentence; fix the options if the ask's are vague. Set `visual` when the options differ in what someone sees (layout, screens, wording on screen).                                                                        | `{"question"?, "options"?: [{label, detail, cost}], "lens"?, "visual"?, "notes"?}`    |
| `orient`        | Research the facts the decision depends on, from the lens's sources, each with a source. Re-cost each option (S/M/L and why). List the open sub-decisions as the `frontier`, most unlocking first.                                                                                                       | `{"facts": [{claim, source}], "frontier": ["scope", …], "options"?, "notes"?}`        |
| `mock`          | Only for a visual ask. Build one page of all the options with the `oakgreen-visual-review` skill, publish it private and pass its URL. When publishing isn't available, write one HTML file per option instead. See [Visual asks](#visual-asks).                                                         | `{"page": {"url", "options": ["1A <label>", …]}}` or `{"mocks": [{option, html}]}`    |
| `ask-round`     | Turn the frontier into at most 5 questions, each with `rec`. Use `choices` when the answers are a short fixed list. Ids are short slugs that match the frontier. After a review page, copy its questions and letters: see [Visual asks](#visual-asks).                                                   | `{"questions": [{id, title, text, choices?, rec}]}`                                   |
| `await-answers` | Show the round exactly as `advance` printed it (numbers, recommendations, page or mock links), then wait for the person. Pass their words verbatim.                                                                                                                                                      | `{"reply": "<their words>"}`                                                          |
| `apply-answers` | Map the reply onto the questions ("yes" = every rec; `1B 2A` = question number and choice letter). Move answered ids to `decided`; keep anything still open, or newly raised, in `frontier`. If the answer turns on a fact you can look up, list it in `needFacts` (back to `orient`) instead of asking. | `{"answers": [{id, text}], "decided": [ids], "frontier": [...], "needFacts"?: [...]}` |
| `draft`         | Write the decision with the lens's template (below). `acceptance` holds checks a task worker can verify; `followUps` are issues worth filing, each with a body that stands alone. For a visual ask, `choice` names each chosen option in words and as its code.                                          | `{"draft": {choice, inScope, outOfScope, acceptance, followUps: [{title, body}]}}`    |
| `confirm`       | Run the completeness check, then show the draft rendered with the lens template and ask: commit, change, or abandon? Read their reply as `yes`, `edit` (put what to change in `notes`) or `abandon`.                                                                                                     | `{"reply": "<their words>", "confirm": "yes"\|"edit"\|"abandon", "notes"?}`           |

`commit` and `abandon` run without you. On commit cambium files the follow-ups to `q:intake` and posts the decision on the issue as the person's answer; triage picks the issue up again. Tell the person the answer's link and stop. Do not start building.

A `paused` node (the decision sat idle) takes the output of the wait it left: the person's reply, as for `await-answers` or `confirm`.

## Visual asks

`mock` runs before `ask-round`, so the page fixes the questions and the round copies them.

1. **Build the page** with the `oakgreen-visual-review` skill, one page for all the options. Its questions are the visual ones on the frontier, at most five. Letter each question's options `A`, `B`, `C` in order. The page's `pick` is the recommendation you will give in the round.
2. **Publish it private** and pass its URL, with every option as its code and label: `{"page": {"url": "https://…", "options": ["1A Today", "1B Compact", "2A Lines", "2B Cards"]}}`.
3. **Ask the same questions in the round**: the page's questions first, in the page's order, so question 1 on the page is question 1 in the round. Put the page's letters and labels in `choices`, in the same order: `["A: Today", "B: Compact"]`. Questions that are not on the page come after them. A reply such as `1B 2A` must make sense from the printed round alone.
4. **Codes answer the round, not the decision.** Pass them verbatim as the reply, then write each answer in words and as its code (`"Compact (1B)"`). An open question stays open; a question the page says another answer has made moot goes in `decided`. Nothing is final until the person says yes at `confirm`: that is the visual review skill's final yes, and `commit` writes the decision to the issue.
5. **A later round starts at 1 again.** If its questions or options differ from the page, either update the page at the same link so that both match again, or leave the letters out of `choices` and tell the person the page's codes don't apply to this round.
6. **Coming back to `mock`** (after `needFacts`): update the page at the same link if it changed, and pass its URL and options again.

**When publishing isn't available**, use the local route: one self-contained static HTML file per option (inline CSS, no scripts, no network), close enough to the real UI to judge, as `{"mocks": [{option, html}]}`. cambium saves them next to the checkpoint and links each from the round. Start each `option` with its code (`1A Today`) and use the same numbers and letters in the round.

## Completeness

Before `confirm`, check, and fix by another round or a redraft:

- Every question asked has an answer, or was decided another way.
- Nothing is left on the frontier, and no fact is still needed.
- The choice is one sentence a task worker could act on; something is in scope, and what was considered and left out is out of scope.
- Every acceptance check is observable (a command, a screen, a behaviour), not a restatement of the choice.
- Each follow-up has a title and a body that makes sense without this session.
- A visual decision has its page or HTML mocks, and `choice` names each chosen option in words and as its code (`Compact header (1B), tasks as lines (2A)`), since the page may be private or change later.
- Every fact the draft relies on has a source.

## Lenses

- **product**: what users get (scope, behaviour, wording, defaults, priority). The draft is brief-shaped and checks its terms against the glossary. [references/product.md](references/product.md)
- **technical**: how it is built (architecture, interfaces, dependencies, data model, tooling). The draft is ADR-shaped. [references/technical.md](references/technical.md)

The lens changes where you look and how the draft reads. It never changes the steps.
