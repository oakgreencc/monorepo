---
title: Choose between designs
description: Compare design options in a working preview and answer with a short code.
sidebar:
  order: 8
---

You need the oakgreen plugin in Claude Code (`claude plugin install oakgreen@oakgreencc`). It works in any repository.

1. Ask for what you want to compare: "show me options for the header", or "A/B this design". Claude sends a link to a private page. If it cannot publish, you get one HTML file to open in a browser.
2. Tap an option. **Today** stays as it is and **Yours** changes. On a narrow window, switch between the two above the preview.
3. Look at every screen and theme. The screen selector and the theme switch change both sides.
4. Select **Copy** and paste the code into the session, for example `Header: 1B 2A`.
5. Say whether it is final. Until you do, nothing is built.

To see something that is not on the page, ask for it. The same link gets the new option. If you have made the page public, Claude asks you before each update.

## Read the page

![A review page: questions with lettered options on the left, today's look and yours side by side on the right.](/visual-review-wide.png)

| On the page | Meaning |
| --- | --- |
| Filled row | you chose this |
| Dashed row | the preview shows this, but you have not chosen it |
| **Claude's pick** | a recommendation; it is never in your code unless you tap it |
| **Breaks guide** | the option goes against a rule in the project's design guide |
| **Not chosen yet** | the questions still open |

The notes under the questions say what the preview is made of: the project's real components, its real styles, or screenshots with the change drawn on top.

After your final yes, Claude writes the decision into the issues that build it, with exact values and pictures. If your answer clashes with an earlier decision, it asks you first.
