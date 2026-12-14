# Gemini Edit 0.2.0 — local-security upgrade candidate

Based on `moikdev/gemini-edit` commit `ceda496946fef7c399b32759994bc560f2be8bfe` (v0.1.3, MIT). This is an unofficial source upgrade, not an upstream release. The browser and editor extensions must be updated together. It adds no npm dependencies, cloud services, API key requirement, Google cookie access, shell tool, or public tunnel.

## Changes

- **Authenticated local transport, protocol 2:** HMAC-SHA256 signs the request method, exact route, timestamped random nonce and body. The editor signs each authenticated response, and the Chrome side panel verifies it before interpreting any job or code. Replay and expired requests are rejected. The pairing secret is never sent as a bearer header. HTTP still binds only to `127.0.0.1`; this is not TLS encryption.
- **Ephemeral pairing:** every VS Code activation has a fresh 256-bit secret. Disconnect rotates it on the server and cancels pending/delivered jobs. `Gemini Edit: Rotate Pairing` revokes it locally even if Chrome cannot connect. Re-pair after restarting/reloading VS Code. A Send already in progress or accepted by Google cannot be recalled.
- **Chrome storage:** the extension requests trusted-context-only access to its local storage. Old protocol-1 pairings are discarded; update both extensions.
- **Workspace restriction:** only saved regular files inside a trusted local workspace are allowed, checked against lexical and canonical paths. Sensitive directories/files and symlinks escaping the workspace are rejected. Remote, virtual, untitled and outside-workspace files are deliberately excluded.
- **Secret scanner:** blocks selected credential patterns (including common API keys, tokens, passwords and private keys) before the exact prompt leaves VS Code. Sensitive file names are blocked separately. Scanner errors identify rules, not secret values. This is heuristic and can miss secrets or reject harmless samples.
- **Mandatory prompt review:** Ctrl+K / Cmd+K now opens a read-only exact-prompt preview. Nothing is put into the Chrome-accessible request queue until `Gemini Edit: Send reviewed prompt` is chosen. The target's snapshot is validated again before send. Use `Reopen Pending Prompt` if you close the preview, or `Discard prompt` to cancel.
- **Context:** use `Gemini Edit: Attach Workspace Files` to search and select up to five permitted files. Existing selection/file attachment remains. Snapshots clear after approval by default (`geminiEdit.clearContextAfterSend`, application setting). Finished jobs no longer return their full prompt through the bridge.
- **Batch edits:** queue separate edit requests for different files. Once proposals are ready, run `Gemini Edit: Review Multiple Pending Files` and inspect each diff. Run `Gemini Edit: Apply Reviewed Batch` and explicitly confirm. One text-only WorkspaceEdit applies the approved proposals; all targets must remain fresh and distinct. This is not autonomous multi-file planning from one prompt.
- **New file:** `Gemini Edit: Create Empty Workspace File` uses a Save dialog, validates the path, asks for confirmation and performs an exclusive empty-file creation. It cannot overwrite an existing file. Open the file and generate content via the usual edit flow.

## Usage

1. Build and install both v0.2.0 extensions. Keep the previous version disabled/unloaded. The Chrome extension must be loaded from `extensions/chrome` or its newly built ZIP.
2. In a trusted local VS Code workspace, run `Gemini Edit: Copy Chrome Pairing Code`; paste it into the Chrome side panel. Do not share the code. Sign into Gemini normally and select the intended Gemini tab/model.
3. Select a small code range, press Ctrl+K / Cmd+K, and enter an instruction. Inspect the full local preview, including surrounding lines and attachments. Select **Send reviewed prompt** only if all contents may leave your computer.
4. When Gemini has finished, select its proposed code block and open the diff. Accept or reject in VS Code. The extension does not evaluate the returned code or run terminal commands.
5. Disconnect when finished. If the editor is unavailable, use Rotate Pairing when it returns.

## Validation

Run from the repository root using Node.js 20+:

```sh
npm run check
npm test
npm run test:browser
npm run test:vscode
npm run package
```

The patch adds security, real-local-HTTP and mocked-editor tests. Browser fixtures and the VS Code smoke test are adapted to the new protocol and explicit prompt approval. The upgrade candidate was tested against byte-identical upstream bridge/model files plus the new modules; the full upstream checkout, live Google Gemini UI, installed VS Code/Chrome integration and Windows behavior have not been verified in the preparation environment. Do not treat the candidate as security-audited or production-ready.

## Remaining boundaries

- No standalone VS Code chat panel, autonomous multi-file generation, Verilator/compiler integration, terminal execution, automatic regression debug, or Git rollback/checkpoint automation yet.
- Secret detection cannot classify confidential RTL or IP. The user must review the complete prompt and comply with their organization's data handling policies. Once sent, content is processed by Google; local clearing does not erase Gemini's chat history or already-transmitted data.
- Local signing prevents unauthenticated impersonation and replay under its assumptions, not a compromised computer, privileged processes or malicious extensions that can access user data. Path checks are not an OS sandbox and do not defend against all filesystem races.
- No request-rate or account-quota circumvention is introduced. Gemini's UI and service terms still apply. Browser automation may break when the website changes.
