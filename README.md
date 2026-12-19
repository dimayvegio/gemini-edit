# Gemini Edit

A small VS Code + Chrome/Edge extension that brings selected-code editing and workspace Agent workflows to the **Gemini website**. Use your normal signed-in Gemini account. No API key, agent harness, third-party npm packages, build step, or separate server process.

Select code → **Cmd+K / Ctrl+K** → type an instruction → **Enter** → review the suggested changes in chat and in your editor.

You can also ask directly in Gemini. The Chrome / Edge side panel or FlowRead integration detects its latest code reply without requiring a VS Code prompt.

## What’s New in 1.4.0

- **Persistent frozen Diff, Multi-Diff & Undo after VS Code restart:** Shadow-Git snapshot retention lets you inspect frozen per-message Diff/Multi-Diff and undo individual files or entire turns even after restarting VS Code (no project Git repo required), while refusing unsafe bulk undo across intervening manual edits.
- **Upgraded Changed files toolbar (`Last turn` / `All changes`, collapse & hide/reopen):** Switch between the latest turn and all applied changes in the active chat with scoped Multi-Diff/Undo, and collapse or hide/reopen the toolbar anytime.
- **Close idle Gemini popups from VS Code:** Request closure of owned idle Gemini popups directly from the chat header via single-use bridge authorization.
- **Gemini 2026 JSON Tree Viewer resilience & read-only Agent Markdown:** Uses ```` ```text ```` fences for Agent JSON to prevent Gemini from collapsing nested patches in its interactive JSON tree viewer, recovers hidden/toggleable JSON in Chrome, rejects collapsed tree tables cleanly, and renders read-only Agent Markdown reviews without errors.

## What’s New in 1.3.0

- **Multiple selections per file & multi-cursor attachments:** Attach up to **10 non-overlapping code selections** across up to **5 files** (by calling **Attach Selection to Chat** repeatedly in the same file or using multi-cursor selections). Overlapping ranges replace only the overlapping chip, and Agent mode merges multiple selection edits in the same file into a single reviewable diff proposal.
- **Hardened Chat / Tasks safety & remote deletion:** Preserves Chat vs. Tasks mode across reloads and agent continuations, retains verified first-turn bindings when stopping local waits, requires durable encrypted one-use claims for remote Gemini deletion, clears saved deletion queues on pairing revocation, and checks storage health before removing local chats.
- **FlowRead 1.11 companion compatibility:** Works with **FlowRead 1.11** (including Gemini's updated header `⋮` deletion menu, hidden-header account verification, and compact/hidden popup Keep Alive during replies and ZIP uploads).

## What’s New in 1.1.0

- **Workspace Agent & multi-step tools:** Use **+** in chat for project indexing, Smart Context, Context Manager, editable Project Memory, local file operations, and bounded multi-step read-only tools (`readFiles`, `readLines`, `searchCode`, `getSymbols`, `findReferences`, `gitInfo`) plus user-confirmed terminal commands (`runCommand`).
- **Explicit `@zip` archives & Tasks mode:** Attach scoped workspace ZIP archives with request-specific verification (respecting Git ignore rules as well as Git-free plain folders) and choose **Cuộc trò chuyện / Nhiệm vụ** below the new chat composer.
- **Codex/Copilot-style change review:** Review edits via the sticky **Changed files** bar, **Multi-Diff**, Before ↔ Applied diff viewer, and read-only **Inline Review** with `Kept · pending apply` progress indicators and one-step undoable apply.
- **Atomic batch apply & diagnostics:** Apply multi-file proposals atomically with turn checkpoints, post-edit diagnostics diff, and companion browser support (**Chrome / Edge 1.0.41** & **FlowRead 1.9**).

### Workspace Agent

In a trusted local folder, ask Agent to trace a symbol or review a project. Use **+** in chat for these tools.

- **Project index** searches supported paths and symbol names, including SystemVerilog modules, classes and properties. It extracts common definitions and import/include references with text patterns, so it can miss macros or dynamically resolved dependencies. The in-memory cache holds metadata for up to 400 candidates per scan. Existing entries are checked against file stats and unsaved documents are read fresh.
- **Smart Context** uses symbols and dependencies to prioritize files and add up to four related sources for eligible code questions. Explicit attachments, editor actions and selected ranges retain their scope.
- **Context manager** lets you check files to exclude from automatic reads and folder attachments in this workspace. Explicit attachments still work. Expand **Context** on a preview or message to inspect coverage, sizes and extra reads. Index-only rows have no source content attached.
- **Multi-step Agent** can request up to five additional files per step from the checked catalog. Each step uses the same Gemini URL and account with a distinct request ID. These messages are visible on Gemini and grouped in VS Code. The limit is five total requests by default, adjustable from one to eight. Each request has a 128 KiB input budget, and supports read-only tools (`readFiles`, `readLines`, `searchCode`, `getSymbols`, `findReferences`, `gitInfo`) plus user-confirmed `runCommand`. Repeated paths, changed workspaces, disallowed files and combined tool/edit requests are rejected. A file request cannot execute shell commands.
- **Project memory** stores editable notes locally in VS Code workspace state and includes them in Agent prompts. **Remember** opens an editable suggestion from an answer. Save an empty note to erase it. Do not store secrets.
- **Terminal** opens a dedicated terminal. Review suggested commands before clicking **Run** and confirming. With VS Code shell integration available, **Attach last terminal output** or **@terminal** adds up to 12,000 trailing characters and exit status from the most recent completed Gemini Edit terminal execution. Review the prompt before sending. An Agent tool request has a separate **Run & send output** confirmation. Approving it queues the command result for Gemini. Neither command path saves dirty editors before execution.

Settings under Gemini Edit include projectIndex, smartContext, autoReadFiles, multiStepAgent, maxAgentSteps, projectMemory, terminalCapture and autoProjectContext. Disable autoReadFiles to prohibit additional reads, or set maxAgentSteps to 1. Disable autoProjectContext to stop automatic sampling for plain requests. Explicit folder attachments still work.

### Local file operations in Agent

Use a standalone request such as "Xóa test.sva đi", "Đổi tên old.sv thành new.sv" or "Move rtl/a.sv to archive/". Quote paths with spaces. Paths start at the trusted workspace root. A bare new name keeps the original directory. The destination directory must exist. Every operation requires confirmation even with Auto-accept on. Deletion requests the OS trash. Unsaved changes, directory operations, links, sensitive paths and overwrites are blocked. These commands run locally without sending a Gemini message.

### Folder mentions

In Ask or Agent, type @ and choose the workspace root or a folder by name or relative path. Select the suggestion with Tab or Enter. For example, @rtl/ includes nested folders and @rtl/apb/ limits the request to that subtree. Check **Preview prompt** for coverage. Each folder is one attachment and shares two slots with Git and diagnostics. Up to 10,000 paths are searched, with up to 64 supported text files within a shared 128 KiB input budget per message. A partial label means some files or lines may be missing.

### Git and project ZIP attachments

Git review and Agent Git tools limit queries to eligible paths inside the open workspace folder. Context Manager exclusions and sensitive paths are filtered before reading a diff. Git history checks up to 500 recent commits in scope and returns up to ten matching entries, including deletions.

Select the project ZIP suggestion to attach an archive. Plain `@zip` text does not attach files. Removing the attachment cancels it. Review the file list, including unsaved snapshots, before sending. Retry builds a new archive for review. Git resolves nested ignore rules separately in each root. Without Git, only plain folders with no detected repository or applicable ignore configuration can be packaged. Each upload uses a request-specific filename so the browser can recheck the attachment after a preview refresh. Save pending .gitignore changes first. The archive can contain up to 200 text files of up to 256 KiB each, with a 4 MiB total limit. Chrome stops if the expected attachment cannot be verified.

### Automatic project analysis in Agent mode

Ask “Analyze this project” or “Đọc code dự án này rồi phân tích” in a trusted, single-folder local workspace. Agent sends a read-only sample of up to 16 files plus paths (128 KiB total) to Gemini in the current conversation. It considers up to 2,000 paths, favors project metadata, entry points and matching filenames, and can include unsaved editor text. Large excerpts are marked partial. Explicit attachments take precedence. Sensitive-path and secret filters are best effort. Use **Preview prompt** before sending confidential code. Turn off **Gemini Edit › Auto Project Context** in VS Code Settings to disable automatic project sampling. Ask mode is unchanged.


Choose **Cuộc trò chuyện** or **Nhiệm vụ** below the new chat composer. The choice is saved in Settings. Enable `geminiEdit.preferTasks` (default) to select Tasks on the Gemini Web welcome screen for new standard chats. Disable to leave the default selection untouched. Tasks default to Neon and Helium and skip Thinking selection on every turn. Existing chats keep their current mode.

Set `geminiEdit.models` in VS Code user settings to replace the default list. Give each model a unique lowercase ID and distinct aliases matching Gemini Web. For example:

```json
"geminiEdit.models": [
  { "id": "helium", "label": "Helium", "aliases": ["Helium", "Heli"], "thinking": true, "tasks": true }
]
```

Previews retain the original model. If a failed request's model changes or disappears, select a model and send a new request. Legacy tools stay collapsed until new activity. Checkpoints try the next Git path when an executable is missing.

### Workspace tools

Open **Gemini Edit: Open Chat** and use the **＋** button beside the message field to find these actions.

- **Search workspace** looks for literal text or paths locally, including unsaved editor text. It scans up to 2,000 files of up to 64 KiB each and skips common build folders, binary files and detected secrets. Select whole files to attach. The next Send opens a prompt preview.
- **Restore checkpoint** lists recent applied edits in this workspace. The extension groups edits from the same Agent turn and keeps up to ten checkpoints in memory, subject to a size limit. Review the paths before confirming. Changed targets block restoration. Restoring returns existing text to the editor and deletes unchanged files created by that turn. Empty folders remain. Save restored text manually. Closing the extension host clears checkpoints.
- **Terminal** opens a normal integrated terminal in the selected workspace folder for manual commands.
- **Commit staged** uses local Git. Open the repository root, save changes and stage the files you want in Source Control. Read the staged diff, choose **Enter commit message**, then confirm. Git runs in a dedicated VS Code terminal after a second branch and index check. Hooks and signing settings apply. Use the regular terminal for interactive prompts. The extension never stages automatically or pushes.

Background chat and Agent completions show a notification with **Open chat**. Disable this in **Gemini Edit › Notify On Completion**. Notifications omit prompt and response text.

### Review individual changes

Choose **Inline** beside a proposed edit in chat or press **Ctrl+Alt+I** (**Cmd+Option+I** on macOS) from a Gemini diff. The source stays unchanged while you review. Hover over a change for the full replacement. Use **Keep** or **Undo** for each block. The review counter shows progress. Click **Kept · pending apply** to reconsider a block before finishing. Editing the source invalidates its proposal, even if you then undo the edit. **Full diff** shows the proposal with rejected blocks excluded. Finishing the last block or choosing **Keep all** applies the remaining changes in one undoable edit. **Close Inline Review** discards the decisions and leaves the proposal available.

If CodeLens is disabled, use **Gemini Edit: Choose Changes**, **Apply Selected Changes** or **Close Inline Review** from the Command Palette with the source focused. Batch acceptance rechecks the review decisions and source snapshots before applying. Adjacent changed lines form one block. Large rewrites may be grouped into one block. New files use whole-file review.

### Preview the current editor and problems

In chat, click **Editor + issues** to preview the last focused visible source selection or the whole file if nothing is selected. The preview includes existing attachments and up to 20 errors or warnings within the editor context. Leave the message blank to request fixes in Agent mode. Check the preview before sending. In Agent mode, **Edit open file** is on by default and can include the active file or selection when no file is attached.

- **Mini** requests an unfocused 256 DIP wide popup (320 physical pixels at 125% scaling) with the minimum available height. Edge and Windows may enforce larger minimum dimensions. Choose **Quiet** for an inactive tab or **Standard** for desktop controls.
- **Reliable MV3 background execution**: Session timestamps persist in `chrome.storage.session` across service-worker idle restarts, `/app` can be pinned alongside `/u/<n>` slots in the Side Panel, alarms wake every 30s, and tab sleeping/hidden/frozen states are logged (`[Gemini Edit]` in the service-worker console) and surfaced in VS Code.
- **VS Code Dark+/Light+ code highlighting & clean tables**: Full syntax highlighting (including SystemVerilog / SVA `$rose`, `$stable`, `|->`, `##`, macros, and types), `<br>` line breaks and `\vert{}` pipe cleanup in tables and code blocks, balanced column widths, and one-column metric filtering.

