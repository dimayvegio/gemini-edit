# Gemini Edit v0.4.1 — stability and rich answers

Update both extensions together, reload VS Code, reload the unpacked Chrome extension, and refresh the managed Gemini tab. Pair again when VS Code requests a new pairing code. This is a development build, not a Chrome Web Store or Marketplace release.

## Multi-chat

- Preserve per-chat drafts, selected context and prompt previews in memory. Switching chats no longer requires discarding the other chat's preview.
- Retain exact conversation routes, including account-scoped Gemini paths. One managed tab is reused; jobs remain serialized.
- Bind each verified Gemini conversation to one local session, independently of the bounded bridge job history. Reject cross-chat reuse and changed context.
- The existing session-only history limit remains; no persistent transcript or new disk storage has been introduced.

## Background

- VS Code displays the age of an authenticated background poll separately from side-panel connectivity. A recent heartbeat confirms the worker reached the bridge, not that Google completed a generation.
- Keep Chrome running and signed in. Pair once, close the side panel, and let the extension manage its inactive Gemini tab. A sleeping tab is reloaded in place when possible; the worker requests that Chrome not automatically discard its owned tab.
- Avoid repeatedly opening tabs when the managed tab is at sign-in or off Gemini. Open the existing tab and sign in or return to Gemini if needed.
- Known interrupted/unsent jobs can expose Retry unsent in VS Code. Exact draft and route verification is required. A claimed/sent/uncertain delivery is never blindly replayed. A draft manually changed by the user is not overwritten.
- Chrome MV3 suspension and website throttling can still delay polling; alarms are the fallback. It cannot run when Chrome is fully closed. No account rotation or private API is used.

## Rich answers

Read native HTML, custom Gemini and ARIA/CSS table structures and code blocks, preserve paragraphs and headings, and render safely in VS Code. Tables have scroll and Markdown/TSV copy controls (spreadsheet formula-like cells are escaped in TSV). Code supports syntax highlighting for common languages, including SystemVerilog and Python, Copy and Wrap. Raw Markdown view remains available. Formatting already lost in prior stored responses cannot be reconstructed reliably; send a new question to test the updated capture path. This is a safe Markdown subset, not complete CommonMark/LaTeX rendering.

## Validation and limitations

The local core Node suite passed 59/59 tests, including added cases for per-chat preview restoration, account-scoped A/B/A navigation, URL isolation after eviction, worker recovery, discarded tabs, sign-in redirects, safe retries and authenticated heartbeat. Chromium DOM fixtures passed 11/11 formatting tests. The new adapter ping integration is syntax checked. A real MV3 browser test could not initialize its service worker in the preparation environment, and the signed-in live Gemini/installed VS Code end-to-end test has not been completed. Treat this build as a candidate and verify the following:

1. Pair, close Side Panel, and select a different browser tab. Check Background active in VS Code.
2. Send a harmless chat A question, create B and send a different question, then return to A and ask a follow-up. Verify both response contexts and that only one managed Gemini tab exists.
3. Ask for a Markdown table and SystemVerilog code. Verify rendered rows, Copy TSV and Wrap.
4. If a request fails, inspect its displayed status; retry only when offered. Never resend an uncertain delivery without checking its original Gemini conversation.
