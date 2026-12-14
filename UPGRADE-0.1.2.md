# Gemini Edit 0.1.2

Update both packages. Replace the Chrome files in the same unpacked folder and click **Reload** to keep the extension ID and saved pairing. If VS Code already has a numerically newer build of this same extension installed, use `code --install-extension .\gemini-edit-0.1.2.vsix --force` on Windows, then check for `gemini-edit-local.gemini-edit@0.1.2` in `code --list-extensions --show-versions`.

Before updating, finish or cancel pending requests and export local chats you want to keep. The VS Code extension still keeps its chat history in memory. Restarting it does not resume pending sends.

**Open in Gemini** uses your system’s default browser. If that opens a different profile, copy the conversation URL into the paired Chrome profile.

- A blocked prompt does not follow a change to another Google account. Restore the original account to retry the known unsent prompt, or cancel and start a new chat.
- Extension-driven Send is approved once by VS Code immediately before clicking Gemini's Send button. Cancel before this approval prevents the click; after approval, the send may already be in flight. A manual click on the Gemini web page is always under your control.
- Markdown keeps visible text around the source block and ignores hidden answer alternatives. A partial capture waits for the rest rather than finalizing it as an answer. Weather units are shown only when supported by visible values or the selected control.
- Deep Research requires evidence of a completed report. Start the research yourself in Gemini Web; the extension never approves the plan.
