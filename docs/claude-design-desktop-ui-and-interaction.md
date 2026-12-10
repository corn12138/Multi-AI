# Everyday interactions in the Multi-AI desktop workbench

Edit the current Multi-AI Claude Design artifact. Deliver working Mac and Windows scenes in English. A developer should be able to follow their code, send a thought, and understand who is working without stopping to interpret the interface. Keep the warm surfaces, deep green, project tree, and readable code blocks. Start from the published scenes for [mid-task handoff on Mac](https://claude.ai/artifact/FXBAMeDfEjkaQCuKpPCnD8#play-a3fe6581d247), [quota exhausted before sending](https://claude.ai/artifact/FXBAMeDfEjkaQCuKpPCnD8#play-499e07ec7b48), [Windows account verification](https://claude.ai/artifact/FXBAMeDfEjkaQCuKpPCnD8#play-d94bff5c3848), and [the compact Windows window](https://claude.ai/artifact/FXBAMeDfEjkaQCuKpPCnD8#play-a0b91116cdb2).

## Start with the behavior already working

- When Codex A is exhausted before Send, the composer predicts Gemini B, Gemini B replies, and the next composer still names B. When A has 6% left, A can start the task and hand it to B later. Keep these as distinct fixtures with the same project order.
- Both Atlas Notes directories accept typing immediately after New chat. An unsent draft in the working copy survives a visit to the archive, and the archive has its own draft.
- In the Mac chat, the same older paragraph stayed at the same vertical position through a quota refresh and an incoming reply. **1 new reply · Jump to latest** let the reader decide when to move. Preserve the draft and reading position through background events.
- On Windows, returning A's identity for Gemini B produces **Wrong identity**. Retrying as B gives B 22% at 10:00 AM. Refreshing B advances B's reading to 10:31 AM while A stays at 58% at 9:47 AM. Use the same fictional data for the next review.

## 1. Give the completed task a clear ending

In the Mac mid-task scene, follow the CSV fix through permission, handoff, and review. At completion, the handoff card still says **WORKING NOW** above Gemini B. The inspector says **Working now · No one**, the activity says **Done**, and the result says **Ready for review**. Treat the handoff as an event with a time. Treat the current executor as a live state.

| Moment | Visible copy and action |
| --- | --- |
| A is working | Show **Codex A is working** in the live status. Keep **Pause task** with that status. |
| A reaches its limit | Record **Codex A reached its 5-hour limit** and **Gemini B took over at 10:02 AM** once on the timeline. Show the last completed edit and the outstanding check. |
| B finishes | Make **Ready for review** and **Review changes** the result's primary status and action. Keep **2 tests passed** with the result. In the inspector, identify B as the last responder and name the eligible next account. Leave the handoff in the past tense. |

Use one **View handoff details** action for the same event. Make the file paths and test results easy to scan. Preserve the difference between two tests passing and three task acceptance checks being met. Returning from the diff should restore the same chat and reading position.

## 2. Make account freshness legible, especially on failure

Reproduce a specific Windows issue. Start with Gemini A at **58% · 9:47 AM**. Select **Go offline** in the demo, then refresh A. The observed time advances to **10:31 AM** while the workbench displays **Offline**.

- While remote quota is unreachable, keep **Last successful reading · 9:47 AM** next to 58%. In the affected row, show **Refresh unavailable while offline**. If recording a retry is useful, label it **Last attempt · 10:31 AM**. A provider observation, a cached sample, and the time someone clicked Refresh have separate meanings.
- If a local CLI can supply a sample offline, show its source and actual observation time. Move the observation time when the source supplies a newer reading. On reconnect, offer **Retry** in the same row. While it runs, keep the reading visible and coalesce repeated clicks into one attempt.
- While the developer verifies Gemini B, show the unrelated Claude entry as **Previous organization sample · 37% used** with **Yesterday, 6:20 PM** and a compact **Confirm organization** action. Reveal **Atlas Notes Team** and **Personal** on demand. Keep the mismatch and retry inside B's row. Keep **CNY 32.50 balance** readable as currency for DeepSeek Harness.
- Align percentages, units, and observation times by column. Use tabular numerals. Give the row receiving attention the strongest emphasis. A refresh of one account should preserve the other rows' order, focus, and readings.

## 3. Fix the compact keyboard path

In **Windows · 950 × 640 dark · already out**, Enter on **Details** opens the drawer. Focus stays on the trigger. The next Tab goes to **Show 2 earlier messages** behind it. Escape in the shared player returned to the design canvas. Clicking **Close details** closed the drawer and left focus on the document.

Design the compact overlay as a labeled dialog. On open, move focus to **Close details**. Keep Tab and Shift+Tab inside the overlay while it covers the chat. Close and Escape should both restore the exact **Details** trigger. Pressing Enter there should reopen Details. Handle the inner Escape before the player shortcut wherever the host permits. At full desktop width, the persistent inspector stays part of the normal tab order.

Preserve the working multiline path. Shift+Enter inserts a line break. Enter submits the entire draft once. Keep draft text, caret, and scroll position while the drawer is open. Check the sequence with a long filename and two lines of input visible. Use the platform's normal Command or Control labels. Record real IME composition, system focus, and Windows scaling for native verification.

## 4. Make the hierarchy easier on the eyes

Work at **1370 × 880** and **950 × 640** logical pixels. Compare light and dark at the same scale. The current Mac heading is 15 px with 20 px line height. Message text is 15 px with 24 px line height. Send and Details measure 26 px high in the compact frame. The following changes are design starting points derived from those measurements.

| Element | Direction |
| --- | --- |
| Chat title and transcript | Try an 18 px semibold title on a 24 px line. Keep the current 15/24 message rhythm. Let the breadcrumb identify the project and the heading identify the chat. Keep prose within a comfortable column, with long code lines scrolling inside their block. |
| Composer | Put the next account close to Send. Lead with **Next reply · Gemini B**. Move the reason and reset time into a **Why this account?** disclosure. Keep the one-line note about where imported replies are saved for the first continuation. Keep the writing area steady as status changes. |
| Action targets | Try a 32 px activation height for Send and Details while keeping their labels compact. The current project new-chat icon measures 28 × 28 px. Enlarge its hit area within the row, make it visible on keyboard focus, and give the two same-named projects distinct accessible action names. |
| Sidebar | The expanded project now has one selected highlight, but the same CSV chat is still repeated in Recents. Omit that duplicate while its selected row is visible in the tree. When the project collapses, surface the current chat in Recents. Keep the parent path visible for both Atlas Notes directories. |
| Color and feedback | Keep one filled primary action for the current decision. Use a quiet completion marker for finished steps. Distinguish keyboard focus, current selection, waiting, and errors using shape or text as well as color. Keep row heights stable through hover, progress, and refresh. Respect reduced motion. |

Measure text and essential control contrast in both appearances against the project's accessibility targets. Check focus outlines against the actual adjacent surface. [Text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) · [Non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)

## Deliver and prove the revision

Update the editable prototype and its shared components. Show equal-size before-and-after pairs for the completed handoff, offline quota, and compact drawer. Keep test controls outside the product window. Run these actions and record the actual outcome beside each one.

| Reviewer action | Evidence to show |
| --- | --- |
| Send once with A already exhausted, then run the mid-task version | The composer, active account, attributed reply, last responder, and next account agree at every transition. Only one copy of the user message appears. |
| Refresh A while offline, reconnect and retry, then verify B with the wrong and correct identities | The last successful observation remains attributable. An attempt has its own time. B's identity correction affects only B. |
| Type two lines, open Details by keyboard, tab to its last action, close it, reopen, and send | Visible focus follows the whole loop. Both lines arrive as one message. The developer remains in the intended project and chat. |
| Create drafts under both Atlas Notes paths, then collapse and expand the current project | Each draft returns to its own chat. The selected chat has one visible highlight and one useful navigation entry. |
| Read an older paragraph, simulate a refresh and incoming reply, then choose Jump to latest | The same passage remains in place until the explicit jump. The new reply count is announced once. |
| Deny a command or receive an uncertain send result | A denial records the decision in the task. An uncertain send offers **Check previous result** before another attempt. The draft or original message remains recoverable. |

End on a completed task with the next action obvious. Separate what was observed in the hosted prototype from live provider sign-in, real quota retrieval, screen-reader announcements on each OS, and operating-system focus. Record any native or core dependency next to the behavior it affects.