- Open a trusted local workspace. After upgrading from a session-only version, pair once using **Gemini Edit: Copy Chrome Pairing Code**. VS Code remembers the pairing in SecretStorage for this workspace. The browser background worker reconnects automatically when the same port is available. Use **Gemini Edit: Rotate Pairing** or disconnect to remove the pairing.
- Open **Gemini Edit Chat** to resume the last active chat. Workspace history is encrypted with AES-256-GCM using a separate SecretStorage key. Saved turns contain questions, replies (including any code quoted in them), names, verified chat links and status. Attachments, transport prompts, unsent drafts, edit snapshots and pending diffs expire. Interrupted sends are never automatically replayed. Check the original Gemini chat before repeating a request.
- History is bounded. Up to 20 live snapshots and 100 older turns (4 MiB of archived message text) share the workspace. Export important conversations as Markdown. Clearing a local chat leaves the Google conversation intact. An empty window without workspace storage only keeps temporary state.
- Select code, right-click and choose **Gemini Edit: Attach Selection to Chat** (supports multi-cursor selections or attaching additional non-overlapping ranges in the same file). For an entire file, right-click it in Explorer and choose **Gemini Edit: Attach File to Chat**. Overlapping ranges replace only the overlapping selection; attaching a whole file replaces earlier selections for that file. Click an attachment to remove it. Preview the prompt to verify the exact text before sending.
- Use **Ask / explain** to read code or **Edit code / files** for proposed changes. Select up to ten non-overlapping selections across up to five distinct files, up to 128 KiB combined. Multiple range edits in the same file merge into one clean diff proposal. Use **Review diff** for individual changes or **Review group** before **Apply reviewed batch**. Changed source files require a fresh selection.
- To test persistence, run `npm run test:restart` with VSCODE_PATH set to the Code executable. It uses a disposable profile and workspace.

