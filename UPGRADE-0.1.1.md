# Gemini Edit 0.1.1

Update both packages. Replace the Chrome files in the same unpacked folder and click Reload to keep the extension ID and pairing.

- Answers can include both visible widget data and a separate raw Markdown block. The adapter looks for the exact Markdown markers inside the matched Gemini response, ignoring hidden drafts and other conversation turns.
- Recognized forecast strips can show a compact Markdown table. An explicitly selected Celsius or Fahrenheit control, or an unambiguous suffix on the visible values, supplies the unit; if it is not possible to verify the unit from the page, the extension states that rather than inferring it from the numbers. The extension does not convert, refresh, or fact-check Gemini's forecast.
- Interactive data and content not readable from the page are not reproduced. Open the original Gemini response for the interactive widget and any details absent from the local capture.
- The top of the active VS Code conversation now exposes its verified **Open in Gemini** link, even when you have scrolled up. The temporary queue notice clears once that request progresses.

- **Display → Export chat (.md)** saves the current chat to a new Markdown file through VS Code’s Save dialog in a trusted local workspace. It exports visible messages, not selected file snapshots. It never overwrites an existing file.
