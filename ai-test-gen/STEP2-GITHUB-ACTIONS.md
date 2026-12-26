# Step 2 — run ai-test-gen automatically on every pull request (GitHub Actions)

## What happens

```
You open / update a PR
        │
        ▼
GitHub starts the "ai-tests" job (a fresh Linux machine)
  1. checks out your PR branch, runs `npm ci`
  2. looks at which files the PR changed
  3. for every *.testmanifest.json that is affected:
        no spec yet?  → AI writes it, real tests run, coverage is improved (same as Step 1)
        spec exists?  → left alone (never overwritten)
  4. commits ONLY the new spec files to your PR branch  ("ai-test-gen[bot]")
  5. posts / updates ONE comment on the PR with a table of what happened
  6. runs the WHOLE unit-test suite (`npx ng test --watch=false`)
        │
        ▼
Green or red check named "ai-tests"  →  a HUMAN reads the new specs and approves the merge
```

Nothing is merged automatically. That is deliberate: tests written by an AI to match your code can pass
and still be wrong, so a person must read them.

## Files in this kit

| File                                | Purpose                                                             |
| ----------------------------------- | ------------------------------------------------------------------- |
| `.github/workflows/ai-test-gen.yml` | The workflow. Copy to the **same path** in your repo.               |
| `ai-test-gen/ci-run.mjs`            | The driver the workflow runs (picks manifests, commits, comments).  |
| `ai-test-gen/gen-test.mjs`          | Updated: new `--ci` and `--result-file` options used by the driver. |

Unzip the kit into the root of your repo, so both `ai-test-gen/` and `.github/` land next to `package.json`.

## Before you start (checklist)

- [ ] Step 1 works on your computer for at least 2-3 components.
- [ ] `npx ng test --watch=false` passes on your main branch. (The job runs it at the end, so existing failures make the check red.)
- [ ] `package-lock.json` is committed (the job uses `npm ci`).
- [ ] `@vitest/coverage-v8` is in `devDependencies` (committed in `package.json`) if you keep coverage on.
- [ ] Each component you want covered has a committed `*.testmanifest.json` next to it. **Components without a manifest are never touched.** (Create one with `--init`.)
- [ ] `ai-test-gen/` is committed. `ai-test-gen/.env` is NOT committed (it is in `.gitignore`).

## Setup (about 15 minutes)

**1. Add the secret and variables.** GitHub repo → Settings → Secrets and variables → Actions.

- Secrets tab → New repository secret: `LLM_API_KEY` = your Qwen key.
- Variables tab → New repository variable: `LLM_MODEL` = the model you use (e.g. `qwen4-max`).
- Optional variable `LLM_BASE_URL` (the workflow defaults to `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`).
- Optional variable `AI_TEST_GEN_MAX_MANIFESTS` (default 5): the most components handled per run, to protect your quota.

**2. Allow the workflow to write.** Settings → Actions → General → Workflow permissions → **Read and write permissions** → Save.
(The workflow asks for `contents: write` and `pull-requests: write` itself; this setting matters if you see a 403 error on push or comment.)

**3. Commit the files** to a branch and open a PR. A workflow that is part of a PR runs for that PR, so you can test it before it reaches main.

**4. Make it a required check** (after you trust it). Settings → Branches (or Rules → Rulesets) → add a rule for `main`:

- Require a pull request before merging, with at least 1 approval.
- Require status checks to pass → select **ai-tests**.
- Do not allow bypassing.

Note: branch protection on **private** repositories can need a paid GitHub plan. If the option is missing, the check still runs and shows red/green; you just can't force it.

**5. (Optional) A token so other workflows run on the bot's commit.** See "Gotchas" below.

## Daily use

1. Write your component. Run `node ai-test-gen/gen-test.mjs --init <component.ts>` once and commit the manifest.
2. Open the PR. Wait for **ai-tests**.
3. The bot adds a commit with the spec and comments a summary. **Run `git pull --rebase` before you push again**, because your branch now has a commit you don't have locally.
4. Read the generated spec. Approve only if you would have been happy to write it yourself.

What the comment can say:

