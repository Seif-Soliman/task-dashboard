# ai-test-gen — Step 1 (runs on your own computer)

Generates an Angular `.spec.ts` with an AI model, **runs the real tests**, and sends the error back to the AI
if they fail. No copy-paste into a chat window. No npm packages to install.

```
manifest.json ──► AI (Qwen) writes spec ──► ng test runs it ──► pass? save it
                        ▲                          │ fail
                        └──── error sent back ◄────┘   (max 3 tries, then your project is left untouched)
```

## 0. What you need

- Node 18 or newer (`node --version`).
- Your Angular project already runs its tests from the terminal (try `npx ng test --watch=false --browsers=ChromeHeadless`).
- A Qwen API key (section 2).

## 1. Install the kit (2 minutes)

1. Copy this whole `ai-test-gen` folder into the **root** of your Angular repo (next to `package.json`).
2. Add to `package.json` scripts (optional shortcut):
   ```json
   "gen:test": "node ai-test-gen/gen-test.mjs"
   ```
3. Add to `.gitignore`:
   ```
   .ai-test-gen/
   ai-test-gen/.env
   ```
   (`.ai-test-gen/` holds logs and backups; `.env` holds your secret key.)

## 2. Get a free Qwen key (about 10 minutes)

1. Create an account on the **international** Alibaba Cloud site and open **Model Studio**.
2. Choose the **Singapore** region (free quota is only given there).
3. Create an **API key** (keys belong to a region; a Singapore key only works with the Singapore URL).
4. Find a model whose card shows a free quota and turn on **"Free quota only"** so you can never be charged.
5. Copy `ai-test-gen/.env.example` to `ai-test-gen/.env` and fill in `LLM_API_KEY` and `LLM_MODEL`.

What to expect (from the sources I could find in Dec 2026; I could not log in to the console, and free offers change, so check it yourself):

- New users get a one-time free quota of about 1M tokens per model, valid about 90 days.
- On Oct 29, 2026 older models (Qwen-Max, Qwen-Plus, Qwen3.6-Plus) lost their free quota. Newer ones such as
  `qwen3.8-flash` were still listed as free by a third-party tracker. **Trust the number on the model card in your console.**
- Qwen Code's free OAuth login ended in April 2026, and OpenRouter's free Qwen3-Coder was scheduled to go away
  on July 19, 2026. Don't build on those.
- Rough budget: one component is about 3k-15k tokens in and 2k-4k out per attempt, so 1M tokens is very roughly
  30-100 generated specs including retries.
- Only send code you are allowed to share with a third party. Check the provider's data terms before using work code.

## 3. Put YOUR skill in

Open `ai-test-gen/prompts/angular-testing.md` and **replace its content with the body of your own SKILL.md**
(delete the `---` front-matter at the top). The default text is just a sensible starting point.
You can write `{{FRAMEWORK}}` anywhere in it; it becomes `jasmine`, `jest` or `vitest` from the config.

## 4. Check the config

Open `ai-test-gen/ai-test-gen.config.json`:

