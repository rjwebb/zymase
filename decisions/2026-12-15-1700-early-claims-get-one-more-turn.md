# Early claims get one more turn

Dec 15, 2026, rjwebb/zymase#245.

A build session may start background agents, and the build prompt does not
forbid or discourage them. In print mode with `--json-schema`, a session that
ends its turn to wait for one is told to give its structured answer, and it
tends to report RETRYABLE_FAILURE then and keep that claim after the agent
reports, throwing away work that would pass.

So a claim given while a `local_agent` task the session started is still
running, in the first turn or a repair turn, gets one resumed turn after the
agents finish: the station tells the session they have and the run has not
ended, and uses the claim from that turn. It happens at most once per run, and
the turn is capped at what is left of the run's budget, as repair rounds are.

Detection is from the session's event stream in `runSession`
(lib/session.mjs): a `StructuredOutput` tool call of the main session (an
event with no `parent_tool_use_id`) while a `local_agent` task is running.
It does not depend on prompt wording. Background Bash commands do not count.
