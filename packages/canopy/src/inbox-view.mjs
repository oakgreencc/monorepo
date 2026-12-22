// @ts-check
// The Inbox tab's model beyond the list itself (inbox.mjs): what the tab says when it is empty, which item is
// selected, the filter menus, the figures and the reading pane's parts. Pure functions of their arguments, format.mjs
// and queue-view.mjs, because page.mjs inlines their source with `toString()`; tests call them directly.
import { ago, plural, usd } from './format.mjs'
import { flaggedOf, inFlight, strandedOf, tallyOf } from './queue-view.mjs'

/**
 * What the Inbox says instead of a list when nothing needs you, or null when something does: no repos to read, a
 * failed read (so it may be incomplete), or calm with what is queued (`queue`: offer the Queue tab).
 * @param {any} gh /api/state's `github`
 * @returns {{ title: string, text: string, queue: boolean } | null}
 */
export function inboxCalm(gh) {
  if (gh.columns.human.length || flaggedOf(gh).length || strandedOf(gh).length) return null
  if (!gh.repos.length)
    return {
      title: 'No repositories to read.',
      text: "Pass --repo owner/name to canopy, or list repos in cambium's config.",
      queue: false,
    }
  const failed = gh.repos.filter((/** @type {any} */ r) => !r.ok).map((/** @type {any} */ r) => r.slug)
  if (gh.problem && !gh.repos.some((/** @type {any} */ r) => r.fetchedAt))
    return {
      title: 'The inbox may be incomplete.',
      text: 'No queue view from cambium; see the banner above.',
      queue: false,
    }
  if (failed.length)
    return {
      title: 'The inbox may be incomplete.',
      text: 'GitHub read failed for ' + failed.join(', ') + '; see the error above.',
      queue: false,
    }
  return {
    title: 'Nothing needs you.',
    text:
      plural(inFlight(gh), 'issue', 'issues') +
      ' queued · ' +
      plural(gh.prs.length, 'agent PR', 'agent PRs') +
      ' open · ',
    queue: true,
  }
}

/**
 * Which item the pane shows. The selection holds while it is in the list; an issue that has left the inbox stays
 * open (`gone`) when it was already read, rather than jumping away while someone reads it. Otherwise the first
 * shown item, or none (`moved`).
 * @param {{ key: string }[]} all every inbox item @param {{ key: string }[]} shown those the filters let through
 * @param {string | null} key the selected key @param {boolean} read the selected issue has been read
 */
export function pickSelected(all, shown, key, read) {
  const sel = shown.find((x) => x.key === key) || null
  if (sel) return { sel, key, gone: false, moved: false }
  if (key && !all.some((x) => x.key === key) && read) return { sel: null, key, gone: true, moved: false }
  const first = shown[0] || null
  return { sel: first, key: first ? first.key : null, gone: false, moved: true }
}

/** A tag's words in a menu or chip. @param {{ id: string, value?: string }} t */
export function tagText(t) {
  if (t.id === 'kind:human') return 'q:human'
  if (t.id === 'kind:stranded') return 'stranded'
  if (t.id === 'kind:cost') return 'session candidate'
  if (t.id === 'flag:cost') return 'over budget'
  return t.id.startsWith('label:') || t.id.startsWith('repo:') ? String(t.value) : t.id
}

/** Why an item is in the inbox, as a tone class and text. @param {any} it @returns {[string, string]} */
export function whyOf(it) {
  if (it.kind === 'stranded') return ['why', 'PR closed']
  if (it.kind === 'cost') return ['why', 'session candidate']
  return it.why ? ['why', 'why:' + it.why] : ['faint', 'no why: label']
}

/** A decision's lens (product | technical), shown next to its why:, or null. @param {any} it */
export function lensOf(it) {
  return it.decide && it.decide.lens ? 'lens:' + it.decide.lens : null
}