| Message                                      | Meaning / what to do                                                                                                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✅ generated                                 | New spec committed to your branch. Review it.                                                                                                                       |
| ✔ already up to date                         | Nothing needed.                                                                                                                                                     |
| ⚠️ skipped: spec is out of date              | You changed the source after the spec was generated. CI will not overwrite it. Refresh locally: `node ai-test-gen/gen-test.mjs <manifest> --force`, review, commit. |
| ⚠️ skipped: hand-written spec left untouched | A spec you wrote exists. CI never overwrites those.                                                                                                                 |
| ⏭ skipped: over the per-run limit            | More manifests changed than `AI_TEST_GEN_MAX_MANIFESTS`. Raise the limit or split the PR.                                                                           |
| ❌ failed                                    | The AI could not produce a passing spec in the allowed attempts. Run it locally and look at `.ai-test-gen/logs/`.                                                   |

## Rules the job follows

- Only **missing** specs are generated. CI never overwrites or edits an existing spec.
- Only the spec files it just generated are committed. Nothing else in the working folder is added.
- Draft PRs and PRs from forks are skipped (forks can't read your secret, and shouldn't spend your quota).
- A new push cancels the previous run for the same PR (saves quota).
- It is safe to re-run: a second run finds the specs up to date and does nothing.

## How to test the whole thing (do in this order)

1. **Throwaway branch.** Create a branch with the kit, the workflow, and ONE new small component plus its manifest. Open a PR.
2. Open the **Actions** tab and watch the run. Expect: a bot commit with the spec, one PR comment, then the full test suite.
3. Push a small change (e.g. a comment in the component). Expect: the run says the spec is **stale** and does not touch it.
4. Re-run the workflow without changes (Actions → Re-run). Expect: no new commit, the same comment edited, not duplicated.
5. Mark the PR as **draft**, push, and check that the job is skipped. Mark it ready and check that it runs.
6. Temporarily set a wrong `LLM_API_KEY`. Expect a red check and a ❌ comment, and **no** commit.
7. Open a PR that only changes the README. Expect a fast run with "Nothing to do".
8. Only then turn on the required-check rule and try a real PR.

## Cost and quota

- Each affected component costs 1-3 API calls for the spec, plus up to 2 more if coverage is below the threshold.
  `AI_TEST_GEN_MAX_MANIFESTS` caps this per run.
- Every push to a PR also costs GitHub Actions minutes (`npm ci` plus the full test run). Check your plan's included minutes.
- To save quota while experimenting, set `"coverage": false` in `ai-test-gen/ai-test-gen.config.json`.

## Security notes

- The AI only returns text. It cannot run commands. The scripts decide what is written: only the `spec` path from the manifest, which must end in `.spec.ts`.
- Anyone who can push a branch to the repo can change the workflow and therefore read `LLM_API_KEY`. That is fine for a personal or trusted-team repo. For a bigger team, put the secret in an **Environment** that requires approval.
- Source code in the PR is sent to the model provider. Only use this with code you are allowed to share.
- Use a key with a spending limit, or keep "Free quota only" switched on in Model Studio.

## Gotchas

- **Pushes made with the default token don't start other workflows.** GitHub does not create new workflow runs for events caused by the repository's `GITHUB_TOKEN`. That is why this job runs the full test suite itself after generating: the `ai-tests` check covers the bot's commit. But _other_ required checks (from other workflow files) will not run on the bot's commit.
  Fix if you need them: create a fine-grained personal access token limited to this repo with **Contents: Read and write**, save it as secret `AI_TEST_GEN_PUSH_TOKEN`. The workflow uses it automatically. The next run finds the specs up to date, so there is no loop.
- Tests run on your PR branch, not on the merged result with main.
- If someone pushes to the branch while the job runs, the push is retried once after a rebase. If it still fails, the comment says so; just re-run.
- Action versions in the YAML (`@v6`) may be older than the newest major version by the time you read this. That still works; a Dependabot config can bump them.
- Angular's `unit-test` builder is marked experimental. If a future Angular update changes its flags, update `testCommand` and `coverageCommand` in the config.
- Manifests don't update themselves. If you add a new service to a component, add it to the manifest too, or the AI won't see it.
- Settings to tune in the config file: `maxAttempts`, `coverageMaxRounds`, `coverageThresholds`.
