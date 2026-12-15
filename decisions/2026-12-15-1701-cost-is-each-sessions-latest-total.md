# Cost is each session's latest total

Dec 15, 2026, rjwebb/zymase#246.

`total_cost_usd` on a `result` event is the session's running total, not that
turn's cost: across a `--resume` it carries on. Adding each turn's total
counts a resumed session again for every turn it has had, so a build with a
repair round reported nearly twice what it cost and spent its budget early.

So a session's cost is its latest `total_cost_usd`, and a run's or a job's
cost is the sum of those over its distinct session IDs (`sessionCosts()`,
lib/session.mjs). This covers `zymase build`, `draft`, `revise`, `brainstorm`
and (#247) the web app's jobs.

A `revise` resumes the draft's session, whose total already holds the
draft's cost, which the bundle has recorded. So `revise` counts only what it
adds: its latest total less that session's total in the draft's log before
it ran. That is what it prints and what it adds to the bundle's draft cost.
The web app's revise job shows the resumed session's whole total.

A build's turns are each capped (`--max-budget-usd`) at what is left of the
run's budget, counted this way; a resumed turn too, even though `claude` may
count the session's carried-over total against that cap.
