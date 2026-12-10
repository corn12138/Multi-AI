# Make the Multi-AI workbench comfortable for daily use

Edit the existing English-language Multi-AI desktop design in place. A developer is halfway through fixing a CSV importer. They switch between chats, read a long code explanation, approve a test, and let another account finish the work. Design that ordinary session for macOS and Windows. The developer should be able to answer three questions at a glance. Where was I? Who will answer? Does anything need me?

Use the existing warm light surfaces, charcoal dark appearance, deep-green action color, system fonts, and platform window controls. Keep the chat title at 18/24 and the message body at 15/24 logical pixels as a starting point. Give the transcript the most space. Use spacing and alignment before adding borders, colored labels, or explanatory copy. Use the same fictional projects, accounts, and sample task throughout. [Mac handoff scene](https://claude.ai/artifact/FXBAMeDfEjkaQCuKpPCnD8#play-a3fe6581d247) · [Compact Windows scene](https://claude.ai/artifact/FXBAMeDfEjkaQCuKpPCnD8#play-a0b91116cdb2)

## Return to the right conversation

In the current sidebar, the selected title is clipped while the provider mark and timestamp remain visible. Give titles first claim on row width. Let the selected title use a second line when it needs one. A chat with unsent text can use the existing timestamp slot for the word **Draft**. Show the distinguishing parent path for both Atlas Notes directories. Keep one selection marker and keep rows still during background sync.

Opening a new chat should put the caret in the editor immediately. Returning to a chat should restore its draft, selection, and reading position. If the user reopened it from a message search result, take them to that message. On a wide window, offer **Details** from the chat header and remember an explicit choice to pin the panel. With Details closed, center the reading column and keep long code lines independently scrollable. In the compact window use the existing drawer.

## Keep messages, routing, and the draft from covering each other

- In the Mac scene, **1 new reply · Jump to latest** covers the sentence explaining where imported replies are saved. Put the new-reply control at the end of the transcript viewport, in its own space above the composer. Keep the one-time import note with the composer. Reserve the space while the reader is in history so an incoming reply moves neither the visible paragraph nor the draft. Accumulate replies in that one control. An explicit jump clears the count.
- In the 950 × 640 Windows scene, **Why?** opens an explanation over the words already typed. Combine that action and the adjacent account badge into one keyboard-operable **Next reply · Gemini B** disclosure. Keep the full account name visible. Open the explanation in a separate layout row below the controls or in the existing Details panel. At compact height, allow an extra line before truncating an action. The draft, its caret, and Send stay visible throughout.
- Show one short reason on demand. For example, “Codex A reached its 5-hour limit until 11:40 AM. Gemini B is next in this project.” Put the verified identity, quota source, observation time, and other windows one level deeper. When Codex A is already exhausted before Send, predict Gemini B immediately. When A starts and reaches its limit later, record the handoff at that moment.

## Interrupt once when a decision is needed

The current permission screen simultaneously shows **Working**, **Waiting for you**, two **Pause task** buttons, and a clipped composer hint. Use one status for the current task. While it is blocked, replace the running indicator with **Waiting for your approval**. Place the decision in the transcript under a direct question such as **Allow Codex A to run the CSV tests?** Show the project, exact command, and what it will change. Keep **Allow once** and **Deny** together.

When the card is offscreen, offer one quiet **View request** action that takes the user to it. When the user is in another chat, a single sidebar entry can take them back. Keep their current chat, caret, and reading position until they choose to move. An incoming request must never turn an Enter meant for the editor into approval. An explicit denial leaves a visible outcome and a usable composer. Repeated activation records one decision.

## Make the automatic handoff small and the result easy to review

In the completed Mac scene, a transfer card, an activity card, and a result card all precede the next message. Two **Review changes** controls are visible. Give the transcript one historical line, **10:02 AM · Gemini B took over from Codex A**. Expand it on request to show why A stopped, the saved edit, and the two checks still open at handoff. Keep the activity log available there. A successful automatic handoff needs no modal, notification sound, or focus change.

Let the result lead with what changed in the user's project. For this fixture, use **Blank CSV rows are skipped. Error messages keep their original row numbers.** Follow with **2 files changed · 2 tests passed** and one primary **Review changes** action. Put the individual test names, the three acceptance checks, and the diff inside review. **Back to chat** restores the same passage and returns focus to the trigger. While the active chat already shows this result, keep the sidebar steady. For a background chat, a quiet **Ready for review** marker in its existing row is enough.

## Show the revision working

Update the shared components and the existing Mac and Windows scenes. Capture the same content before and after at 1370 × 880 in light appearance and 950 × 640 in dark appearance. Frame product content separately from the prototype controls. Keep status text and keyboard focus legible in both appearances. Use the following actions to decide whether the revision is ready.

| Reviewer action | Passing result |
| --- | --- |
| Leave different drafts in the two Atlas Notes projects, switch chats, then return | The project path, draft text, caret, and reading anchor belong to the chat the user chose. Starting a new chat accepts typing immediately. |
| Expand terminal output, read partway back, then inject two replies and a background refresh | The same sentence stays at the same vertical offset. One control counts two new replies. The control and the import note are both fully readable. |
| Type two lines in the compact composer and open the next-account explanation with the keyboard | The account name, both draft lines, and Send remain visible. Closing returns focus to the trigger. Shift+Enter inserts a line. Enter on the editor sends once. |
| Trigger a permission while reading elsewhere. Visit the request and exercise each choice in separate runs | Focus stays with the reader until they navigate. The command and its effect are visible before the choice. The displayed status agrees with the task. |
| Complete the mid-task handoff, expand the historical event, open the diff, and return | One user message, one handoff event, one primary review action. Returning restores the result and the reading position. |

Label observations from the hosted prototype as such. Carry the existing Windows WebView2 Escape check into the native acceptance record, with focus returning to Details and the draft preserved. Record real IME composition, OS scaling, and live provider quota separately. Keep the user-facing prototype in English.
