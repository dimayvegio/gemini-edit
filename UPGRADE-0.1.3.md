# Gemini Edit 0.1.3

Update both packages. Replace the Chrome files in the same unpacked folder and click **Reload** to keep the extension ID and saved pairing. If VS Code already has a numerically newer build of this same extension installed, use `code --install-extension .\gemini-edit-0.1.3.vsix --force` on Windows, then check for `gemini-edit-local.gemini-edit@0.1.3` in `code --list-extensions --show-versions`.

Before updating, finish or cancel pending requests and export local chats you want to keep. The VS Code extension still keeps its chat history in memory. Restarting it does not resume pending sends.

**Open in Gemini** uses your system’s default browser. If that opens a different profile, copy the conversation URL into the paired Chrome profile.

- If Chrome stops before VS Code grants Send permission, the reservation expires after 15 seconds. Retry is explicit and reuses only the matching unsent draft. If permission had already been granted, check the original Gemini chat; the extension never replays an uncertain send.
- Loading previews and empty report containers do not count as finished image generation or Deep Research. Start a research plan explicitly in Gemini Web. If an active request in Gemini cannot complete, inspect it there or cancel the local request to release the queue.
- A separate Markdown block that has begun but has no closing marker yet keeps the answer pending. Static widget meters do not count as generation progress. Code lines, titled fences, and links around the source block are preserved.
- Pending requests keep their original destination as Chrome observes it, including in “Use current Gemini account” mode. If Chrome has never verified a destination, select the intended account/tab and explicitly retry. If a previously verified queue binding was lost after restarting Chrome, cancel the old request and start again rather than redirecting it.
