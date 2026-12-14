# Gemini Edit v0.4.5

Update both Chrome and VS Code. Reload Chrome extension, refresh the managed Gemini tab, reload VS Code and pair again as needed.

- Ask / Explain follows the current chat and requests complete raw Markdown source with begin/end markers and a sufficiently long outer fence. If the markers are absent, ordinary converted Markdown is accepted. Incomplete or ambiguous source markers are rejected rather than silently truncating the answer. Multi-file Agent still requires strict JSON.
- Model choices are attached to each request (Neon High/Medium/Low, Hydrogen, Auto or Current). Neon High is the default. The bridge refuses delivery by a worker that does not acknowledge an explicitly requested model. Unavailable models are not silently downgraded.
- Auto-scroll on Send and while pinned to the latest message. Preserve position when reading older messages. Jump to latest, Copy link, explicit HTTP/HTTPS navigation, fit-width tables, optional wide tables and code wrapping, Rendered/Markdown display preferences.
- Delete chat removes the local session. Clear messages removes its local turns and drafts and assigns a new session ID with no Gemini conversation URL, preserving the chat title. The next request starts a fresh context. Individual message deletion affects only local history. No action deletes Google Gemini Web history or undoes applied changes.
- Transcripts remain in memory; no persistence across VS Code restarts. Display preferences alone may be saved. Previously flattened or incomplete replies are not repaired automatically.

Validation: local core suite 81/81, model DOM fixtures 13/13, Markdown DOM fixtures 15/15 before the final clear-context wiring; the clear-context regression was included in the 81 core tests. Packaged source and JS syntax are checked separately. Live signed-in Gemini / installed extension end-to-end behavior is not verified.