### Edit or create files in VS Code

Open **Gemini Edit: Open Chat** and choose **Edit / create files**. Attach existing files for full replacements or attach a selection for a scoped change. In a trusted single-folder workspace, you can also request new files without attachments. Specify relative paths such as `src/components/Button.js`. Missing directories are created when you approve the file. Review up to ten proposals per turn. Auto-accept must be enabled when sending and remain enabled through application. Switching it off revokes pending approvals. Accepting a new file writes it to disk. Existing files stay unsaved unless you enable **Auto Save Applied Edits** or VS Code Auto Save. If a mixed batch fails, check the workspace for partial changes before retrying.

## Install

Requires desktop VS Code 1.85+, Chrome 116+, and a Gemini account. Start with a local workspace. Node 20+ is needed only for repository scripts and packaging; VS Code supplies the extension runtime.

Build this checkout’s VS Code `.vsix` and Chrome `.zip` from source below.

### 1. VS Code

Build the installable extensions:

```sh
npm run package
```

No `npm install` is needed. The development package `dist/gemini-edit-local-<version>.vsix` uses the local publisher. To update an existing `flowread.gemini-edit` installation, build with `node scripts/package.js --marketplace <version>` and install `dist/gemini-edit-<version>.vsix`. Choose only the package for your installed publisher.

