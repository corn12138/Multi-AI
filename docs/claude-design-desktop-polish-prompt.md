# Multi-AI desktop polish pass

Refine the existing Multi-AI desktop prototype in place for macOS and Windows 11. The developer should be able to open yesterday's project, type a follow-up, and tell which account will answer before pressing Send. Keep the warm light theme, deep green selection, dark appearance, readable code blocks, and project-first navigation. Use English for all copy, fixtures, accessibility labels, and delivery notes. Start with the existing editable scenes. [Mac chat](https://claude.ai/artifact/FXBAMeDfEjkaQCuKpPCnD8#play-a3fe6581d247) · [Windows account verification](https://claude.ai/artifact/FXBAMeDfEjkaQCuKpPCnD8#play-d94bff5c3848)

## Fix the account promise first

Reproduce the issue in **Mac · continue a chat**. Create a new chat under Atlas Notes, type a short question, and send it. In the reviewed version, Gemini B replies and the transcript explains that Codex A is out of quota. The composer still says “Message Codex A…” and the inspector still says “Codex A (next)”. On the imported CSV chat, the first-turn note also names Codex A while the adjacent order shows its 5-hour window at 0%. The developer has to guess which surface to trust.

Give the project order, the account doing the work, and the predicted next account distinct meanings. Keep the configured order stable. Drive the composer, message attribution, task header, and inspector from the same turn state. Create two reproducible versions of the CSV scenario.

| Situation | What the developer should see |
| --- | --- |
| Codex A is already confirmed exhausted before Send | The order still lists A first. Its row says “5-hour limit reached”. The composer says “Next reply · Gemini B”. Opening the reason shows A's exhausted 5-hour window and its separate 7-day reading of 68% remaining. Sending once creates one user message and attributes the reply to B. |
| Codex A starts with capacity and reaches the limit mid-task | First show A working. At the handoff, show “Gemini B is continuing” with the reason and the last completed step. Let the developer expand the existing file and test evidence. Keep the same task and transcript. After completion, show B as the last responder. Derive the next label from current availability. |
| Availability or the previous result is uncertain | Show “Checking account availability…” or “Checking the previous result…”, as appropriate. Keep the draft. Resolve the previous send before offering another attempt. A transient wait keeps its current account. |

Keep the handoff compact enough to read in the transcript. For the CSV example, show the specific edit to `src/import/csv.ts` and whether the blank-line test is still pending or has passed. Put the full timeline behind **View handoff**. Only show a reset time when the quota source supplies it.

## Make continuing a chat feel lighter

- Give the imported history one durable source label, such as **Imported from Claude Code**. At the first continuation, show **New replies are saved in Multi-AI** beside the composer. Put the explanation of what context is passed behind a detail control. Keep the existing **Continued in Multi-AI** divider once the user sends.
- The selected CSV chat currently has a highlighted row under both **Projects** and **Recent chats**. Show one active row. When the expanded project already shows the current chat, use that space in Recents for another chat. When the project is collapsed, keep the current chat reachable from Recents. Preserve the parent path for the two Atlas Notes folders.
- At the default 1370 × 880 logical pixels, give the chat title one prominent location and the transcript the widest column. Use the inspector for supporting detail. Keep the keyboard focus and draft when the account reading refreshes. Place **Send** and the next account together. While the reader is further up, retain the visible passage and offer **Jump to latest** when a reply arrives.
- In the **950 × 640 dark, keyboard** Windows scene, keep the existing **Details** drawer. Check the actual logical-size frame with a multiline draft, a long filename, and a handoff. The composer, Send, and the action needed to continue must stay reachable. Opening and dismissing Details should return focus to its trigger. Use the existing Mac and Windows window controls and shortcut labels.

## Keep the account readings trustworthy

The Windows verification scene already handles the important identity mistake. Returning Gemini A's identity to B shows **Wrong identity**. Retrying with B shows **22% remaining at 10:00 AM**. A stays at **58% remaining at 9:47 AM**. Keep those exact sample values and the independent retry behavior.

Lead each row with the account identity, followed by what the reading measures and when it was observed. Align readings and timestamps. Put **Observed** in the column heading. Show **Last successful reading** in a row when a refresh fails. Keep Gemini B's identity error and recovery action inside B's row.

While verifying Gemini B, keep the unrelated Claude Desktop prompt compact. Group **37% used**, **Yesterday, 6:20 PM**, and **Confirm organization** under **Previous organization sample**. Reveal the organization choices when the developer asks to confirm. For DeepSeek Harness, keep **CNY 32.50** visibly labeled **Balance**.

## Show the revision working

Deliver the revised clickable scenes and a short before-and-after comparison for the conflicting executor labels and the duplicated chat selection. Keep the demo controls outside the product window. Run these steps in the revised prototype and record the result of each.

| Reviewer action | Pass condition |
| --- | --- |
| Create a chat under each of the two Atlas Notes directories and type immediately | Input lands in the new composer and the path identifies the right project. Returning to the first chat restores its draft. |
| Continue the imported CSV chat with A already exhausted, then run the separate mid-task exhaustion scene | The announced executor matches the actual reply. Every transition has one owner, one visible reason, and one copy of the user's message. |
| Use A's identity for Gemini B, retry with B, then refresh B | B shows the mismatch and its recovery. A keeps its identity, percentage, and original observation time throughout. |
| On the compact Windows scene, open Details by keyboard, dismiss it, then send a multiline draft | Focus is visible on return. The draft, Send, and the handoff action remain reachable without resizing. |
| Read an older passage while a reply and a quota refresh arrive | The same paragraph remains in view until the reader chooses to jump. |

Record each observation against its scene and platform. Mark real provider sign-in, live quotas, operating-system focus, input methods, and Windows display scaling as requiring native verification. Finish on the working chat so the reviewer can try the next turn immediately.
