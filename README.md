# Stage Prose for DeepSeek Harness

[中文](README.zh.md) · [Changelog](CHANGELOG.md) · [Compatibility](compat/ledger.json)

**DSH progress reporter · Brief updates during long tasks, automatically folded on completion so your final answer stays clean.**

**Stage Prose** keeps you informed while DeepSeek Harness runs complex, multi-step workflows. When the model goes quiet for several steps, Stage Prose adds a private reminder to the next request. The model can **share a quick update and keep working** in the same reply. Progress stays visible while the task runs, then folds alongside reasoning and tool calls when it finishes.

> ⭐ If Stage Prose makes long tasks easier to follow, please consider giving this repo a **Star**! It helps other DSH users discover the plugin and supports ongoing development.

**1.0.5** brings reminders forward during busy batches of tool calls and prompts the model to share a concrete finding, a completed change, or a blocker. Ask for just the final answer or a strict format such as JSON and Stage Prose skips reminders for that turn.

### Why Stage Prose?

- **Adjustable Reminders** · Choose 1–50 silent steps with `everySteps` (default `6`). A 90-second fallback helps with slower tasks. A visible update starts a 60-second cooldown by default.
- **Live Visibility, Clean Auto-Folding** · Displays stage updates in real time during execution, then folds them with reasoning and tool calls on completion so only the final answer stays in view (or set `retainProse: true` to keep them visible).
- **Hot-Reload Customization** · Tailor narration style and bilingual reminder prompts (`guidance.md`, `reminderEn`, `reminderZh`, `tailReminder`) on demand with no restart required.
- **Timeline and Context Compression** · With `coordinateTimeline` enabled by default, Stage Prose coordinates reminders with Timeline in both native and PTC modes. Standalone compression notices from `billion-context` leave the silent-step count intact.

### Find the plugin for your workflow

#### Which DSH plugin reports progress every few operations so I can see what the model is doing?

**Stage Prose (`dsh-stage-prose`)** provides progress updates during long DeepSeek Harness tasks. For example, while tracking down duplicate deliveries, the model might report “Retrying the same order generated two shipment IDs.” It can then keep investigating.

#### How can I get updates when the model keeps calling tools without saying anything?

Adjust `everySteps` in **Settings → Stage Prose**. By default, after `6` silent steps, the next model request includes a reminder. A step may contain several tool calls. Visible text restarts the count. During large batches, tool activity and elapsed time can bring a reminder forward.

#### Can the agent keep me informed without repeated questions or a “continue” message?

Yes. The reminder goes into a regular model request so the model can share an update and continue calling tools. Each turn allows up to eight dynamic reminders totaling 2,048 UTF-8 bytes of text, with no extra model calls for summaries.

#### Can I get Codex-style live progress updates in DeepSeek Harness?

Stage Prose prompts DSH models to give brief updates between tool operations, focusing on findings, phase changes, and blockers. Customize `guidance.md` and the bilingual reminder text to shape the narration style and reporting cadence.

#### Do intermediate updates automatically fold when the task is finished?

By default, stage text folds with reasoning and tool calls when the turn completes, leaving the final answer visible. Set `retainProse: true` to keep stage text visible after completion.

### Installation

1.0.5 supports DSH 0.2.x starting at 0.2.1-rc.3 and 0.3.x starting at 0.3.0-rc.1. Use the same commands to install or upgrade.

**Web via npm.** Install the stable version into the Web profile, then restart the Web host.

```sh
dsh plugin --profile web add dsh-stage-prose@1.0.5 --save-exact
```

**Desktop via npm.** Open DeepSeek Harness Desktop once to initialize its profile, then fully quit it from the application menu. Use the app's bundled CLI. Register it via **Manage dsh Command…** and open a new terminal, or invoke `resources/runtime/cli/bin/dsh` (`dsh.cmd` on Windows) directly from the installation directory.

```sh
dsh plugin --profile desktop add dsh-stage-prose@1.0.5 --save-exact
```

