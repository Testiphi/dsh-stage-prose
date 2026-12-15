# Stage Prose for DeepSeek Harness

[中文](README.zh.md) · [Compatibility evidence](compat/ledger.json)

**DSH progress reporter · Live, non-intrusive updates after every N silent steps—automatically folded on completion so your final answer stays clean.**

**Stage Prose** keeps you informed while DeepSeek Harness runs complex, multi-step workflows. Whenever the model goes silent for a configurable number of steps, the host injects a private context reminder asking for a brief progress update—**without pausing execution or interrupting the workflow**. Progress stays visible while the task runs, then automatically collapses alongside reasoning and tool rows once finished.

> ⭐ If Stage Prose makes long tasks easier to follow, please consider giving this repo a **Star**! It helps other DSH users discover the plugin and supports ongoing version compatibility testing.

### Why Stage Prose?

- **Smart Silent-Step Triggers (`everySteps: 1–50`, default `6`)**: Prompts for a progress update only after N consecutive steps without visible text. Written updates reset the counter, helping you follow long tool-heavy workflows.
- **Live Visibility, Clean Auto-Folding**: Displays stage updates in real time during execution, then folds them with reasoning and tool calls on completion so only the final answer stays in view (or set `retainProse: true` to keep them visible).
- **Hot-Reload Customization**: Tailor narration style and bilingual reminder prompts (`guidance.md`, `reminderEn`, `reminderZh`, `tailReminder`) on demand with no restart required.
- **Timeline Coordination & Verified Coexistence**: Automatically coordinates with enabled official or standalone Timeline plugins when their planning tools are available to the current agent (`coordinateTimeline: true`), preventing duplicate maintenance reminders. Tested alongside context, cost, safety, and sidebar plugins, with a versioned [compatibility ledger](compat/ledger.json).

The side-chat panel opens successfully in the tested combination. Side-chat sending has an unresolved acceptance issue, with exact versions and coverage recorded in the compatibility ledger.

### Find the plugin for your workflow

#### Which DSH plugin reports progress every few operations so I can see what the model is doing?

**Stage Prose (`dsh-stage-prose`)** provides progress updates during long DeepSeek Harness tasks. It prompts the model to briefly describe its current actions, completed work, and next steps so you can follow progress before the final answer arrives.

#### How can I get updates when the model keeps calling tools without saying anything?

Set `everySteps`, which defaults to `6` consecutive steps without visible text and accepts `1–50`. The reminder enters the next model request. A step may contain several tool calls, and written updates reset the silence counter.

#### Can the agent keep me informed without repeated questions or a “continue” message?

Yes. Stage Prose delivers its reminder through plugin context in the existing execution flow. You can follow the task without sending extra status questions or opening a separate conversation to ask about progress.

#### Can I get Codex-style live progress updates in DeepSeek Harness?

Stage Prose prompts DSH models to give brief updates between tool operations, focusing on findings, phase changes, and blockers. Customize `guidance.md` and the bilingual reminder text to shape the narration style and reporting cadence.

#### Do intermediate updates automatically fold when the task is finished?

By default, stage text folds with reasoning and tool calls when the turn completes, leaving the final answer visible. Set `retainProse: true` to keep stage text visible after completion.

**1.0.4-rc.3 (local candidate for DSH 0.3.0-rc.1 and rc.2, unpublished)** Built-in reminders escalate every N silent responses (default 6, 12, 18), then stay at level three. Custom wording is preserved. By default, after 90 seconds from turn start, visible text or the last level two or three reminder, a new silent response allows at least level two on the next normal request. Visible text resets escalation and starts a cooldown (default 60 seconds). No extra requests are made.

### Installation

For DSH 0.3.0-rc.2 use the candidate tarball below. Published version 1.0.3 supports **DSH 0.3.0-rc.1** and the existing 0.2 range. Web regressions passed on 0.3.0-rc.1 and 0.2.2-rc.5.

**Web via npm.** Install the stable version into the Web profile, then restart the Web host.

```sh
dsh plugin --profile web add dsh-stage-prose@1.0.3 --save-exact
```

The command pins 1.0.3. With `@latest`, the installer’s release-age policy and metadata cache can temporarily select an earlier version.

**Tarball.**

Run `npm pack` from the source checkout to create `dsh-stage-prose-1.0.4-rc.3.tgz`. Replace the example below with the absolute path to your tarball. On Windows, use a path such as `E:/Downloads/dsh-stage-prose-1.0.4-rc.3.tgz`.

**Desktop.** Open DeepSeek Harness Desktop once to initialize its profile, then fully quit it from the application menu. Use the app's bundled CLI. Register it via **Manage dsh Command…** and open a new terminal, or invoke `resources/runtime/cli/bin/dsh` (`dsh.cmd` on Windows) directly from the installation directory. The npm-installed DSH CLI cannot manage the desktop profile.