/**
 * The filter menus, one per facet (inbox.mjs facetsOf): its name, how many of its tags are on and what the button
 * says for them (the one tag, or the count), and each option.
 * @param {ReturnType<typeof import('./inbox.mjs').facetsOf>} facets
 */
export function filterMenus(facets) {
  const FACET_NAME = {
    kind: 'Kind',
    flag: 'Flag',
    why: 'Reason',
    lens: 'Lens',
    priority: 'Priority',
    repo: 'Repo',
    label: 'Label',
  }
  const TAG_TITLE = {
    'kind:human': 'In the Human Queue (q:human)',
    'kind:stranded': 'Agent PR closed unmerged; no queue label',
    'kind:cost': "Here only because its task spend is over cambium's costFlagUsd with no merged PR",
    'flag:cost': "Task spend over cambium's costFlagUsd with no merged PR",
  }
  return facets.map((f) => {
    const on = f.tags.filter((t) => t.on)
    return {
      facet: f.facet,
      name: /** @type {Record<string, string>} */ (FACET_NAME)[f.facet] || f.facet,
      on: on.length,
      summary:
        on.length === 1
          ? f.facet === 'kind'
            ? tagText(on[0])
            : String(on[0].value)
          : on.length
            ? String(on.length)
            : null,
      opts: f.tags.map((t) => ({
        id: t.id,
        on: t.on,
        n: t.n,
        text: tagText(t),
        title: /** @type {Record<string, string>} */ (TAG_TITLE)[t.id] || null,
      })),
    }
  })
}

/**
 * The chips for the tags that are on, each named as its menu names it; a tag no facet lists any more keeps its value.
 * @param {string[]} tags @param {ReturnType<typeof import('./inbox.mjs').facetsOf>} facets
 */
export function chosenTags(tags, facets) {
  return tags.map((id) => {
    const t = facets.flatMap((f) => f.tags).find((x) => x.id === id) || { id, value: id.slice(id.indexOf(':') + 1) }
    return { id, text: tagText(t) }
  })
}

/**
 * The Inbox figures from inbox.mjs inboxStats: the total and oldest, reasons and priorities as coloured parts, and
 * issue age as columns up to 30px tall.
 * @param {ReturnType<typeof import('./inbox.mjs').inboxStats>} st @param {boolean} multi @param {number} now
 */
export function inboxFigures(st, multi, now) {
  const WARN_STEPS = [
    'var(--warn)',
    'color-mix(in srgb,var(--warn) 58%,var(--panel))',
    'color-mix(in srgb,var(--warn) 30%,var(--panel))',
  ]
  const PRIO_COLOR = { critical: 'var(--err)', high: 'var(--warn)', medium: WARN_STEPS[1] }
  const max = Math.max(1, ...st.opened.map((p) => p.n))
  return {
    total: st.total,
    oldest: st.oldest
      ? { text: 'oldest opened ' + ago(st.oldest, now), title: 'Oldest issue in the inbox was opened ' + st.oldest }
      : null,
    repos: multi ? st.repos.map((r) => ({ n: r.n, owner: ' ' + r.label.split('/')[0] })) : null,
    reasons: st.reasons.map((p, i) => ({
      ...p,
      c: p.key === 'why:~stranded' ? 'var(--err)' : p.key === 'why:~none' ? 'var(--bar)' : WARN_STEPS[Math.min(i, 2)],
    })),
    priorities: st.priorities.map((p) => ({
      ...p,
      c:
        p.key === 'priority:~none'
          ? 'var(--bar)'
          : /** @type {Record<string, string>} */ (PRIO_COLOR)[p.label] || WARN_STEPS[2],
    })),
    opened: st.opened.map((p) => ({
      label: p.label,
      n: p.n,
      px: p.n ? Math.max(3, Math.round((p.n / max) * 30)) : null,
      title: p.label + ': ' + p.n + ' of ' + st.total,
    })),
    openedLabel: 'Issue age: ' + st.opened.map((p) => p.label + ' ' + p.n).join(', '),
  }
}

