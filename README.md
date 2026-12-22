# Stage Prose for DeepSeek Harness

[中文说明](README.zh.md) · [Installation](#installation) · [Settings](#settings-and-upgrading)

**Codex-style progress updates in DSH chat. Follow long tasks as they run and see just the final answer when they finish.**

**Stage Prose** prompts the model to briefly tell you in native chat what it just found, what it finished, or where it is stuck. It keeps working without waiting for you to reply "continue". When the task finishes, stage updates fold away with reasoning and tool logs by default, leaving a clean final answer.

**While tools run** · The model spots a clue. You set retries to 0, but the loader reads it as 2.

![The loader replaces zero retries with two. The agent continues reading files.](assets/chat/working-en.png)

**When the task ends** · The steps fold away, leaving the fix in view.

![The completed turn shows the fix with the intermediate update and tool calls collapsed.](assets/chat/done-en.png)

*One DSH Web conversation with scripted replies.*

> ⭐ If Stage Prose makes long tasks easier to follow, please consider giving this repo a **Star**! It helps other DSH users discover the plugin and supports ongoing DSH updates and maintenance.

### Why Stage Prose?

- **Grounded Updates & Quiet-Mode Awareness**: Focuses on confirmed findings, results, or blockers while letting simple tasks answer directly. When a prompt asks for silence, a final answer only, or strict output such as JSON only, dynamic reminders pause for that turn.
- **Lightweight Step & Time Reminders**: By default, injects a reminder before the next normal model request after 6 consecutive steps without visible prose (`everySteps`, `1–50`; a single model response may call multiple tools). Defaults to a 60-second cooldown after an update and a 90-second time fallback, with earlier reminders during batch tool operations. Built-in reminders get shorter as the task goes on, leaving room for later updates. No extra model calls are needed for summaries.
- **Live Visibility, Clean Auto-Folding**: Displays stage updates in real time during execution, then folds them alongside reasoning and tool rows on completion so only the final answer stays in view. Set `retainProse: true` to keep them visible afterward.
- **Native Settings & Hot-Reload Customization**: Adjust timing, main guidance (`guidance.md`), and bilingual reminder prompts (`reminderZh`, `reminderEn`, `tailReminder`) from DSH's native settings page or local files—read on demand with no restart required.
- **Ecosystem Coordination**: Automatically coordinates with enabled official or standalone Timeline plugins (`coordinateTimeline: true`) when their planning tools are available to the current agent so reminders do not stack. Supports PTC batch tools, and standalone compaction-success notices from `billion-context` do not reset the silence counter.

### Installation

**In DSH** open **Plugins → Add plugin**, enter `dsh-stage-prose`, check the package and version, then install and enable it. To pin a version, use the commands below.

**Desktop (bundled CLI).** Open DeepSeek Harness Desktop once to initialize its profile, then fully quit it from the application menu. Use the app's bundled CLI: register it via **Manage dsh Command…** and open a new terminal, or invoke `resources/runtime/cli/bin/dsh` (`dsh.cmd` on Windows) directly from the installation directory. The npm-installed DSH CLI cannot manage the desktop profile.

```sh
dsh plugin --profile desktop add dsh-stage-prose@1.0.6 --save-exact
```

Reopen Desktop after installation.

**Web (Web CLI).** Use the Web CLI to install into the Web profile, then restart the Web host.

```sh
dsh plugin --profile web add dsh-stage-prose@1.0.6 --save-exact
```

These commands pin 1.0.6. With `@latest`, the installer's release-age policy and metadata cache can temporarily select an earlier version.

**Local tarball.** Run `npm pack` from a v1.0.6 checkout to create `dsh-stage-prose-1.0.6.tgz`. Replace the path below with the absolute path to your tarball (on Windows, use a path such as `E:/Downloads/dsh-stage-prose-1.0.6.tgz`). For Desktop, quit the app first and run the bundled CLI:

```sh
dsh plugin --profile desktop add "file:/absolute/path/to/dsh-stage-prose-1.0.6.tgz" --save-exact
```

Reopen Desktop after installation, and keep the tarball at a stable path for future installs from the profile's saved dependency. For Web, use the Web CLI with `--profile web` instead of `--profile desktop`, then restart the Web host.

### Find the plugin for your workflow

#### Which DSH plugin reports progress every few operations so I can see what the model is doing?

**Stage Prose (`dsh-stage-prose`)** is built for this in DeepSeek Harness. During multi-step tasks, it prompts the model when appropriate to briefly share new findings, completed work, or blockers so you can follow along before the final answer arrives, while letting simple tasks answer directly.

#### How can I get updates when the model keeps calling tools without saying anything?

Set `everySteps` (default `6`, range `1–50`) to inject a reminder before the next normal model request after that many consecutive steps without visible prose. One model response can invoke multiple tools, and batch tool operations can remind earlier. A default `90`-second time fallback and `60`-second post-update cooldown also apply—reminders only enter normal requests without extra model calls, and written updates reset the silence counter.

If the regular reminders run out, the built-in guidance can still prompt an update after a long silence. Successful compaction can restore more opportunities. Up to 64 dynamic reminders from the current turn can remain in context, with a combined limit of 2,048 UTF-8 bytes. Stage Prose only reclaims bytes when DSH confirms that it removed those reminders.

#### Can the agent keep me informed without repeated questions or a “continue” message?

Yes. Stage Prose delivers its reminders through plugin context inside the existing execution flow. After sharing a brief update, the model continues its next steps without waiting for status questions, a "continue" reply, or a separate chat.

#### Can I get Codex-style live progress updates in DeepSeek Harness?

Stage Prose prompts DSH models for brief, Codex-style updates between tool operations, focusing on new findings, results, and blockers. Customize `guidance.md` and the bilingual reminder text to shape the tone, focus, and cadence.

#### Will stage updates interfere when I ask for final-answer-only or JSON-only output?

When the plugin detects requests for silence, a final answer only, or strict formats such as JSON only, it pauses dynamic reminders for that turn.

#### Do intermediate updates automatically fold when the task is finished?

By default, stage text folds with reasoning and tool calls when the turn completes, leaving only the final answer visible. Set `retainProse: true` to keep stage text visible after completion.

### Settings and upgrading

Upgrading preserves your existing reminder timing and custom wording. Unmodified built-in main guidance uses the updated wording at runtime without rewriting the file on disk, and custom prompts remain in effect.

**Native settings page:** Open **Settings → Stage Prose** or **Plugins → Stage Prose** in DSH. The main section covers silent-step reminders, retaining stage text after completion, compression notices, Timeline coordination, and **Reminder timing**, where you can adjust consecutive silent steps (`1–50`, default `6`), time fallback (`10–900` seconds, default `90`), and post-update cooldown (`0–600` seconds, default `60`). The preview updates as you edit, and cooldown takes priority over the time fallback. **Reset timing** resets only those three fields and takes effect when you click **Save settings**. Expand **Advanced settings** for main guidance, bilingual reminders, tail guidance, and diagnostic logging. Settings and main guidance are saved separately.

The page edits the same `settings.json` and `guidance.md` files below, without a second configuration store. Saved settings apply to subsequent model steps; prose visibility updates immediately on the current page. Manual file editing remains supported. A clean page periodically rereads the files; unsaved drafts are preserved, and saving refuses to overwrite external changes until you reload the files.

Edit `$DSH_HOME/plugin-data/dsh-stage-prose/settings.json` or `guidance.md` (with no `DSH_HOME`, the home is `~/.dsh`). Settings and wording are read on demand without a restart. `enabled` controls silent-step reminders, `everySteps` is `1–50` (default `6`), `debugLog` is off by default, and `tailReminder`, `reminderZh`, and `reminderEn` override the default wording. Reminders are recorded as plugin context in the local session log.

The bundle defaults Work details to Standard, collapse timing to completion, and Replies After Collapse to Final answer only. Progress stays visible during the task and folds with tool rows when the turn completes. Explicit user overrides in DSH's profile or home settings take precedence over bundle defaults.

`retainProse` independently controls the browser stylesheet and defaults to `false`. Set it to `true` to keep stage text visible after completion. Reload the page after editing the file manually; saving through the settings page updates the current page immediately. Settings from schema 0 or 1 are backed up and migrated to schema 2 with `retainProse: false` when that field was absent. Explicit values and custom settings are preserved.

**Compact ACP compression notices** (`compactAcp`) is on by default. In intermediate replies, it hides standalone compression successes from `billion-context` and lets you expand notices about skipped overlapping ranges. Turn it off to see the original text. Neither type counts as progress.

`coordinateTimeline` defaults to `true`. While an enabled official or standalone Timeline loader entry is present and its planning tools are available to the current agent, Timeline owns maintenance reminders and Stage Prose contributes its fixed narration guidance. Set this option to `false` to keep both reminder mechanisms active. With Timeline absent or disabled, Stage Prose reminds according to its own settings. Stage Prose also supports PTC batch tools.

To upgrade from `@local/dsh-stage-prose`, fully quit Desktop or stop the Web host. In your terminal, use the same `DSH_HOME` as that app (leave it unset if the app uses the default `~/.dsh`). The importer is available in the source checkout and requires the old plugin directory containing both `settings.json` and `guidance.md`. From the checkout, run:

```sh
node scripts/import-legacy.mjs "/absolute/path/to/old/plugin-directory"
```

The importer prints the destination under `plugin-data/dsh-stage-prose/` and copies only missing files. Before migrating unversioned settings, it saves the original as `settings.json.v0.<id>.bak` in that directory.

After verifying the imported files, remove the old package with `dsh plugin --profile desktop remove @local/dsh-stage-prose` using the app's bundled CLI, or use the Web CLI with `--profile web`. Install 1.0.6 into that same profile, then reopen Desktop or restart the Web host.

To uninstall Stage Prose, remove `dsh-stage-prose` from the profile using `dsh plugin --profile desktop remove dsh-stage-prose` with the app's bundled CLI (or `--profile web` with the Web CLI), then reopen Desktop or restart the Web host. User files under `plugin-data/dsh-stage-prose/` remain available for reinstall.
