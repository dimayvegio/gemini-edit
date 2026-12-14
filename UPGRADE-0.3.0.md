# Gemini Edit 0.3.0 — Chat and supervised multi-file agent

This candidate extends v0.2.0. Both the VS Code and Chrome extensions must be upgraded together. It still uses the signed localhost protocol, user-selected Gemini Web tab, no Google cookie extraction, no third-party npm dependency and no API key.

## Chat in VS Code

1. Build with Node 20+ using `npm run package`. Install the new VSIX and reload the unpacked Chrome extension.
2. Pair with `Gemini Edit: Copy Chrome Pairing Code`. Keep the Chrome side panel open and select the intended Gemini conversation and model. Use a separate personal browser profile if appropriate.
3. Open **Gemini Edit: Open Chat** (Command Palette or editor title).
4. Choose Ask / explain, optionally select up to five workspace files, enter your question and click Preview prompt.
5. Inspect the exact outgoing text and click Send reviewed prompt. The response is brought back automatically when the DOM adapter observes the same completed answer twice. Follow-up questions use the currently selected Gemini conversation. The panel does not control the model or create independent cloud chat sessions.
6. Cancel local request if needed. An already submitted Google generation cannot be recalled. Chat history is held only in the running editor's bounded job queue, not a new persistent transcript.

## Supervised multi-file agent

Select Multi-file edit and choose one to five existing, trusted local workspace files. Each snapshot is limited to 64 KiB and the complete prompt to 256 KiB, including JSON encoding overhead. Context is cleared after send. The model returns a single JSON code block with summary and complete replacement text for selected opaque file IDs (F1...F5). No model-provided paths, file creation, deletion, renaming, terminal commands or tool execution are accepted. Incorrect schemas, unknown/duplicate IDs, oversized replies, changed snapshots or insufficient queue capacity reject the whole result. Empty edit arrays are allowed.

The agent creates separate review-only proposals for changed files. Inspect individual diffs or choose Review group to open all pending diffs, then Apply reviewed batch and explicitly confirm. Every file must remain fresh; edits use the existing text-only WorkspaceEdit workflow. Review, save and run tests yourself. It is a single-turn coordinated editor, not an autonomous repo-searching or compile/debug agent.

## Security and compatibility

- Prompt and selected raw file contents pass the existing heuristic secret scanner; only approved local files are accepted. Never send confidential IP without authorization.
- Webview has a restrictive CSP, no network endpoints or remote resources, and renders responses as text rather than HTML.
- Responses must match the original request marker and delivery tab. The Chrome DOM adapter still depends on Google's UI and may fail or misdetect completion; no official API or model attestation exists.
- The signed bridge validates a group before adding any child proposals, rejects stale/cancelled deliveries and treats repeated completed requests idempotently.
- Both extensions should be upgraded together; the prior protocol v2 remains compatible for ordinary editing, but v0.2.0 has no conversation completion support.

## Validation

The previous 19 local tests and 9 additional conversation/HTTP/Webview tests passed in Node in the preparation environment (28 total). The tested core files and tests were SHA-verified on GitHub. Browser DOM fixture and installed VS Code/Chrome/live Gemini validation remain necessary before release. Run `npm run check`, `npm test`, `npm run test:browser`, `npm run test:vscode`, and `npm run package` on your development machine.