/**
 * The reading pane's head: why the item is here (or that it left), who opened it, when it last moved, and how old
 * cambium's copy of it is.
 * @param {any} sel the selected item, or null when it has left the inbox @param {any} data the issue as read, or null
 * @param {number} now @param {string | null} [fetchedAt] when cambium read the issue
 */
export function paneHead(sel, data, now, fetchedAt) {
  return {
    read:
      data && fetchedAt
        ? { text: 'read by cambium ' + ago(fetchedAt, now), title: "From cambium's queue view, read " + fetchedAt }
        : null,
    why: sel ? whyOf(sel) : ['why', 'left the inbox'],
    lens: sel ? lensOf(sel) : null,
    opened:
      data && data.author ? { author: data.author, ago: ago(data.createdAt, now), at: data.createdAt || '' } : null,
    moved: sel
      ? { text: (sel.kind === 'stranded' ? 'PR closed ' : 'updated ') + ago(sel.at, now), at: sel.at || '' }
      : null,
    pr: sel && sel.pr ? { url: sel.pr.url, text: '#' + sel.pr.number, branch: sel.pr.branch } : null,
  }
}

/**
 * The open agent PRs that close an issue, for the reading pane's head: each one's link, whether it is a draft, and its
 * checks in words. The queue view carries no merged PRs; a stranded issue's closed one is paneHead's `pr`.
 * @param {any[]} prs the queue view's PRs, every repo's @param {{ repo: string, number: number }} issue
 */
export function panePrs(prs, issue) {
  return prs
    .filter((p) => p.repo === issue.repo && p.closes.includes(issue.number))
    .map((p) => ({
      url: p.url,
      number: p.number,
      title: p.title,
      state: p.draft ? 'draft' : 'open',
      checks: tallyOf(p),
    }))
}

/**
 * The reading pane's parts, top to bottom: that the issue left the inbox, a decision (ask:decide) with its command,
 * the session brief's command, a session candidate's spend, a stranded issue's closed PR, a read that failed or came
 * back stale, then the issue itself (`reading` until it arrives).
 * @param {any} sel the selected item, or null when it has left the inbox @param {boolean} gone
 * @param {any} d the pane's read of the issue: { data, loading, error, stale, fetchedAt }, or undefined
 * @param {number | null} flagUsd cambium's costFlagUsd @param {number} now
 */
export function paneParts(sel, gone, d, flagUsd, now) {
  const base = sel || gone,
    data = d && d.data
  /** @type {any[]} */
  const out = []
  if (gone) out.push({ kind: 'gone' })
  if (sel && sel.decideCommand) out.push({ kind: 'decide' })
  if (sel && sel.brief)
    out.push({ kind: 'session', command: sel.brief.command, link: sel.brief.link || null, path: sel.brief.path })
  if (sel && sel.cost && sel.cost.flagged)
    out.push({
      kind: 'cost',
      text:
        'task workers have spent ' +
        usd(sel.cost.task) +
        ' on this issue' +
        (flagUsd != null ? ', over the ' + usd(flagUsd) + ' threshold,' : '') +
        ' with no merged PR. More attempts may not get it there; consider working it in a session.',
    })
  if (sel && sel.kind === 'stranded')
    out.push({
      kind: 'stranded',
      text:
        'agent PR #' +
        sel.pr.number +
        ' closed unmerged ' +
        ago(sel.pr.closedAt, now) +
        ' and no open agent PR replaces it. With no queue label, cambium will not pick this issue up again. Add a queue label to send it back, or close it.',
    })
  if (d && d.error)
    out.push({
      kind: 'error',
      lead: data ? "Couldn't refresh this issue: " : "Couldn't read this issue from cambium: ",
      error: d.error,
      shown: data ? '. Showing what cambium read ' + ago(d.fetchedAt, now) + '. ' : '. ',
    })
  else if (d && d.stale) out.push({ kind: 'stale', error: d.stale, shown: ' Read ' + ago(d.fetchedAt, now) + '.' })
  if (!data) {
    if (!d || d.loading || !d.error)
      out.push({ kind: 'reading', text: 'Reading #' + (base ? base.number : '') + ' from cambium…' })
    return out
  }
  if (data.status) out.push({ kind: 'status' })
  out.push({ kind: 'description', empty: !data.body.trim() })
  const n = data.comments.length
  out.push({
    kind: 'comments',
    count: n ? (data.earlier ? 'latest ' + n + ' of ' + (n + data.earlier) : String(n)) : 'none',
    earlier: data.earlier ? plural(data.earlier, 'earlier comment', 'earlier comments') + ' on GitHub' : null,
  })
  return out
}

