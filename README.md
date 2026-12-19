# Stage Prose for DeepSeek Harness

[中文](README.zh.md) · [npm](https://www.npmjs.com/package/dsh-stage-prose) · [Changelog](CHANGELOG.md) · [Compatibility](compat/ledger.json)

**Stage Prose** prompts DeepSeek Harness (DSH) to share brief findings in the conversation while a long task is running. The model can tell you what it verified, what changed or where it got stuck, then call the next tool in the same response.

> Example update — The migration replaced an explicit `ttl: 0` with the 300-second default.

You can follow progress without sending another message. Updates fold with tool activity when the turn ends, leaving the final answer visible. The plugin uses the existing conversation and makes no extra model requests.

## What's new in 1.0.5

- **Updates grounded in evidence.** The default guidance asks the model to start quietly and report one verified result or blocker when work continues. After reading code, it can describe an observed behavior and its conditions. Without new evidence, it can keep working silently.
- **Bounded reminder overhead.** Each turn allows at most eight dynamic messages and 2,048 UTF-8 bytes of reminder text in total. An update does not replenish the budget.
- **Compression awareness.** A standalone success notice from `billion-context` keeps the silent-step counter running. When the same response also has prose, cooldown begins with that prose.
- **Per-turn quiet requests.** Recognized instructions such as “final answer only” and “only valid JSON” suppress dynamic reminders for that turn. Simple tasks can go straight to the answer.

## Install or upgrade

Choose the CLI for the host you use. You can upgrade directly from 1.0.4 and keep your timing settings and custom wording. Pinning the version avoids an older version that release-age rules or cached metadata may temporarily select for `@latest`.

### DSH Desktop

Start Desktop once to initialize the profile, then quit it fully from the application menu. Use **the CLI bundled with Desktop**. Register it with **Manage dsh Command…** and open a new terminal, or run `resources/runtime/cli/bin/dsh` from the installation directory (`dsh.cmd` on Windows). The standalone DSH CLI installed through npm cannot manage the Desktop profile.

```sh
dsh plugin --profile desktop add dsh-stage-prose@1.0.5 --save-exact
```

Reopen DSH and check **Plugins → Stage Prose** for the version. If the profile previously used a local tarball, the command changes the dependency to the pinned npm version.

### DSH Web

```sh
dsh plugin --profile web add dsh-stage-prose@1.0.5 --save-exact
```

Restart the Web host. Stage Prose supports the 0.2 series from DSH 0.2.1-rc.3 and the 0.3 series from 0.3.0-rc.1. See [package.json](package.json) for the declared ranges and the [compatibility ledger](compat/ledger.json) for the combinations tested.

<details>
<summary>Install from a local tarball</summary>

Run `npm pack` at the root of the 1.0.5 source checkout. Replace the path below with the absolute path to `dsh-stage-prose-1.0.5.tgz`. On Windows you can use `E:/Downloads/dsh-stage-prose-1.0.5.tgz`.

```sh
dsh plugin --profile desktop add "file:/absolute/path/to/dsh-stage-prose-1.0.5.tgz" --save-exact
```

For Web, use the Web CLI and `--profile web`. Restart the host and keep the file at a stable location so the profile can reinstall it.

</details>

## Adjust update timing

Open **Settings → Stage Prose** or **Plugins → Stage Prose**. Preview changes under **Reminder timing**. Resetting timing changes only the first three settings below. Save settings to apply the draft.

| Setting | Fresh install | How it works |
| --- | --- | --- |
| Silent steps · `everySteps` | 6 | Set 1–50. After consecutive model responses without prose, the next normal request can carry a reminder. One response can contain many tool calls. |
| Time fallback · `fallbackSeconds` | 90 seconds | Set 10–900 seconds. After a new silent response the timer can bring a reminder forward. |
| Cooldown · `cooldownSeconds` | 60 seconds | Set 0–600 seconds. Cooldown takes priority over the fallback. Set 0 to disable cooldown. |
| Keep updates · `retainProse` | Off | Keep progress text visible when the completed turn folds. |
| Coordinate with Timeline · `coordinateTimeline` | On | Let Timeline handle dynamic reminders when the current agent can use its planning tools. |

**Why can a task still go quiet?** Stage Prose can only add a reminder before a normal model request. It cannot interrupt a long model response, a running tool or a final answer in progress. Models can skip a reminder, write too much or get a fact wrong. The plugin neither truncates replies nor verifies the model's claims.

<details>
<summary>Step counting, tool batches and cooldown</summary>

- Built-in reminders escalate as silent steps accumulate. After two unanswered strong reminders, only the timer can trigger another until prose appears. Custom reminders keep their original wording.
- Visible prose resets the step count. For responses with tools, cooldown starts at the first recorded prose timestamp when available, falling back to the committed message time. The fallback clock starts at turn start, the latest prose or the latest level-two or level-three reminder.
- For built-in reminders with `everySteps` set to 3–6, the first request for progress can come early after six successful PTC operations and at least two silent responses, provided the turn has had no prose or reminder. A batch limited to directory listings, documents or data files can defer this early opportunity by one step.
- After an unanswered first level-one reminder, one early retry is possible after 15 seconds with six or more additional successful PTC operations, or after 45 seconds with one to five. After an update, six successful PTC operations or eight native calls can bring the next reminder forward once. This requires a new silent response, an enabled cooldown that has elapsed and at least 60 seconds since the update. The same 3–6 step range applies. Standard step and time thresholds take priority.
- Nested PTC operations do not increment the model step count. The native tool count excludes the outer PTC `run_code` call. Tool activity informs timing. Successful dispatch alone cannot establish that a test passed.
- When the first prompted update also calls tools, the next step may carry a one-time request to resume quiet work. It shares the eight-message and 2,048-byte budget. Reminders that exceed the remaining budget are skipped. Fixed guidance, tool output and conversation history are separate.

</details>

## Settings, folding and compatibility

- **Advanced settings** lets you edit main guidance, English and Chinese reminders, tail guidance and diagnostic logging. Save guidance separately from settings. Changes apply to subsequent steps. Saving the visibility setting updates the current page immediately.
- Settings live in `$DSH_HOME/plugin-data/dsh-stage-prose/settings.json` alongside `guidance.md`. Without `DSH_HOME`, the default home is `~/.dsh`. You can also edit these files directly. The page preserves drafts and blocks saves over external changes until you review the differences and reload.
- `enabled` controls dynamic reminders only. `debugLog` defaults to off. Customize wording with `reminderZh`, `reminderEn` and `tailReminder`. DSH records reminders as plugin context in the local session. Stage Prose keeps tool arguments, paths and results out of reminders and its own diagnostic log.
- The plugin defaults to Standard work details, collapse on completion and Final answer only after collapse. Explicit profile and home settings take precedence. Reload the page after manually editing `retainProse`.
- Both official and standalone Timeline plugins are supported. Stage Prose checks the native tool registry or the latest PTC bindings declared for this session. Fixed guidance stays active when Timeline takes over reminders. Turn off coordination to keep both reminder mechanisms.
- Complete `📦 [ACP] Compressed …` success notices from `billion-context` 0.1.216 and 0.1.219 remain visible. Context compression and folding a completed turn are independent. In earlier coexistence tests the Side Chat panel opened, but sending remained unresolved. See the compatibility ledger for details.

<details>
<summary>Import legacy settings or uninstall</summary>

Recognized unmodified guidance templates use the new wording in memory. Original files stay intact. Stage Prose backs up schema 0 or 1 settings and migrates them to schema 2, preserving explicit values and defaulting a missing `retainProse` to false.

To import from `@local/dsh-stage-prose`, fully quit Desktop or stop Web. Use the same `DSH_HOME` as the app and run this from the source checkout. The old directory must contain both `settings.json` and `guidance.md`.

```sh
node scripts/import-legacy.mjs "/absolute/path/to/old/plugin-directory"
```

The importer copies only missing files and saves `settings.json.v0.<id>.bak` before migrating unversioned settings. Verify the imported files, run `dsh plugin --profile desktop remove @local/dsh-stage-prose` with the appropriate CLI, then install the new package. Substitute `--profile web` for Web.

To disable the plugin entirely, remove `dsh-stage-prose` from the profile. User files remain available for reinstall.

</details>

## Validation and development

Two Desktop trials used DSH 0.3.0-rc.1, WorkBuddy Flash High, PTC, `billion-context` 0.1.219 and an existing three-step setting. A warehouse review produced one useful update in 76 requests. A configuration migration produced four in 129. All five updates were supported by evidence available at the time. The warehouse task still had about 150 seconds of silence, and part of the migration's final summary contradicted a correct update. [Read the results and limitations](https://github.com/Testiphi/dsh-stage-prose/blob/v1.0.5/compat/dsh-105-workbuddy.md).

```sh
npm ci
npx playwright install chromium
npm test
node test/probe-context.mjs --compaction
npm pack --dry-run
```

Run `npm run build` after changing the UI adapter. For the optional settings regression, set `DSH_TEST_CLI` to the DSH `bin.js` entry point and `STAGE_PROSE_TEST_PACKAGE` to a local tarball. Run `npm run test:settings-web`. It uses a temporary home, a separate workspace and scripted local responses. Before widening host support, verify plugin loading, settings and a completed turn containing tool calls. Update the compatibility ledger with the results.

If Stage Prose makes long tasks easier to follow, consider starring the [GitHub project](https://github.com/Testiphi/dsh-stage-prose).
