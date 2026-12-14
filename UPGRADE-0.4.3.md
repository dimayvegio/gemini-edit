# Gemini Edit v0.4.3 — automatic Send and full answers

Update both Chrome and VS Code. Reload the Gemini tab and pair again as needed.

- Direct Send in VS Code queues the request and the background worker attempts Send automatically. Known transient pre-click errors (Send not ready or generation blocked) can retry the exact unchanged draft, at most three total attempts across worker restarts. Ambiguous controls, changed drafts and uncertain clicks are not automatically replayed. New localized Send labels and nested-control recognition are supported.
- Read the entire unique presented response container, including Markdown panels, trailing paragraphs and sibling sections, instead of a single inner panel. Exclude thoughts and response controls; preserve Markdown table and code structure.
- Observe response-local generation state. A stable answer with recognized completion controls waits at least 1.5 seconds; unknown completion waits at least 10 seconds and three identical observations. Any content change or active generation resets the observation. These DOM heuristics cannot guarantee the website will never append a late answer.
- Includes v0.4.2 self-contained Markdown output prompt, including data from unsupported Web widgets in tables/text where possible. Model preference, background mode, chat separation and file approval remain unchanged.
- Existing incomplete local replies are not automatically repaired. Check the original Gemini Web answer before sending another question; do not resend uncertain requests blindly.

Validation: 68/68 local Node tests, 12/12 reply DOM fixtures and 19/19 Send-control fixtures passed using Chromium. The adapter integration and packaged JS are syntax checked, but live signed-in Gemini and installed extensions remain unverified. Chrome must be running; the background worker remains subject to MV3 suspension and browser throttling.
