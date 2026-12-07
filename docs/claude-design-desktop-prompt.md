# Claude Design brief for the Multi-AI desktop workbench

Design an editable desktop app for macOS and Windows 11. Deliver the screens, reusable components, and a clickable prototype that an engineer can implement. Use English throughout, including interface copy, sample chats, tooltips, accessibility labels, and handoff notes.

## 1. Design for the developer at the keyboard

The developer works on local projects using two Codex accounts, one Claude account, two Gemini accounts, and one DeepSeek Harness account. A single project can have a different part of its history in each tool. In the morning, the developer wants to find yesterday's chat and send the thought they just had. Later, they might be reading code when the account running a task reaches its limit. At that moment, they need to know where the work stopped, which account will continue, and whether they need to do anything.

Use these six moments to judge how the workbench feels over a full day.

| What the developer does | How the window should respond | How to judge it |
| --- | --- | --- |
| Returns to yesterday's project | Make the current project, selected chat, and place to type easy to identify. | From an expanded project in the sidebar, one click on a previous chat is enough to read it and start typing. |
| Selects **New chat** beside a project | Create the chat under that project and focus the composer. | The developer can type immediately. With a Chinese Pinyin input method active, the first Enter confirms a candidate. A subsequent Enter sends the message. |
| Reads older messages as a new reply arrives or a background refresh finishes | Preserve the visible paragraph, selection, and draft. | In a long chat, the reader stays on the same passage until they choose to jump to the latest message. |
| Looks at two Gemini accounts | Show which identity, connection state, and quota reading belong together. | After signing in to B and refreshing it, the developer can still inspect A's identity, reading, and timestamp independently. |
| Runs out of quota during a task | Show the outgoing account, the account taking over, and the point where work resumes on one timeline. | At a glance, the developer can answer “Who's working now?”, “Why did the account change?”, and “Do I need to act?” |
| Encounters a failed sign-in, a lost connection, or an uncertain outcome | Explain the problem beside the affected action and give one concrete next step. | After recovery, the developer is in the same project and chat, the draft is recoverable, and the same message appears only once. |

Give projects and chats the most prominent space, followed by work in progress and account maintenance. Keep the familiar Codex sequence of opening a local project, creating a chat under it, and returning to it from the sidebar. Give Multi-AI its own typography, icons, and handoff timeline. Design the window a developer sees after a week of work first. Then design the empty window for a first launch.

## 2. Product behavior and engineering constraints

- Multi-AI runs locally. React and TypeScript render the interface. Tauri and Rust provide the window, tray, system notifications, and folder picker. Go and SQLite manage accounts, quotas, projects, chats, tasks, and handoffs. Both platforms share the same data model. The default window is 1370 × 880 logical pixels. The minimum is 950 × 640.
- A project corresponds to a local directory. Opening it discovers matching chats from Codex, Claude Code or Claude Desktop Code, Gemini CLI or Antigravity, and DeepSeek Harness. Directories can share a name at different paths. Reopening the same directory returns to the same project. Repeated syncs keep each chat listed once.
- Imports contain user-visible messages from the user and assistant. When someone first continues an imported chat, the project's selected account receives recent context from that chat. New replies are saved in the workbench chat. Show the original source of the history and the account handling the current turn. Existing project records can be consulted as needed. Context length, cost, and execution results depend on what the service actually provides.
- Each account has its own identity, sign-in environment, quota source, and last observation time. After returning from the provider's official sign-in, the workbench still needs to verify the identity. A subscription percentage, a balance in a particular currency, a past desktop usage sample, and an unknown quota each mean something different. Sign-in and verification actions must target the account the developer selected.
- Each project has a configurable handoff order with one selected account per provider. Confirmed quota exhaustion triggers a handoff in that order. Temporary congestion triggers a wait and retry. An uncertain outcome requires checking the previous result before another attempt. Claude Desktop includes manual confirmation, sending, and reporting the result back. The metered DeepSeek API requires explicit opt-in for the project and occupies the final position in its handoff order.
- A development task includes its goal, acceptance criteria, user-visible execution records, and file changes measured from the start of the task. One task at a time can write to a given working tree. Closing the main window lets tasks continue in the background. Quitting the workbench stops the executors and saves state.
- Starting with 0.3.1, the workbench checks GitHub for a stable update at startup and every six hours. A manual check is also available. Installation requires user confirmation, a valid package signature, and an idle executor. A running task must finish or be paused before installation and restart. Users on 0.3.0 install their first update manually.

Use the public release to understand existing behavior. Base design decisions on the developer's goals above. Document any proposed capability that needs new backend support on the engineering handoff page. [Multi-AI 0.3.1 source](https://github.com/corn12138/Multi-AI/tree/v0.3.1)

