# oakgreen plugin

An agent plugin with three skills. `oakgreen-setup` is a guided wizard that sets up the oakgreen stack on a machine. It asks which components to set up (graft and its GitHub App, cambium, the OTel collector and cambium's `OTEL_*` env, mycelium, canopy, canker, deadwood) and how to configure each one. It asks before every step that changes the machine and does the work through the [`oakgreen`](../oakgreen) CLI (`doctor`, `setup --dry-run`, `start`, `services`). Steps only a human can do, such as creating the GitHub App or writing secrets, come as instructions, each with a check. The run ends when `oakgreen doctor` passes for the chosen components.

`oakgreen-decide` (with the `/oakgreen:decide <owner/repo#n>` command) works a cambium Human Queue decision, an issue labelled `ask:decide` + `ask:session`, with a person in Claude Code. See [Decide](#decide).

`oakgreen-visual-review` makes one page where a person compares design options with today's look and answers with codes such as `1B 2A`. See [Visual review](#visual-review).

## Install

**Claude Code**, from this repo's marketplace:

```sh
claude plugin marketplace add oakgreencc/monorepo
claude plugin install oakgreen@oakgreencc
```

Then ask for it ("set up oakgreen for my repo") or run `/oakgreen:oakgreen-setup`; for a decision, run `/oakgreen:decide owner/repo#42`, or start from the session brief cambium writes for the issue. For a visual choice, ask "show me options for the header" in any repo.

**Kiro**: Powers panel → Add Custom Power → Import power from a repository URL → `https://github.com/oakgreencc/monorepo/tree/main/packages/plugin`. A local checkout works too: Import power from a folder → `packages/plugin`. The skill alone also installs as a Kiro skill: Agent Steering & Skills → Import a skill → `…/packages/plugin/skills/oakgreen-setup`.

## Decide

`/oakgreen:decide <owner/repo#n>` drives cambium's [decide graph](../cambium#the-decide-graph) from the session. cambium owns the process: `cambium decide show` prints where the decision stands and what the next step needs; `cambium decide advance <ref> --output <file|->` checks the session's output for that step against its schema, follows the edge, writes the `cambium:decide` checkpoint comment and prints the next step. A refused output lists every problem and leaves the checkpoint as it was. The session does the steps and talks to the person:

1. **open, orient**: restate the question, then gather the facts it depends on, each with a source, from the sources the lens names; list the open sub-decisions.
2. **mock** (visual asks only): one private page with all the options, made with the [visual review](#visual-review) skill. The round links it and uses its question numbers and letters, so you can answer `1B 2A`; the final yes is still asked at confirm. When publishing isn't available: one static HTML mock per option. cambium saves them next to the checkpoint copy in `~/.oakgreen/cambium/decide/<owner>__<repo>/issue-<n>/mocks/` and links them from the round.
3. **ask-round, await-answers, apply-answers**: at most 5 numbered questions, each with a recommendation worded so "yes" accepts; the person's reply is mapped back, and a question a fact can answer goes back to orient instead. Rounds repeat until nothing is open.
4. **draft, confirm**: the decision in the lens's template, a completeness check, then yes, edit or abandon. cambium refuses a "yes" on an incomplete decision.
5. **commit**: cambium files the follow-ups as `q:intake` and posts the decision on the issue as the person's answer (`cambium:answer`), which sends it back to triage.

Its rules come from a partner product flow: decisions are the person's, facts are the agent's; every question carries a recommendation; nothing is committed before the completeness check. The two lenses change where the session looks and the draft's shape, never the steps: **product** (what users get) writes a brief-shaped decision and checks its terms against the glossary; **technical** (how it is built) writes an ADR-shaped one. A session can stop anywhere; the next `/oakgreen:decide` resumes from the checkpoint.

## Visual review

Ask for it in any repo: "show me options for the header", "A/B this design". The agent makes one page from the skill's starter page:

- Today's look and yours sit side by side, on the same screen, theme and scroll position. In a narrow window one shows at a time, pinned above the choices.
- Every question has lettered options. A tap changes the preview, the highlight and the code line together. Nothing is chosen until you tap it, and the agent's own pick is only a label.
- The page and preview are styled from the project's guide (`DESIGN.md`, `.impeccable/design.json`, a brand package or theme tokens). An option that breaks the guide is marked. The page says whether the preview is real components, real styles or screenshots.
- It is published private and updated at the same link. Without a way to publish you get one self-contained HTML file.
- A code is provisional until you say it is final. Then the agent writes the decision, with exact values and pictures, into the issues that build it.

Before you see the page, `scripts/check.mjs` opens it in an iframe at 1440, 1024 and 390 px wide, tall and 600 px short, in every theme, in Chromium and WebKit. It taps every option and fails when highlight, preview and code disagree, or when part of the preview is cut off or out of reach.

```sh
node skills/oakgreen-visual-review/scripts/check.mjs page.html [--playwright <dir>]
node skills/oakgreen-visual-review/scripts/check.mjs page.html --shots <dir> [--codes "1B 2A"]
```

It needs [Playwright](https://playwright.dev), from the current folder or from `--playwright <dir>`. It exits 0 when the page passed, 1 when it failed and 2 when nothing could be checked, and prints `SKIPPED` for a browser it could not start. `--shots` saves pictures instead of checking.

## Layout

| Path                                                | For                                                                                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `.claude-plugin/plugin.json`                        | Claude Code plugin manifest                                                                                                                |
| `plugin.json`                                       | Kiro power manifest ([format](https://kiro.dev/docs/powers/create/), `agent-plugins.org` 1.0.0 schema)                                     |
| `skills/oakgreen-setup/SKILL.md`                    | The skill (Agent Skills format, read by both tools)                                                                                        |
| `skills/oakgreen-setup/references/`                 | Per-component commands and checks, the human-only steps, troubleshooting                                                                   |
| `skills/oakgreen-setup/evals/`                      | Wizard-flow cases in the `claude plugin eval` layout (`<case>/prompt.md`, `case.yaml`, `graders/`), and `trigger-eval.json` for triggering |
| `commands/decide.md`                                | The `/oakgreen:decide <owner/repo#n>` command (Claude Code)                                                                                |
| `skills/oakgreen-decide/SKILL.md`                   | The decide skill: the loop over `cambium decide`, per-step instructions, the completeness check                                            |
| `skills/oakgreen-decide/references/`                | The product (brief-shaped) and technical (ADR-shaped) lenses: sources and draft templates                                                  |
| `skills/oakgreen-visual-review/SKILL.md`            | The visual review skill                                                                                                                    |
| `skills/oakgreen-visual-review/assets/starter.html` | The page agents fill in: layout, picker, code line, theme switch                                                                           |
| `skills/oakgreen-visual-review/scripts/check.mjs`   | The check to run before publishing, and pictures of a chosen look                                                                          |
| `skills/oakgreen-visual-review/evals/`              | Cases and triggers, laid out as for setup                                                                                                  |

## Evals

`oakgreen-setup` and `oakgreen-visual-review` have evals. The setup evals were made with Anthropic's skill-creator. Run a skill's cases with `claude plugin eval skills/<skill> --allow-tools Write,Edit,Bash`. These are real, billed model runs, and they run on this machine, so read the cases first. The trigger set runs through skill-creator's `scripts/run_eval.py --eval-set skills/<skill>/evals/trigger-eval.json --skill-path skills/<skill>`.

## Tests

```sh
npm test
```

The tests check that both manifests agree and have the fields each tool requires, that the marketplace lists the plugin, and that the skill's frontmatter, links and eval cases are well formed. They also check that every `oakgreen <command>` the setup skill names exists in the CLI, that the decide skill names only `cambium decide` verbs cambium has and covers every step, and that the command hands its argument to the skill. The visual review tests run the page check in Chromium on the starter page and on a sample for this repo's docs (`test/sample-page.mjs`), and on pages broken on purpose, which must fail. Without a browser they are skipped, except in CI.

## License

AGPL-3.0-only