For development, open this repository in VS Code and press **F5**, using the **Run Gemini Edit** launch configuration. Open a source file in the Extension Development Host window.

### 2. Chrome

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select this repository’s `extensions/chrome` folder. Alternatively, unzip `dist/gemini-edit-chrome-<version>.zip` and select the extracted folder.
3. Pin Gemini Edit to the toolbar, then click it to open the side panel.
4. In VS Code, run **Gemini Edit: Copy Chrome Pairing Code** from the Command Palette.
5. Paste the code in the Chrome side panel and click **Connect to VS Code**. Keep this code private; it authenticates access to captured context and proposal submission.
6. Click **Open Gemini**, sign in normally, and choose that tab in the side panel. If Chrome asks for local network access, allow it so the extension can reach VS Code on your computer.

After pairing, the Chrome side panel can close while the background bridge serves VS Code. Keep Chrome and VS Code running. The bridge needs a signed-in Gemini tab, which it may open or restore. Open the side panel for account settings and manual browser-only code imports.

### Refresh recovery (Chrome)

If you loaded `extensions/chrome` directly, click **Reload** on Gemini Edit’s card at `chrome://extensions` to pick up updates, then reopen its side panel and refresh Gemini. If you installed from a ZIP, replace the files in the original unpacked folder with the latest ZIP’s contents, then click **Reload**. Reusing the folder preserves the extension ID and saved pairing. Install the matching VS Code extension as well. The historical Chrome-only bridge release is not the same as this fork’s 0.1.x release series.