## 3. Use one dataset throughout the prototype

Use the following fictional project, accounts, and task across all screens so reviewers can follow the same work before and after each transition.

| Item | Content and state |
| --- | --- |
| Current project | **Atlas Notes**. Use `~/Projects/atlas-notes` on macOS and `D:\Projects\atlas-notes` on Windows. Add a second directory ending in `Archive/atlas-notes`. Show enough of the parent path to tell them apart. |
| Current chat | **Fix blank lines in CSV imports**. The original chat came from Claude Code. The latest user message says “Cover two consecutive blank lines as well.” The project's first-choice executor is Codex A. |
| Chat list | Mix chats created in the workbench with imported Codex, Claude, Gemini, and DeepSeek chats. Include a pinned chat, an archived chat, a title long enough to truncate, and enough history to scroll. Include a long mixed-script title in the typography test. |
| Codex A and B | A uses `dev-a@example.invalid`. Its 5-hour window has 0% remaining and its 7-day window has 68% remaining. B has its own identity and readings. The developer can inspect B on the accounts page and manually select it for a project. |
| Gemini A and B | A uses `atlas-a@example.invalid`. Its last reading was 58% remaining. B starts in **Awaiting verification**. Its independent sign-in resolves to `atlas-b@example.invalid`, with 22% remaining for the same model group. Preserve A's observation time. |
| Claude | Claude Desktop is available. Its most recent organization usage sample is from yesterday at 6:20 PM. Include a state where the developer must identify which organization owns the sample before viewing that source. |
| DeepSeek | The local Harness shows a balance of CNY 32.50. Also show the DeepSeek API connection option in account settings. Once a key is saved, display **Configured** in the key field. |
| Project handoff order | Codex A → Gemini B → DeepSeek Harness. Show B completing sign-in before A runs out of quota and hands the task to B. |
| Review evidence | Changed files are `src/import/csv.ts` and `tests/import-empty.test.ts`. The visible result reads “Added tests for a single blank line and consecutive blank lines. Both passed.” Include a second branch where a tool started and its outcome still needs verification. |

Use reserved example email domains, project-relative file paths, sample amounts, and fixed demo times. Simulate operating-system dialogs, OAuth, paid calls, sending to a provider client, disk writes, and restarts with prototype states.

## 4. Design the everyday workflows

### 1. The workbench and local projects

Put projects and recent chats within easy reach. The icon, name, and selected state should tell the developer which project is open. A disclosure arrow expands the project, its name opens the project page, and the compose button next to it creates a chat. Give selection, keyboard focus, and hover distinct treatments. Keep the recognizable part of a long project name visible and make the full name available by keyboard and pointer.

On first launch, give the developer one primary action, **Open project folder**. After folder selection, show the project and a next step immediately while history appears in the background. Show what happens when the developer cancels the picker, can access only some history sources, finds no history, reopens the same directory, or opens a different directory with the same name. An empty sync result should still offer **New chat**. Once projects exist, use **Recent chats** and **Needs your attention** to help the developer resume work. Show a count when it helps them decide what to open.

### 2. Project chats and history

The project page supports searching its chats, identifying their sources, viewing archived chats, syncing history, and creating a chat. Demonstrate a search for “Gemini,” renaming a chat while keeping it selected, and finding and restoring an archived chat. When removing a project, explain what happens to its sidebar entry and its files on disk. If work is still in progress, link to the task that needs attention.

Design the reading area for long-form English replies. Include prose, code, a long file path, and multiline terminal output. Use line length, spacing, and weight to distinguish speakers and turns. Show a provider mark where it helps identify the source. Loading older messages above the viewport must preserve the reader's place. Let the reader expand approval details, tool records, and long output.

Keep the composer attached to its chat. Show how the input, primary control, and next action change while a message is submitting, after it is sent, while an executor is running or awaiting approval, when the delivery outcome is unknown, and when the chat is archived. Switching between two projects preserves each draft. On the first continuation of an imported chat, explain in one nearby sentence where the new replies will be saved. A double-click on **Send** or repeated presses of Enter produce one visible turn. Offer **Restore chat to continue** for an archived chat.

### 3. Handoffs, permissions, and task review

Use the CSV task for the entire timeline. Codex A edits the parser and reaches its 5-hour limit. Gemini B receives the goal, changed files, and outstanding checks, then adds the tests. The handoff entry shows the reason, time, outgoing and incoming accounts, and a **View handoff details** action. Make it easy to distinguish an automatic handoff, a task waiting for quota, and a task waiting for the developer.

Project settings let the developer reorder the handoff sequence using a mouse, trackpad, or keyboard. When selecting a metered API, show the billing model next to the opt-in action. When selecting Claude Desktop, show each step from opening the official client and confirming the send to returning to the workbench and entering the result.

