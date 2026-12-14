# Chrome hotfix 0.3.1

Compatible with Gemini Edit VS Code 0.3.0. Only the Chrome extension needs updating.

- Recognize visible, uniquely identified Send controls via known classes, test IDs, localized accessible labels, tooltips and composer-scoped icons.
- Do not click ambiguous, disabled, unrelated, hidden or generation-stop controls. No generic Enter/submit fallback.
- Wait up to 8 seconds for an enabled control; the client uses a separate 12-second submit timeout and sends a deadline so an expired operation cannot click later. Notify a controlled composer of the existing input once without changing the text.
- Preserve exact draft verification and acknowledge a manually posted request marker without another click. Uncertain clicks are never retried automatically.
- Seventeen new browser fixture tests passed in Chromium against the exact send-controls module. Live Gemini UI/account behavior remains unverified.

Reload the Chrome extension from the new extracted folder and refresh the Gemini tab to load the new content scripts. Re-pair if necessary. If sending still fails, inspect whether the draft is complete and use the error detail to identify whether Send was absent, disabled or ambiguous. Do not resend a request already present in the conversation.