| Setting              | Meaning                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| `framework`          | `vitest` (Angular's new `unit-test` builder), `jasmine` or `jest`                                   |
| `testCommand`        | How to run ONE spec. `{spec}` is replaced by the spec path. Jest: `npx jest {spec}`.                |
| `maxAttempts`        | How many times the AI may retry (default 3)                                                         |
| `minTests`           | Reject specs with fewer tests than this (stops "empty" specs)                                       |
| `extraBody`          | Extra fields sent to the API. If Qwen complains about `enable_thinking`, set this to `{}`           |
| `coverage`           | `true` = after the tests pass, measure coverage and improve it (see section 6)                      |
| `coverageCommand`    | Runs ONE spec and writes an Istanbul `json` coverage report. `{spec}` and `{target}` are filled in. |
| `coverageDir`        | Where the coverage report appears (default `coverage`; sub-folders are searched)                    |
| `coverageThresholds` | Minimum % for `statements`, `branches`, `functions`, `lines` (default 80 each)                      |
| `coverageMaxRounds`  | How many times the AI may extend the spec to reach the thresholds (default 2)                       |

**Before anything else**, run your `testCommand` by hand on one existing spec and make sure it works. If it doesn't work by hand, it won't work here.
Your Angular project uses the `unit-test` builder (Vitest), so `--browsers` is not needed. It runs in jsdom.

## 5. Run it

```bash
# 1) create the manifest (finds the html, service, models automatically)
node ai-test-gen/gen-test.mjs --init src/app/user-profile/user-profile.component.ts

# 2) open the manifest it created and delete files the test doesn't need
#    (child components, big unrelated models). Fewer files = cheaper and better.

# 3) see exactly what would be sent, WITHOUT calling the API (free)
node ai-test-gen/gen-test.mjs src/app/user-profile/user-profile.component.testmanifest.json --dry-run

# 4) the real run
node ai-test-gen/gen-test.mjs src/app/user-profile/user-profile.component.testmanifest.json
```

`--init` only follows **relative** imports (`./x`, `../y`). If you use path aliases (`@app/...`), add those files to the manifest by hand.

Manifest format (see `examples/`):

```json
{
  "name": "UserProfileComponent",
  "type": "component",
  "spec": "src/app/user-profile/user-profile.component.spec.ts",
  "files": ["...component.ts", "...component.html", "...service.ts", "...model.ts"],
  "notes": "optional extra instructions for the AI"
}
```

Options: `--dry-run`, `--force`, `--no-run`, `--max-attempts N`, `--coverage`, `--no-coverage`, `--min-coverage N`, `--help`.

## 6. Coverage (new)

Passing tests don't tell you how much of the component they exercise. After the tests pass, the script
measures the **main source file** (the first `.ts` file in the manifest, or set `"coverageTarget"` in the manifest).

```
tests pass ─► measure coverage ─► all four numbers ≥ thresholds? ─► done
                    │ no
                    ▼
     send the uncovered lines/branches (with the source text) to the AI
                    │
                    ▼
     extended spec passes?  yes ─► measure again (max `coverageMaxRounds` times)
                            no  ─► throw the extra tests away, keep the previous passing spec
```

One-time setup:

```bash
npm i -D @vitest/coverage-v8@<same version as your vitest>     # your output showed vitest 3.2.7
```

Then check by hand that this produces a `coverage-final.json` file somewhere under `coverage/`:

```bash
npx ng test --watch=false --coverage --coverage-reporters=json --include=src/app/features/activity-list/activity-list.component.spec.ts
```

If Angular rejects a flag, run `npx ng test --help` and fix `coverageCommand` in the config. For Jest use
`npx jest {spec} --coverage --coverageReporters=json --collectCoverageFrom={target}`.

What you will see:

```
[coverage] measuring src/app/features/activity-list/activity-list.component.ts …
  statements 100% | branches 71.43% | functions 100% | lines 100%
  below target: branches (need 80%)
  asking the model for tests that cover the gaps…
  ✔ extended spec passes
```

Good to know:

- Coverage measures only the target file, not the services it imports. Those need their own specs.
- If coverage can't be read (package missing, flag wrong), the script says so, skips the step, and keeps your passing spec.
- An extended spec is only kept if it passes. Your previous passing spec is never lost.
- Each improvement round costs one more API call (about the size of the first call). Use `--no-coverage` to save quota.
- 100% coverage does not mean good tests. Still read the spec.

## 7. What the script protects you from

- It **never overwrites** a spec you wrote by hand, or one that is out of date, unless you pass `--force` (and then it saves a backup in `.ai-test-gen/backups/`).
- If the spec was generated from the same inputs, it **skips** (no API call, no cost). The first line of a generated spec is a small hash comment used for this. Don't delete it.
- If all attempts fail, your project is **left exactly as it was**. The last attempt is saved in `.ai-test-gen/failed/` and full logs in `.ai-test-gen/logs/`.
- Paths outside the project folder are refused. Your API key is never printed or logged.

## 8. How to test that the kit works (do these in order)

Use a tiny throwaway Angular app first, not your real project.

1. `--dry-run` on a simple component. Open `.ai-test-gen/logs/.../prompt-user.txt` and check your files are really in there.
2. Real run on that component. Expect a spec to appear and pass.
3. Run the same command again. Expect "already up to date" and **no** API call.
4. Change one line in the component and run again. Expect a refusal (stale). Then `--force`, and check a backup appeared.
5. Run on a component with a service that makes HTTP calls. Check the spec mocks the service and doesn't hit the network.
6. Break the AI on purpose: set `"minTests": 50` in the config and run. Expect it to give up cleanly and leave your project unchanged.
7. Read a generated spec like a code review. Look for `// REVIEW:` comments, weak assertions (`toBeTruthy` everywhere) and tests that only repeat the implementation.
8. Only then try one real component from your real project.

## 9. Troubleshooting

| Symptom                                            | Fix                                                                                                                                                                              |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `API error 401/403`                                | Wrong key, expired key, or key region doesn't match `LLM_BASE_URL`. Singapore key → `dashscope-intl` URL.                                                                        |
| `API error 404`                                    | Check `LLM_MODEL` spelling and `LLM_BASE_URL` (must end in `/compatible-mode/v1`).                                                                                               |
| `API error 400` mentioning `enable_thinking`       | Set `"extraBody": {}` in the config.                                                                                                                                             |
| API answers 429                                    | Free tier rate limit. The script waits and retries by itself. If it persists, wait a few minutes.                                                                                |
| Test command hangs or times out                    | Chrome missing, or `ng test` is in watch mode. Make sure `--watch=false`. Raise `testTimeoutSeconds`.                                                                            |
| Every attempt fails at compile time                | Open `.ai-test-gen/logs/.../attempt-1-test-output.txt`. Often a missing import path, which means add the missing file to the manifest.                                           |
| Specs are shallow or generic                       | Improve `prompts/angular-testing.md` (add a real example spec from your project). This is the biggest quality lever.                                                             |
| "reply was cut off"                                | Raise `maxOutputTokens`, or split the component's manifest into smaller pieces.                                                                                                  |
| "Could not read coverage data"                     | Install `@vitest/coverage-v8` (same version as vitest). Run `coverageCommand` by hand and look for `coverage-final.json` under `coverage/`. The key must be the `json` reporter. |
| `ng test` says "browsers requires @vitest/browser" | Remove `--browsers=...` from the command. The default needs no browser.                                                                                                          |
| Coverage never reaches the threshold               | Raise `coverageMaxRounds`, lower `coverageThresholds`, or add the missing test by hand (see the uncovered lines in the log).                                                     |

## 10. What comes next (not part of Step 1)

Step 2 is included: the same script now runs automatically on every pull request in **GitHub Actions**.
Read `STEP2-GITHUB-ACTIONS.md` (setup, daily use, tests, gotchas). Don't switch it on until Step 1 gives you specs you'd happily merge.

Note: nothing in this kit lets the AI approve or merge anything. A human reads the generated spec. That is deliberate.