A permission request identifies the project, requesting executor, proposed action, and affected resource. Offer **Allow once** and **Deny**. For an interrupted tool call, show the last visible result before asking the developer to record what they verified. On the review page, connect the goal and acceptance criteria to the test results and file changes. Make long diffs scrollable. Identify added and removed lines with signs and text. Show what happens after **Accept delivery** and **Request changes**.

### 4. Accounts and quotas

Design for six accounts in daily use. Choose a compact list, grouped layout, or cards based on how easily the developer can compare identities and time windows. Explain the choice briefly in the handoff. A scan across one entry should reveal the account name, identity hint, connection state, most useful reading, and observation time. Its expanded view shows additional quota windows, reset times, currency, source, sign-in environment, and executor.

Demonstrate adding an account, opening B's independent provider sign-in, waiting for its return, verifying B, receiving A's identity by mistake, handling a failed refresh, retrying, renaming, and removing an account. Keep recovery for an identity mismatch attached to B. An account can be signed in while its first quota reading is pending. Show both facts. Use **No reading yet** for an unknown quota and **Last reading** with a timestamp for a cached value. Display balances with their currency. Label percentages as **remaining** or **used**. Keep the last valid reading visible during a background refresh.

### 5. Window behavior, the tray, and software updates

Close the window while a task is running and show how the developer returns to the same chat from the macOS menu bar or Windows system tray. Place **Close window**, **Pause task**, and **Quit workbench** where users of each platform expect them. Opening a notification should lead to the related project or task. Record any engineering dependency for this behavior in the handoff.

Keep **Check for updates** easy to find while leaving room to read and write when a release becomes available. Show checking, up to date, update available, downloading, installation deferred by a running task, signature verification failure with a retry action, and returning to work after restart. Use indeterminate progress when the total download size is unknown. Preserve the draft and project context. Enter installation only after the user selects **Install and restart**. Demonstrate the upgrade from `0.3.1-beta.1` to `0.3.1`.

## 5. Make each platform feel at home

| Decision | macOS | Windows 11 |
| --- | --- | --- |
| Window frame | Leave space for the native controls at the upper left. Distinguish active and inactive windows. Keep search, breadcrumbs, and the new-chat button outside draggable areas. | Leave space at the upper right for minimize, maximize, and close. Support the system menu, Snap Layouts, and resizing. Keep title-bar controls and drag targets distinct. |
| Opening projects | Show the result of returning from the system folder picker. Use paths and breadcrumbs familiar from Finder. | Show the result of returning from the Windows folder picker. Make long drive-letter paths inspectable and copyable. Check the layout at 125% and 150% display scaling. |
| Keyboard and pointer | Use `⌘O` to open a project and `⌘N` to create a chat in the current project. Use Mac shortcut symbols in menus and support Control-click and trackpad context menus. | Use `Ctrl+O` and `Ctrl+N` for the same actions. Define arrow-key, Tab, and Shift+Tab navigation through trees and menus. Show visible keyboard focus and right-click menus. |
| Typography | Use the system font with PingFang as a fallback for Chinese user content. Check light and dark appearances and Reduce Motion. | Use Segoe UI with the system fallback for Chinese user content. Check high contrast, enlarged text, and mixed-script rendering. |
| Background work and return | **Open workbench** in the menu bar restores the previous location. Closing a dialog returns focus to its trigger. | Restore the main window from the tray with predictable input focus. Support Esc in dialogs and a separate confirmation for destructive actions. |

