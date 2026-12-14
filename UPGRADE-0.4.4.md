# Gemini Edit Chrome v0.4.4

Update the Chrome extension only. VS Code v0.4.3 remains compatible.

When the extension must create a Gemini tab, it now selects that tab rather than leaving the user on New Tab. Existing tabs continue to work in the background when their model picker works. If verifying Neon High fails with a model-readiness error or page timeout on an inactive Gemini tab, the worker checks the original route and configuration, activates that exact tab and attempts verification once more before any Send claim. It does not forcibly focus a minimized Chrome window, downgrade the model, switch accounts or resend an uncertain delivery. If verification still fails, use Retry unsent after resolving the problem, or explicitly choose Use current Gemini model.

Model discovery waits longer for the controls, recognizes the localized 'Phân tích sâu hơn 4 Neon' row, and checks the visible model name instead of trusting an obsolete option ID. A uniquely identified model-labelled menu near the composer can serve as a fallback. Ambiguous controls remain blocked.

Validation: 71/71 local core Node tests and 10/10 Chromium model-picker fixtures passed. Live signed-in Gemini and installed MV3 integration have not been tested. No new permissions, bridge protocol changes, or VS Code changes. The previous Markdown contract and completion behavior remain unchanged.