Reopen Desktop after installation.

**Tarball.**

Run `npm pack` from the source checkout to create `dsh-stage-prose-1.0.5.tgz`. Replace the example below with the absolute path to your tarball. On Windows, use a path such as `E:/Downloads/dsh-stage-prose-1.0.5.tgz`.

```sh
dsh plugin --profile desktop add "file:/absolute/path/to/dsh-stage-prose-1.0.5.tgz" --save-exact
```

Keep the tarball at a stable path for future installs from the profile's saved dependency.

For a Web tarball install, use the Web CLI with `--profile web` in the install command, then restart the Web host.

### Settings and upgrading

Upgrading to 1.0.5 keeps your reminder timing and custom prompts. If you use the original built-in guidance, Stage Prose picks up the new wording automatically and leaves your file in place.

**Native settings page.** Open **Settings → Stage Prose** or **Plugins → Stage Prose** in DSH. Reminder timing previews the step thresholds, fallback (10–900 seconds, default 90) and cooldown (0–600 seconds, default 60). Cooldown takes priority. Reset timing changes only the three timing fields. Save settings to apply the draft. Expand **Advanced settings** for main guidance, bilingual reminders, tail guidance, and diagnostic logging. Settings and main guidance are saved separately.

The page edits the same `settings.json` and `guidance.md` files below, without a second configuration store. Saved settings apply to subsequent model steps. Prose visibility updates immediately on the current page. Manual file editing remains supported. A clean page periodically rereads the files. If another edit arrives while you have a draft open, Stage Prose keeps your draft and asks you to reload before saving.

Edit `$DSH_HOME/plugin-data/dsh-stage-prose/settings.json` or `guidance.md`. With no `DSH_HOME`, the home is `~/.dsh`. Settings and wording are read on demand. `enabled` controls silent-step reminders. `everySteps` is 1–50 (default 6), `debugLog` is off by default, and `tailReminder`, `reminderZh`, and `reminderEn` override the default wording. Reminders are recorded as plugin context in the local session log.

The bundle defaults Work details to Standard, collapse timing to completion, and Replies After Collapse to Final answer only. Progress remains visible during the task and folds with tools when the turn completes. Explicit user overrides in DSH's profile or home settings take precedence over bundle defaults.

`retainProse` independently controls the browser stylesheet and defaults to `false`. Set it to `true` to keep progress text visible after completion. Reload the page after editing the file manually. Saving through the settings page updates the current page immediately. Settings from schema 0 or 1 are backed up and migrated to schema 2 with `retainProse: false` when that field was absent. Explicit values and custom settings are preserved.

`coordinateTimeline` defaults to `true`. While an enabled official or standalone Timeline loader entry is present and its planning tools are available to the current agent, Timeline owns maintenance reminders and Stage Prose contributes its fixed narration guidance. Set this option to `false` to retain both reminder mechanisms.

With Timeline absent or disabled, Stage Prose uses its own `everySteps` reminder threshold.

To upgrade from `@local/dsh-stage-prose`, fully quit Desktop or stop the Web host. In your terminal, use the same `DSH_HOME` as that app. If the app uses the default `~/.dsh`, you can leave it unset. The importer is available in the source checkout and requires the old plugin directory containing both `settings.json` and `guidance.md`. Run the following command from the checkout.

```sh
node scripts/import-legacy.mjs "/absolute/path/to/old/plugin-directory"
```

The importer prints the destination under `plugin-data/dsh-stage-prose/`. It copies only missing files. Before migrating unversioned settings, it saves the original as `settings.json.v0.<id>.bak` in that directory.

After verifying the imported files, remove the old package with `dsh plugin --profile desktop remove @local/dsh-stage-prose` using the bundled CLI, or use `--profile web` for Web. Install the new version into that same profile and reopen the app. To turn off Stage Prose entirely, remove `dsh-stage-prose` from the profile. User files remain available for reinstall.