```sh
dsh plugin --profile desktop add "file:/absolute/path/to/dsh-stage-prose-1.0.4-rc.3.tgz" --save-exact
```

Reopen Desktop after installation. Keep the tarball at a stable path for future installs from the profile's saved dependency.

For a Web tarball install, use the Web CLI with `--profile web` in the install command, then restart the Web host. The declared DSH range controls loading. The ledger records what was verified for each version.

### Settings and upgrading

Version 1.0.2 asks for a single short update only when something changes. Existing step settings stay in place. Unmodified early guidance templates use the new wording at runtime without rewriting the file. Custom prompts remain in effect.

**Native settings page (since 1.0.0-rc.4):** Open **Settings → Stage Prose** or **Plugins → Stage Prose** in DSH. Reminder timing previews the step thresholds, fallback (10–900 seconds) and cooldown (0–600 seconds). Cooldown takes priority. Reset timing changes only the three timing fields. Save settings to apply the draft. Expand **Advanced settings** for main guidance, bilingual reminders, tail guidance, and diagnostic logging. Settings and main guidance are saved separately.

The page edits the same `settings.json` and `guidance.md` files below, without a second configuration store. Saved settings apply to subsequent model steps; prose visibility updates immediately on the current page. Manual file editing remains supported. A clean page periodically rereads the files; unsaved drafts are preserved, and saving refuses to overwrite external changes until you reload the files.

Edit `$DSH_HOME/plugin-data/dsh-stage-prose/settings.json` or `guidance.md`. With no `DSH_HOME`, the home is `~/.dsh`. Settings and wording are read on demand. `enabled` controls silent-step reminders. `everySteps` is 1–50 (default 6), `debugLog` is off by default, and `tailReminder`, `reminderZh`, and `reminderEn` override the default wording. Reminders are recorded as plugin context in the local session log.

The bundle defaults Work details to Standard, collapse timing to completion, and Replies After Collapse to Final answer only. Progress remains visible during the task and folds with tools when the turn completes. Explicit user overrides in DSH's profile or home settings take precedence over bundle defaults.

`retainProse` independently controls the browser stylesheet and defaults to `false`. Set it to `true` to keep progress text visible after completion. Reload the page after editing the file manually; saving through the settings page updates the current page immediately. Settings from schema 0 or 1 are backed up and migrated to schema 2 with `retainProse: false` when that field was absent. Explicit values and custom settings are preserved.

`coordinateTimeline` defaults to `true`. While an enabled official or standalone Timeline loader entry is present and its planning tools are available to the current agent, Timeline owns maintenance reminders and Stage Prose contributes its fixed narration guidance. Set this option to `false` to retain both reminder mechanisms.

With Timeline absent or disabled, Stage Prose uses its own `everySteps` reminder threshold. The compatibility ledger records exact versions and tested paths for the combined context, cost, side-chat, safety, and sidebar plugins. The DSH 0.2 coexistence check uses Side Chat's prebuilt v1.2.1 GitHub release.

To upgrade from `@local/dsh-stage-prose`, fully quit Desktop or stop the Web host. In your terminal, use the same `DSH_HOME` as that app. If the app uses the default `~/.dsh`, you can leave it unset. The importer is available in the source checkout and requires the old plugin directory containing both `settings.json` and `guidance.md`. From the checkout, run:

```sh
node scripts/import-legacy.mjs "/absolute/path/to/old/plugin-directory"
```

The importer prints the destination under `plugin-data/dsh-stage-prose/`. It copies only missing files. Before migrating unversioned settings, it saves the original as `settings.json.v0.<id>.bak` in that directory.

After verifying the imported files, remove the old package with `dsh plugin --profile desktop remove @local/dsh-stage-prose` using the bundled CLI, or use `--profile web` for Web. Install the new tarball into that same profile and reopen the app. To turn off Stage Prose entirely, remove `dsh-stage-prose` from the profile. User files remain available for reinstall.

### Maintenance

For the opt-in native settings regression, set `DSH_TEST_CLI` to the DSH JavaScript CLI entry (`bin.js`) and `STAGE_PROSE_TEST_PACKAGE` to a locally packed candidate tarball, then run `npm run test:settings-web`. The test creates its own temporary home and workspace, uses a scripted local model endpoint, and records evidence there. The native settings regression passed on DSH Web `0.2.1-rc.3`, `0.2.2-rc.5`, and `0.3.0-rc.1`. The ledger records the scenarios exercised on each host.

Run `npm ci`, `npx playwright install chromium`, `npm test`, and `npm pack --dry-run`. Run `npm run build` after editing the DOM adapter. Before widening support, install the tarball in a clean profile for the new DSH version, verify host and client loading, and test a folded turn with written progress, reasoning, and tools. Update the version ledger and fixture if the host changes.