/**
 * The action card's words, above the answer box: what the person is asked, in cambium's own words. A decision gives
 * its question, its choices and the recommendation; a chore or a check gives the steps to do instead, and what to do
 * once they are done. With no typed ask (still reading, an older state comment, an issue cambium never asked
 * about), one plain sentence for the item's group (inbox.mjs groupOf), with cambium's hand-off reason, if it gave
 * one, folded under it (`more`).
 * @param {string} group @param {import('./issue.mjs').Ask | null | undefined} ask
 */
export function askCard(group, ask) {
  const byGroup = /** @type {Record<string, string>} */ ({ chores: 'chore', approvals: 'approve', comment: 'decide' })
  const kind = (ask && ask.kind) || byGroup[group] || null
  const TITLE = /** @type {Record<string, string>} */ ({
    decide: 'Decide',
    approve: 'Approve, or say what to change',
    verify: 'Check this',
    chore: 'What to do',
  })
  const GROUP_TITLE = /** @type {Record<string, string>} */ ({
    session: 'Sit down with it',
    stranded: 'Send it back, or let it go',
  })
  const FALLBACK = /** @type {Record<string, string>} */ ({
    session: 'It needs a live session with the code. Start one, or answer here and triage tries again.',
    comment: 'Reply with your choice. The description below has the question.',
    chores: 'The steps are in the description below. Mark it done when they are.',
    approvals: 'Only a person may make this merge. Approve it, or reply with what to change.',
    other: 'cambium asked nothing specific. Its status below says what stopped it.',
    stranded: 'Its agent PR closed unmerged and no queue holds it. Requeue it for a worker, or close it.',
  })
  const AFTER = /** @type {Record<string, string>} */ ({
    chore: 'Done? Mark it done, or reply with anything the work needs from it.',
    verify: 'Works? Mark it done. If not, reply with what you saw.',
  })
  const PLACEHOLDER = /** @type {Record<string, string>} */ ({
    decide: 'Your choice, and anything the work needs to know…',
    approve: 'Yes, or what to change…',
    verify: 'What you saw…',
    chore: 'Anything the work needs from it…',
  })
  const WITH_REASON = 'cambium handed this over without a specific question. Its reason says what it needs.'
  const steps = kind === 'chore' || kind === 'verify'
  // An untyped ask is only the hand-off reason, a working note rather than a question: the group's sentence leads,
  // and the reason folds away under it.
  const typed = ask && ask.kind ? ask : null
  const reason = ask && !ask.kind ? ask.question : null
  return {
    title: TITLE[kind || ''] || GROUP_TITLE[group] || 'What is needed',
    question: typed ? typed.question : null,
    more: reason,
    steps: !!typed && steps,
    text: typed ? null : (reason && group === 'other' ? WITH_REASON : FALLBACK[group]) || null,
    options: typed && kind === 'decide' ? typed.options : [],
    recommendation: typed ? typed.recommendation : null,
    after: steps ? AFTER[kind || ''] : null,
    placeholder: PLACEHOLDER[kind || ''] || 'Your answer, as cambium should read it…',
  }
}
