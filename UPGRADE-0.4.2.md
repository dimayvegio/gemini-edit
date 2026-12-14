# Gemini Edit v0.4.2 — supported output contract

Update only the VS Code extension. The Chrome extension stays on v0.4.1; the bridge protocol and background worker are unchanged.

Every Ask / Explain prompt, including a follow-up in an existing chat, requires a complete answer using the client's supported Markdown subset. Use headings, paragraphs, lists, standard pipe tables and language-tagged code fences. Do not depend on interactive weather, finance, map or chart widgets, images, Canvas, raw HTML or SVG. Tools may still be used to obtain information, but duplicate relevant widget facts in the Markdown body; mark unavailable data rather than inventing it. The contract is repeated after the user request and file snapshots. Preview prompt shows it before sending.

Multi-file agent still requires its original strict JSON response; selection-edit behavior and security checks are unchanged.

Validation: 62/62 local Node tests passed, including three new prompt-contract tests. No live Gemini test was performed. A prompt cannot guarantee that Gemini will comply or stop the Web UI from automatically inserting widgets. Previously flattened answers are not repaired; ask a new question to test the updated prompt. No changes to the renderer or background handling in this patch.
