# Drafting acts on what its searches find

Dec 15, 2026, rjwebb/zymase#232.

Before it answers, the draft session goes back over every file and test its
searches turned up: each is in Scope and the Suggested fix, or the packet says
why the change leaves it alone. When it runs short of budget or turns, it
answers anyway and adds each match it has not followed up to "questions",
rather than leaving it out.

A change that adds, renames or removes an entry in a shared table, list or
defaults object reaches every reader of it, so the draft session searches for
those readers, including code that filters, spreads, maps or copies the
table, and puts each one the change alters, and its tests, in Scope.

Changing an exact expected value to the behaviour the packet asks for (a
default it changes, a field it adds) is not loosening a test. The draft
session names each such expectation and its new value in the Suggested fix;
the build session updates it rather than changing other code to keep the old
value, and says so in "uncertainty".

`zymase brainstorm`, `draft` and `revise` default to $10 a round (was $2), at
the terminal and in `zymase ui`. #225's draft round ran low on budget while
checking what the change reaches, and answered without what it had found.