Page messages now have a four-second timeout. A transient tab lookup failure no longer stops the local connection, missing page adapters are reattached after load, and a refreshing tab stays selected even if Chrome temporarily omits it from its tab query. Reloading also clears cached replacement code; replies arriving from the previous document are ignored.

A sent request reconnects from its marker in the restored chat history. Refreshing can erase an **unsent** website draft: click **Restore prompt** to put it back, then send it explicitly. The extension does not automatically resend after a refresh or retry an interrupted Send action. If the request was already sent, let its original chat history finish loading instead of restoring another copy.

### Keeping the Gemini popup awake in the background (Windows)

Chromium browsers (Edge / Chrome) throttle rendering and timers when a window is minimized or 100% covered (occluded) by another window, which can stall Gemini at `Gemini is thinking… (background tab hidden)` until that window is shown.

Choose **Background behavior** in the browser side panel. Mini and Quiet do not automatically switch tabs. The setting controls new targets. Existing windows keep their size. Keep Edge running. The panel can close after pairing.

If a reply stalls, restore the Gemini window to resume the same request. Avoid sending it again. For frequent stalls choose **Standard** and restore the existing window. The setting controls newly opened windows and whether automatic tab activation is allowed.

- **Checking background logs:** Open `edge://extensions` (or `chrome://extensions`), click **service worker** under **Gemini Edit · VS Code Bridge**, and check the **Console** for `[Gemini Edit]` events (`opened-dedicated-window`, `tab-hidden-waiting`, `tab-sleeping`, `tab-frozen`, `waking-hidden-tab`).

## Use