On each platform, build an interactive scene for continuing a chat in an open project and another for verifying an account. Express platform conventions through window controls, system entry points, shortcut hints, and feedback. Use consistent product terminology, account semantics, and task states across both. [Apple's macOS design guidance](https://developer.apple.com/design/human-interface-guidelines/designing-for-macos) · [Microsoft's keyboard interaction guidance](https://learn.microsoft.com/en-us/windows/apps/develop/input/keyboard-interactions)

## 6. Visual design and interaction details

- Build on Multi-AI's deep green and warm neutrals. Create a light appearance suitable for all-day reading and a corresponding dark appearance. Give evidence, code, and quota readings visual priority. Reserve the brand color for the current selection and key actions. Give success, waiting, attention required, and failure distinct shapes or text cues.
- Establish the layout at the default window size. Give long replies a comfortable maximum reading width. Let code and diffs scroll horizontally within their own regions. At 950 × 640, keep the latest message, composer, and primary action reachable. Move secondary inspectors into a drawer. Show details alongside the main content when space permits. Provide actual frames for the default, minimum, and widescreen sizes.
- Specify font families, sizes, line heights, reading width, spacing, corner radii, borders, focus rings, icon sizes, and hit areas. Give English paragraphs enough line spacing for extended reading. Align quota figures so they are easy to compare across rows. Keep timestamps legible in both appearances. Use a system monospace fallback for code.
- Organize dense lists through alignment, grouping, and subtle separators. Label common actions with precise verbs. Give icon buttons accessible names, tooltips, and keyboard access. Use **Add account** and **Open project folder** where each action applies. Use transient feedback for brief confirmations. Keep issues that need action visible at their source.
- Acknowledge a submission immediately. Background sync preserves keyboard focus and keeps existing content readable. Completing or dismissing a dialog returns focus to a predictable place. Demonstrate an incoming message while scrolling, rapid switching between projects, and going offline and recovering. Use motion to explain changes in position or state, and provide a reduced-motion treatment.
- Provide a keyboard-only review path and accessible names for screen readers. Meet WCAG AA contrast targets of at least 4.5:1 for normal text and 3:1 for large text. Non-text boundaries needed to identify a control or state must reach at least 3:1. Test denying a permission request using spoken control names and result announcements alone. [W3C text contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) · [W3C non-text contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)

## 7. Make the prototype testable

Provide a separate demo entry point where reviewers can start each scenario and reset the sample data. Keep the product screens limited to controls the developer would encounter in daily use. Walk through the clickable paths yourself and record the observed results. Flag system window behavior, real input methods, OAuth, notifications, disk writes, and installer behavior for verification in the native desktop apps.

| Scenario | Reviewer action | Pass condition |
| --- | --- | --- |
| Import and reopen | Cancel the folder picker, open Atlas Notes, sync twice, then open the same-named directory under Archive. | Canceling allows work to continue. Each directory appears once, and the reviewer can distinguish its path and chats. |
| Create a chat by keyboard | Use the platform shortcut to create a chat. Compose with a Chinese input method, insert a line break, send, and switch between two projects. | One chat appears in the intended project. Confirming an input candidate and sending are distinct actions. Each project retains its draft. |
| Continue imported history | Search for a Claude chat, open the CSV discussion, and send a follow-up. | The reviewer can identify the history source and the account handling this turn. One user message and one continuation appear. |
| Read a long chat | Scroll back through older messages, then simulate an incoming reply and a background refresh. | The visible passage stays in place. The reviewer can choose to jump to the latest reply. |
| Keep accounts isolated | Sign in to Gemini B. Return A's identity on the first attempt and B's on the next. | The reviewer can recover from the mismatch and identify each account's identity, quota reading, and observation time. |
| Trigger an automatic handoff | Exhaust Codex A's quota, open the handoff details, and inspect Gemini B's test result. | The same task contains the reason for the handoff, changed files, outstanding work, and evidence for review. |
| Handle work that needs a person | Deny a tool request, reconcile an uncertain result, and report a result back from Claude Desktop. | Each state offers an appropriate action. Each action brings the reviewer back to the original task, with the outcome recorded in its timeline. |
| Read quota and retry | Show a stale desktop sample, an unknown quota, a CNY balance, and a failed refresh followed by recovery. | The meaning and age of each reading are clear. Feedback appears in context, and a refresh preserves valid readings. |
| Return from the tray and update | Close the window during a task, restore it from the tray, check for updates, and try to install. Pause the task and install again. | The same project reopens with its running state visible. Installation requires an explicit action. After restart, the developer can resume their work. |
| Work in a narrow window using the keyboard | At the minimum window size, with Windows scaling at 150% and dark appearance enabled, create a chat, send, and dismiss a dialog using only the keyboard. | Primary actions remain reachable and focus stays visible. The composer, window controls, and dialog buttons are all usable. |

## 8. Deliverables

1. **An editable design file for both platforms.** Its opening page has two entry points, **Continue on Mac** and **Continue on Windows**. Each opens directly into the working project.
2. **A runnable interactive prototype.** Cover every scenario in the table. Give reviewers a direct starting point for each path, and identify sample data and simulated system feedback.
3. **A shared component and design-variable page.** Include the navigation tree, chat rows, message blocks, composer, account rows, quota windows, handoff timeline, permission requests, file diffs, dialogs, and tray menus. For each interactive component, document the applicable default, hover, keyboard focus, pressed, selected, disabled, waiting, and failure states.
4. **An engineering handoff page.** Identify the layouts React should render, the interactions that use native Tauri capabilities, and any proposal that needs a new core event or field. Supply copyable CSS variables, sizing rules, final English interface copy, and editable source files for original icons. Keep the assets implementable in the existing system WebViews.
5. **An acceptance record.** Use the columns **Action**, **Expected result**, **Observed in prototype**, and **Requires native verification**. Finish with two working screens. The first should make a long reply comfortable to read. The second should make it immediately clear why a different account took over.
