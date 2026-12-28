# A-0115 – 会话列表显示主责客服 (Show primary agent in conversation list)

- Source: https://project.larksuite.com/onjs37/story/detail/16823495
- Project: CS Wellytalk 重构 · Type: Story · Priority: P0
- Status: Pending review (node: Technical review) · Sprint: 2026.12 adhoc
- PM: Bingo Yang
- Design: [Figma](https://www.figma.com/design/Ji6MaBDQHt67E47G4qFglG/Stack-Tech-CRM-Restructure?node-id=17672-134782&t=74aECf0Vj7md7mMc-4)

## 1. Background

Customer request (original): 「客户希望在会话列表中可以显示主责客服」.
The current Inbox conversation list does not show the primary agent (主责客服). Agents and supervisors must open the conversation detail to see it.

## 2. Requirements

- **Where:** in the My, Queue, Unassigned, All active and All records views, each conversation card the user is allowed to see shows the current primary agent, without opening the detail.
- **Value rule:** read the conversation's current primary agent, same source and same point in time as the conversation detail. Updates in real time (no manual refresh).
  - Assign to / reassignment that succeeds and changes the primary agent: the list shows the new primary agent.
  - Join conversation only adds a participant. It does NOT change the primary agent.

## 3. Boundaries and exceptions

- **Permissions / existing behavior:** keep each view's existing visibility rules. The card field is read-only. Do not add assignment entry points. Do not change assign, reassign, join or archive logic. Keep showing customer name, unread count, message preview and channel/routing exception hints.
- **Empty vs failure:** these three states must be distinct and never merged:
  1. really no primary agent
  2. agent profile unavailable
  3. field load/read failure
  While loading or on failure, do not block the card from rendering or opening, and do not display failure as "no primary agent". After a successful reload, show current data.
- **No primary agent / AI primary agent / deactivated or deleted agent:** display rules are referenced as "section 5" in the ticket, but that section is not in the description. See open items.

## 4. Numbered acceptance criteria

1. Conversation viewable by user, primary agent = Agent A: in each in-scope view the card shows A in the confirmed style and position, consistent with the detail, without opening the conversation.
2. After Agent B does Join conversation, the card still shows A.
3. Assign to and reassignment, tested separately: on success with primary changed to B, the list shows B via real-time refresh (no manual refresh). On failure with primary unchanged, B is not shown.
4. Test separately: no primary agent, explicit AI primary, deactivated primary agent, deleted primary agent. The card follows the confirmed display rules. When only the primary-agent field fails to load, the card is still openable and is NOT shown as "no primary agent". After a successful reload the correct value shows.
5. Conversations the user cannot view must not appear in the list because of the new field.
6. With an agent name longer than the card's available width, and after switching system language: truncate the name per the design, provide a way to see the full name, and update the system text. Unread count, message preview and channel/routing exception hints must not be covered.

## 5. Answers to open questions (from ticket)

- No primary agent / AI primary in Unassigned and Queue: "显示" (show). The exact label text is not specified in the ticket.
- Refresh timing after reassignment / Assign to / Join conversation: real-time, always the latest primary agent.
- Long-name truncation: follow the Figma design.

## 6. Open items to confirm before or during implementation

- Exact display text/style for: no primary agent, AI primary, deactivated agent, deleted agent (ticket's "section 5" is missing).
- Mechanism for viewing the full name (tooltip, hover, etc.). Check the Figma design.
- Loading and error placeholder appearance on the card.
- The ticket's PRD Completeness field is marked "No".