1. Select code and press **Ctrl+K** (**Cmd+K** on macOS). The shortcut opens Agent chat with a removable source reference. With no selection, it attaches the whole file (up to 128 KiB).
2. Check the reference and type your instruction. Press **Enter** to send or choose **＋ → Preview prompt** to inspect first. **Shift+Enter** inserts a newline. New turns keep relative filenames and original selected line ranges in encrypted local history.
3. Read the proposed changes in chat. For a single existing file already visible, the source shows inline review controls. Accept or reject from chat or the editor. Use **Full diff** for larger changes.
4. For the original manual prompt and cursor insertion workflow, use **Gemini Edit: Edit Selection / Insert at Cursor** from the Command Palette.

With focus inside a Gemini Edit diff, use Ctrl+Alt (Cmd+Option on macOS) with Enter to accept, Backspace to reject, Right Arrow to cycle through pending diffs, or O to select the original range in the source file. Editing that file invalidates its pending proposal. Run **Gemini Edit: Next Pending Diff** from the Command Palette to return to review.

**Prompts typed in Gemini:** Keep chatting in the website before or after accepting an edit. The panel keeps watching for the latest completed code response. After you accept, the next import replaces the updated range from the last accepted edit, including when its length changed. Each follow-up gets its own immutable diff and Undo step. Already-imported replies are not offered repeatedly. Finish or reject an open diff before importing a further follow-up.

**One Send per request:** VS Code records a Send claim before Chrome clicks the button. Polling, reopening the panel, and page refreshes do not repeat that click. If the connection drops after a click may have happened, the request is marked uncertain: check the Gemini conversation before making a new request. A known pre-click failure (such as a disabled Send button or changed draft) permits another explicit Send action. Pressing Enter requests sending; merely reopening a previously inserted draft does not.

**Chats started entirely in Gemini:** Code appears in the panel even without a VS Code request marker. Click **Review diff in VS Code**, then choose a file, selection, or cursor in VS Code’s target picker. This stages a diff; it does not apply code automatically. You can also capture a selection / cursor in advance with **Gemini Edit: Use Selection / Cursor for Next Gemini Import**. After accepting, later prompts in the same chat continue against that chosen target. To switch files or recover after manually editing the target, click **Choose a different target in VS Code** in the Chrome panel.

**Context:** 20 surrounding lines are included by default. Run **Gemini Edit: Add Selection / File to Context** to attach a selection, or the entire focused file when no text is selected. One attachment per file, up to five files. Attachments are snapshots and stay attached for later requests until replaced or cleared using **Gemini Edit: Clear Attached Context**. Context is read-only: only the captured target can be edited.

**Requests:** Click Gemini in the VS Code status bar or run **Gemini Edit: Show Requests** to inspect, re-open a diff, or cancel a waiting request. One Gemini conversation can handle a sequence of edits; avoid sending another captured request until you finish the current edit. Request markers keep responses and follow-ups associated with their original edit target.

**Shortcuts:** Cmd/Ctrl+K is editor-only. It takes priority over some VS Code K-prefixed chords. Change the binding in Keyboard Shortcuts by searching for `geminiEdit.editInChat` if you use those chords. The Command Palette and editor context menu also work.

## What it does

- Plain JavaScript in both extensions; plain HTML/CSS for the Chrome side panel.
- VS Code’s built-in editor APIs capture selections, display immutable before/after snapshots, and apply accepted edits.
- A Node `http` server runs **inside the VS Code extension**, bound to `127.0.0.1` only. No Express, WebSocket package, daemon, or globally installed CLI.
- The Chrome side panel uses `fetch` to poll the authenticated local bridge. A Manifest V3 content script fills Gemini’s visible composer and reads code blocks from its rendered responses.
- Model access uses the website’s normal UI. No API key, cookie extraction, private Gemini endpoints, hidden requests to its backend, or model-controlled terminal execution.
- All npm scripts, including ZIP / VSIX packaging and tests, use Node built-ins. VS Code provides `require('vscode')`; it is not an npm dependency.

## Edit boundaries

