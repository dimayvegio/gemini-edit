# Gemini Edit 0.4.0

Update both the VS Code VSIX and the unpacked Chrome extension.

## Chat and Markdown

- Open Gemini Edit in VS Code. New chat, search, rename, select and delete conversations from the left sidebar.
- Chats have distinct Gemini conversation URLs. Switching between chats reuses one managed inactive tab, not one tab per chat. New chat starts at the Gemini app without prior turns.
- Rendered answers preserve Markdown headings, paragraphs, lists, tables, quotes and code blocks. View Markdown and Copy answer/code are available. HTML and remote media are not executed or loaded. This is a safe Markdown subset, not full CommonMark or a mathematical renderer.
- Enter sends, Shift+Enter inserts a newline, Preview prompt remains optional. File changes still need approval.

## Background bridge

Pair Chrome once, then close the side panel. Chrome must remain running and signed into Gemini. One managed inactive Gemini tab is created on demand for chats. Open Gemini in the side panel if sign-in, a blocked request, or a sleeping/discarded tab needs attention. The worker serializes sends and collects exact responses; it never automatically resends an uncertain delivery. Chrome can suspend the worker or tabs; an alarm helps resume polling. Requests are not guaranteed to proceed while Chrome is closed or suspended.

Neon High remains the default; if unavailable, change the model preference in the Chrome side panel. Legacy editor selections can use a separately selected Gemini tab. A legacy answer with several code blocks may still require the side panel's review picker.

## Data and limits

Up to 30 local chats; existing bridge retains a bounded recent job history (up to 20 terminal snapshots, subject to active jobs). Sessions and responses are held in memory, not saved automatically across a full VS Code restart. Delete/Clear removes local history, not Gemini Web history. Do not send confidential source code unless authorized.

## Validation

50 core Node tests passed in the development environment; six Markdown DOM tests and a sample-state rendering were checked with Chromium. The full installed Chrome/VS Code workflow against the real Gemini service has not been validated. Gemini's DOM and model availability may change.
