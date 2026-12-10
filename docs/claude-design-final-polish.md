# Finish the Multi-AI desktop interactions

Edit the existing English Multi-AI design. Work on the shared account list, imported chat, project search, and reply-details components. Use the wide Mac light scene at 1370 × 880 and the compact Windows dark scene at 950 × 640. Keep the current system typography, sage selection color, charcoal dark surfaces, and distinct project paths. The developer’s draft and place in the conversation should survive every detour. [Mac scene](https://claude.ai/artifact/FXBAMeDfEjkaQCuKpPCnD8#play-a3fe6581d247) · [Windows scene](https://claude.ai/artifact/FXBAMeDfEjkaQCuKpPCnD8#play-a0b91116cdb2)

## 1. Make both Gemini accounts identifiable in the compact window

In Accounts, the Windows account row currently has about 654 px for 796 px of content. The identity column collapses to zero. The individual refresh and details controls are entirely outside the row’s visible area. Clicking the visible account name leaves the row collapsed. The same controls and email fit in the Mac scene.

Lay out each row according to the available content width, including the space occupied by the sidebar. In compact view put the alias and identity together on the left, with the reading and its unit on the right. Use a second line for connection state, observation time, **Refresh**, and **Details**. Allow a long identity to wrap. Give the reading tabular figures and each action its own hit area. In the wide layout align equivalent fields across rows.

Use both fictional Gemini identities. Preserve **22% remaining** for Gemini B, **37% used · previous organization sample** for Claude, and **CNY 32.50 · prepaid balance** for DeepSeek. Refreshing one row should update that row’s feedback and retain its last valid reading. Show the reading’s original observation time separately from a later refresh attempt.

## 2. Tell the truth about each imported chat

Open **Tidy the Markdown export options**. Its header identifies Gemini CLI, its body says **New chat in Atlas Notes**, and its composer note names Claude Code. **Review date parsing in the importer** repeats that conflict for DeepSeek Harness.

Derive the header and transcript state from the selected chat. An imported Markdown chat can show a short, relevant exchange from Gemini CLI. When only a title is available, use **Only the chat title was imported** and identify the source in one sentence. Reserve **New chat** for a newly created local chat. Identify the next responder beside the composer. A Gemini history can legitimately continue with Codex. Keep the origin and the next responder visually distinct. Label any newly supplied example messages as design fixture data in the handoff.

## 3. Make search behave like a way back to a specific message

Searching for **splitRows** currently returns one message plus three **No matching chat titles** notices. Down and Enter in the search field leave the reader in place. Tab and Enter on the result reach the matching paragraph.

While a query is active, give the sidebar to results. Use one count, highlight the matching text, and include the distinguishing parent path for identically named chats. Start and end excerpts at word boundaries. Down and Up move the active result with focus in the field. Enter opens that result, and a single match can open directly. A message result reveals and focuses its own paragraph. With zero matches, show one **No matches** message and a keyboard-reachable **Clear** action. Clearing restores the project list. Ordinary chat switching restores the saved draft, selection, and reading position.

## 4. Return keyboard users to the control they used

In compact Windows, **Next reply · Gemini B → More details → Close details** currently moves focus to **Details** in the top bar. Keep the originating disclosure open and return focus to **More details** beside the draft. Opening the drawer from the header should still return to the header. Focus **Close details** on entry. Contain Tab and Shift+Tab while the compact drawer is open. The wide inspector stays alongside the chat. Preserve both lines of a draft and its selection on every path.

## Acceptance pass

1. At 950 × 640, distinguish Gemini A and B by email, refresh B, and open B’s details by mouse and by keyboard. Keep both actions and the reading visible without horizontal scrolling. Repeat at 1370 × 880.
2. Visit the Gemini import, the title-only DeepSeek import, and a new local chat in succession. Each shows the appropriate history state and the dispatcher’s actual next responder.
3. Search **splitRows**, open the result by keyboard, then search **orchid-zipper-842** and clear it. Check the focused paragraph, the single empty state, and the restored chat list.
4. Type two lines, select the final word, and open and close Details from each entry point. Check the focused control and retained selection. In the native Windows acceptance record, also check Escape in WebView2.
5. Protect the existing reading and approval paths. Two incoming replies and a refresh should leave the visible sentence in place. Activating the named sidebar approval should put its question, **Allow once**, and **Deny** in view together.

Deliver matched light and dark captures and demonstrate these paths in the runnable scenes. Use fictional identities and sample readings throughout.