Chrome can stage a replacement, but the bridge exposes **no endpoint that applies edits or accesses arbitrary files**. Existing targets are captured in VS Code. New paths are checked inside the workspace before review and again before creation. A document change after capture invalidates its pending request or proposal. A response for an old delivery, a different request, or a different tab is rejected. Code is displayed as text and never evaluated by the extension.

The bridge checks its Host header, extension origins, and a random bearer token. The token is stored in VS Code SecretStorage and locally in the Chrome extension’s storage, never in the Gemini page. Code context is sent to Gemini when you press Enter in the VS Code prompt or submit its draft manually. With multi-step reads enabled, further approved-scope files may be sent automatically in the same Gemini thread. Gemini account data settings apply. There is no project telemetry or additional remote backend.

## Limits and troubleshooting

- **Experimental Gemini adapter:** Gemini does not provide this extension a stable DOM contract. Composer / Send / response selectors are isolated in `extensions/chrome/gemini-adapter.js`. They have fixture coverage, but the current signed-in Gemini UI must still be tried manually. Localized Send / Stop button labels may need an adapter update; the website’s own Send button always remains available.
- **No response found:** Choose the correct Gemini tab and wait for its latest answer to finish. The panel follows prompts typed directly in Gemini, including after an accepted edit. A request marker is needed only to automatically reuse the original VS Code target; chats without one can choose a target when importing.
- **No code blocks:** Ask Gemini for the complete replacement in one fenced code block. The extension deliberately does not guess which prose or partial snippet should overwrite your selection.
- **Document changed:** Capture a fresh request with Cmd/Ctrl+K, or choose a new target from the Chrome panel. The extension refuses to reuse a stale target, including after Undo or manual edits elsewhere in the file.
- **Existing Gemini draft:** Send or clear it, then click **Insert prompt**. An automatically attempted insertion is not retried endlessly.
- **Multiple Gemini tabs:** Choose one explicitly. A delivered response stays tied to its delivery tab even if you later change the tab selector.
- **Disconnected:** Keep the workspace and browser open. The side panel can stay closed. Each VS Code window has its own bridge; copy its pairing code to switch workspaces. Preferred port is 17373, with the next nine ports tried if needed. If its port changes after restart, pair again.
- **Size limits:** 128 KiB combined source content per send, 256 KiB encoded prompt, 256 KiB response, 64 KiB per full replacement or creation, 256 KiB per patch result, 2 MiB active-file snapshot, 10 active requests, and 20 retained request snapshots. Live requests and proposals expire on restart. Saved chat turns remain available.
- **Scope:** Ask and Agent support local multi-file context, scoped edits, project indexing and bounded tool steps. A selection limits edits to captured targets. Commands require explicit confirmation.

## Development and validation

```sh
npm run check          # JavaScript syntax, JSON manifests, zero-dependency rule
npm test               # Real local HTTP bridge, edit model, protocol, ZIP integrity
npm run test:browser   # Gemini DOM fixture in installed headless Chrome
npm run test:vscode    # Isolated VS Code Extension Development Host smoke test
npm run package        # Reproducible VSIX + Chrome ZIP using Node only
```

Set `CHROME_PATH` if Chrome is installed in a different location. Set `VSCODE_PATH` if the VS Code `code` CLI is not on PATH. The browser test uses a temporary Chrome profile; the VS Code test uses isolated user / extension directories and temporary source files. No account, network model call, npm download, or paid service is needed by tests.

The browser tests exercise a Gemini-shaped fixture, not Google’s live signed-in application. They include Enter-triggered sending, busy-page queuing, delayed Send-button readiness, draft preservation, and duplicate prevention after reloads or lost acknowledgements. The VS Code smoke test exercises capture → authenticated delivery → immutable diff → accept → undo, rejection, stale-document refusal, attached context, insertion at the cursor, browser-only imports, and follow-ups that replace the updated accepted range.

This is an unofficial project and is not affiliated with Google. The MIT license covers this code; it does not grant permission to use third-party services beyond their own terms.
