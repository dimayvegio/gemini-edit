# Gemini Edit v0.3.2

Update both VS Code and Chrome extensions, reload VS Code and refresh the original Gemini tab.

- Read request markers from semantic user-query text (including collapsed prompts), rather than accessibility headings or unrelated controls. Read the presented response body, ignoring hidden drafts. Keep the exact request/delivery identity, reject ambiguous matches and never resend the prompt to recover its answer. The side panel reports whether the marker, response container, stable answer or VS Code delivery is pending. Refresh explicitly polls the outstanding conversation.
- Chat now offers **Send** (also Ctrl+Enter) for a single explicit send action. Preview prompt is optional. Direct Send includes the message and all selected full-file snapshots; it runs the same workspace, freshness, size and secret checks as Preview. It does not apply edits or run commands. For sensitive code, use Preview and review data permissions.
- **Delete / Clear history** removes local conversation entries and their associated agent proposals. Active requests/unapproved proposals are cancelled/rejected after confirmation. It does not undo applied files or delete Google Gemini conversation history. A pending browser send/generation cannot necessarily be recalled.
- The Chrome side panel's default model is **Neon · High**. Before insertion and Send, the extension attempts to verify or select Neon and High/Cao through visible model and thinking menus. If verification fails, it refuses to send automatically. Use current Gemini model is an explicit opt-out. Actual server-side model routing and quota eligibility cannot be verified by a DOM adapter.
- No added host permissions, API keys, cookies, account rotation or public tunnels. The original signed localhost bridge remains unchanged.

Validation: 35 local Node tests and dedicated browser fixtures for the reply DOM (8) and model picker (6) passed in the preparation environment. Live Gemini UI and installed VS Code/Chrome end-to-end verification remain necessary. The model picker follows the visible labels and selection indicators, not a private API.

Run npm run check, npm test, npm run test:browser, npm run test:vscode and npm run package on a full checkout.
