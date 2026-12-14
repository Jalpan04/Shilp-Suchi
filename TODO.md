# Shilp Suchi & Shilp Sawal — Future TODO List

1. **Fix macOS Dock / Taskbar Chrome Bug**
   - Clicking the app icon in the macOS Dock/taskbar should focus the existing native app window instead of opening a new Google Chrome tab/window.
   - Verify `pywebview` (`WKWebView`) single-instance behavior on macOS builds.

2. **Chat UI — Distinct User Chat Bubbles**
   - Keep the user's messages clearly styled inside a right-aligned bubble so users can immediately distinguish their own messages from Shilp Sawal's responses.

3. **NBC Definitions & Whole-Book Retrieval**
   - When a user asks a definition question (e.g., *"What is a ramp?"*), return the actual NBC definition rather than only an unrelated operational clause.
   - Ensure retrieval uses the whole NBC 2026 book (definitions, general clauses, tables, and cross-references) instead of being overly dependent on a single clause match.

4. **Handle Complex / Multi-Part Questions**
   - When a user asks complicated or multi-condition questions, improve query decomposition and multi-step retrieval so the assistant does not get confused or fail to answer.
