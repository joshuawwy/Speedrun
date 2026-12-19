# speedrun (Joshua's fork of AustinAWay/Speedrun)

Fork of https://github.com/AustinAWay/Speedrun (LAE, "Learn Anything Efficiently"), made 19 Dec 2026 so we can
improve it ourselves (Joshua: "just fork it and make it ours and we can improve it ourselves along the way").
Remote `origin` = joshuawwy/Speedrun, `upstream` = AustinAWay/Speedrun. Pull upstream with
`git fetch upstream && git merge upstream/main` and keep our changes listed below.

## Our changes

- **Opus 5.5 everywhere, script writer at medium effort** (`src/pipeline/models.ts`, 19 Dec 2026; Joshua: "why fable!?
  just opus medium on claude will do"). Upstream writes with Fable 5.2. Two routing tests were updated to match.

- **Research round cap and progress lines** (`src/pipeline/research/loop.ts`, 19 Dec 2026). Upstream's research loop
  has no round cap and prints nothing until it ends; a P4 Heat lesson took 55 minutes and kept 42 of 209 pages.
  `RESEARCH_MAX_ROUNDS=<n>` in the environment settles every objective after n search rounds (as "enough" if it meets
  the evidence bar, else "thin"), and each round prints `research round N: settled/total objectives, kept, dropped`
  to stderr. Unset = upstream behaviour. Test: `src/pipeline/research/loop.test.ts`.

- **Replay an earlier run's recordings** (`scripts/pipeline/goal-run.ts`, 19 Dec 2026). `RECORDINGS_FROM=<run>/recordings`
  makes a new run answer from that run's saved model replies, searches, pages and embeddings first, so a run blocked
  late (e.g. "Reviewing 119 claims exceeds --max-atoms 6") resumes without redoing its research (1,221 calls for one
  P4 Heat goal). Replies are keyed by request including the model id, so only runs on the same model table replay.

## Running it

- No pnpm on PATH (Node 26 has no corepack): `npx -y pnpm@12.25.1 run pipeline …`, `npx -y pnpm@12.25.1 check`.
- `MODEL_DRIVER=subscription-dev` runs every call through the `claude` CLI on the Max plan ($0 marginal). Never the
  metered gateway without a Paid-APIs estimate on the worklog questions page.
- Run folders live in the project that uses them (e.g. `youtube-channels/sg-primary-science/pilot/`).
- Known failing test on macOS, unrelated to our changes: `scripts/pipeline/production/inspect.test.ts` compares a temp
  path without resolving `/var` → `/private/var`.
- Skill: `~/.agents/skills/austinaway-speedrun/SKILL.md`.
