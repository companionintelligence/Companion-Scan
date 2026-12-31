> **Type:** Frontend, with one read-only server route and one native plugin
> **Wave:** 29-footprint-redesign
> **Branch:** `feat/footprint-redesign`
> **Commit style:** `feat(ui): summary`
> **Design:** the wave's design: A29 (with A29b1 and A29b2), A30 (with A30b, A30c1, A30c2 and A30d1 to A30d4), the
> Share action in A07's, A18's, A19's and A24's bars and the helper's two lines in A09; section 5's Bottom sheet, List
> row, Segmented control, Text field, Room chips and Confirm. The kit's screens (`screens/A29*.html`,
> `screens/A30*.html`) are the reference markup. Decision 10.
> **Dependencies:** 0004 (Home's bar), 0005 (Settings), 0007 (the camera's context label), 0011 (the Room page),
> 0012 and 0013 (the 3D view's bar)

## Goal

One Share sheet for a place: a link by role, another phone that scans into it, an assistant that answers questions
about it, Companion Memory and the files. And one page that connects an assistant on a computer from the phone, with
its own key that ends, in three steps.

Today the phone has none of this. The links are in the desktop editor's Share menu, the scan code in its Navigate
menu, the Memory push and the world export in its Project tab, and `/agents.html` copies the view-only link's key,
which never ends.

## Non-goals

- Do not change the desktop editor's Share and Navigate menus or `/agents.html`'s screen. `/agents.html` only takes its
  calls from the module this ticket moves them to.
- Do not change who may do what on the server: the roles, the share links, `POST /worlds/:slug/members`, revoking and
  the agent MCP server stay as they are.
- Do not add a way for a commenter or a viewer to make keys or read links (both routes ask for an editor).
- Do not build a code reader in the app. The other phone's camera reads the code.
- Do not register the app for `https` links (Android App Links, iOS Universal Links).

## Pinned conventions

- Words on screen are the design's, in `src/ui/fp/share-copy.ts`. "Home" is the place's name and "beta-red" the
  server's (`serverName`).
- ADR 0001: no new kind of link, key, job or config variable. Links are `GET /worlds/:slug/share`, keys are
  `POST /worlds/:slug/members` and `.../revoke`, Memory is the `memory-push` job, the whole place's file is the
  `export-world` job and `GET /worlds/:slug/export.glb`. The keys in force are the world's `members` with an
  `expiresAt`, which the phone already reads with the place.
- The sheet stands alone (`src/ui/fp/share.ts`, `openShare`): it takes the place, the room it was opened from and what
  the page can do, and reads the rest itself, because Home, the Room page (`index.html`) and the 3D view
  (`viewer.html`) all open it.
- Share is in Home's place head before More, in the Room page's bar before More, and at the right of the 3D view's and
  Home in 3D's bars, where the design draws it. Home shows it with More: never with no server or before the place is
  made.
- Someone who can't change the place (Can look, Can comment) gets a sheet with Download alone, because the server gives
  links, keys, jobs and codes to editors.

### A29 Share Home

- **Send a link**: Can look, Can comment, Can edit, then that role's line, then "People with a link see Home in their
  browser. They don't need the app." Copy link copies that role's link and toasts "Link copied". Opened from a room or
  its 3D view, the link carries `&scan=` with that room's lead scan, so it opens on the room.
- **Show code**: a sheet titled with the role, the code for the same link, the role's line and Copy link instead. This
  code holds the role's key, as the link does.
- "You can't switch a link off from this phone yet. Send it only to people you trust." is replaced by "Send it only to
  people you trust." for the owner, who can.
- When the share answer has `openInstall: true` (sign-in off and no strict flag, so the world routes take a request with
  no token), a second line says so: "Sign-in is off on beta-red, so anyone who can open it can change Home, with or
  without a link."
- With no answer the links' place says "Can't reach beta-red." with Try again. In an app whose sign-in has ended at a login
  in front of the server it says "beta-red asks you to sign in again." with Sign in.
- **Links in use** (the owner only, `role: 'owner'` in the share answer; decision 10): Can look, Can comment, Can edit,
  each with Turn off. Turn off asks first, then revokes that role's link member. The server makes a new link for the
  role in the same write, and the sheet reads the links again.
- **Let another phone scan into Home**: "Scan into Home from another phone", the code, the design's two lines and Copy
  link instead. The link is `phoneScan`'s (`src/viewer/device-link.ts`), which holds no key wherever the phone can sign
  in or the server has no sign-in, with `&helper=1`.
- **On the other phone**, `helper=1` asks "Scan into Home?" / "This link lets this phone add rooms to Home on beta-red.
  It can't look at what's already there." / Start scanning / Cancel, before the camera. The first run is skipped on such
  a visit: nothing on this phone is being set up. Start scanning walks with "Scanning into Home" as the coach's label and
  on the line-up question, and Finish shows the place without Change. The link never shows the place: Home behind the
  question is drawn with no rooms, and Cancel and the end of the walk both go to the phone's own Home (`/`). The place is
  not kept as this phone's choice. A phone with none kept keeps "no place", so its Home doesn't open this one by itself
  (0004). Signing in keeps `helper=1` in the return address (`placeSearch`), and a server that
  asks for a sign-in gets one before the question. A place that can't be read is said in today's words for it, with Go to
  Home.
- **Ask an AI about Home** opens A30. Its Back, "Share", opens the sheet again.
- **Send to Companion Memory**: "Sends every scan of Home once. You see what goes first." The question it opens lists what
  goes and says to whose Memory. Send queues `memory-push` for each scan of the place with the editor link's key, which the
  server asks for on an install with no sign-in, waits for the jobs and toasts "Sent to Companion Memory." Not connected (`GET /memory/status`): the row says where Memory gets connected, with
  no button, because nothing in the app connects it. On a Hub (`hub: true`): "Connect Memory on Companion Scan's page in
  Companion Hub first." Elsewhere: "Whoever set up beta-red can connect it with CI_SERVER_URL and CI_SERVER_TOKEN."
- **Download**: 3D file of this room (.glb) (from a room with a built scan), 3D file of the whole place (.glb), Summary
  and Floor plan (from a room whose scan has one). The whole place's file is made when it is asked for, so it holds the
  place as it is now: the row reads Building until the export is ready.
- **Summary** is new: `GET /worlds/:slug/summary.md` (a viewer's token or better), with `?scan=` for one scan's room.
  The place or room, when each scan was made, its things with how many and their descriptions, as Markdown. It is made
  from the world and its inventory on each request, and nothing is stored.

### A30 Ask an AI about Home

- A page over Home with Back "Share". On opening it asks `/api/mcp` whether agents are let in (`readAgentAccess`).
  Off: the card "AI access is off on beta-red. Whoever set up beta-red can turn it on." with Details, "The setting is
  AGENT_MCP_PRIVATE=1." (the mode docs/operations/AGENT_MCP.md starts from) and no steps.
- **1 Make a key**: Name (placeholder Laptop) and Lasts (7 days, 30 days, 90 days, 1 year; 30 days at first). Make key
  posts `{ label, days }`; then the step reads "Key made for Laptop. It ends 11 Jan." The key is held by the page alone
  and never stored: the server shows it once. 409: "Home has 20 keys in use, the most it can hold. A place frees up
  when a key ends."
- **2 Set up the assistant**: five chips, Claude Code chosen at first. The setup is `agentSetup`'s with this server's
  address (`agentEndpoint`) and the key. Show setup draws it in the code face with the key as dots; Copy setup copies it
  whole. The setup names the server as its own links do when the page itself came from localhost, so another computer can
  use it. The code face is JetBrains Mono (OFL), the design's, added to `public/fonts` and to the licence notices. Send
  the setup to my computer asks first ("The setup holds the key." / "Send it only to yourself."), then opens
  the phone's share sheet with the steps and the setup. With ChatGPT chosen, the line about the public internet.
- **3 Check it works**: Test the connection asks `/api/mcp` as an agent does (initialize, then `describe_place` for this
  place) with no cookies. Testing, then one of "It works. The key can read Home on beta-red.", "That key didn't work.
  Make a new one and set it up again." (refused) or "beta-red didn't answer the test. Try again in a moment."
- **Keys for Home**: the keys in force by name and "Ends 11 Jan.", with Turn off for the owner, or "Only Home's owner
  can turn keys off. Each key stops on its end date."
- `src/agents/agent-check.ts` takes `/agents.html`'s `probeAccess` and `mcpCall`, so both pages ask the same way.
- `/api/mcp` joins the service worker's API paths. It was answered through the page cache, so an installed app would have
  read whether agents are let in from an old answer.
- A page's top bar gets its hairline once the page scrolls (`src/ui/fp/page.ts`). Only Home's did.

### The phone's share sheet

- A page in a browser uses `navigator.share`. Android's WebView has none, so the app gains Capacitor's own
  `@capacitor/share` (MIT, the same 8.x line as the app's other two plugins): `mobile/package.json`, its lockfile, the
  generated Gradle and Swift package files and the licence notices. With neither (a desktop browser), the setup is
  copied instead and the toast says so.

## Open questions & answers

- Q: "It can't look at what's already here." A: True of the link, which holds no key and shows none of the place. It is
  not a limit the server sets: with sign-in on, an allowlisted account may open every place there, and with sign-in off
  so may anyone who can reach the server. OPEN: whether the words stay, or a scan-only role is enforced by the server
  first.
- Q: "Open Companion Scan on the other phone and scan this code." A: The app has no code reader, so it is the phone's
  camera that reads it and the browser that opens it. The words are the design's. OPEN: whether to say "Point the other
  phone's camera at this code."
- Q: Copy for the owner's Turn off. A: The design draws none. "Turn off Can look?" / "Anyone with the link now loses
  access to Home. You can copy a new one." and "Turn off Laptop?" / "The assistant set up with this key can't read Home
  any more." OPEN: the words.
- Q: Things report in Download. A: Left out. Nothing on the server makes one yet (0011).
- Q: Open in Memory. A: Left out. `/memory/status` names only Memory's API address (`CI_SERVER_URL`), not a page a person
  can open. The push doesn't say which page the scan has in Memory either.
- Q: A key that failed the test. A: The design says to make a new one but leaves step 1 showing the old key. The name
  and Make key come back under it.
- Q: A server that asks for a sign-in before it reads an agent's key, and one that doesn't answer. A: The design has no
  words. The card says "beta-red asks for a sign-in before it reads a key, so an assistant can't get in." and "Can't
  reach beta-red." with Try again. OPEN: the words.

- Q: Show setup while it is open. A: The design keeps the words and turns the chevron, so the button does that and
  `aria-expanded` carries the state.
- Q: Does a helper get the line-up question before the walk? A: Yes, as anyone scanning into Home does, so the new room
  can be lined up with the place. It names no room. OPEN: whether a helper should go straight to the camera.
- Q: A download the server refuses. A: The browser saves the server's error as the file. The links are only shown for
  files the place has. OPEN: whether to fetch first and say so.

## Schema required

None. `GET /worlds/:slug/summary.md` is a read of what is stored. The scanner's address gains `helper=1`.

## Definition of Done

- [x] Share from Home, the Room page, the 3D view and Home in 3D, with each role's link and code.
- [x] Links in use with Turn off for the owner.
- [x] The other phone's code, its question, its label and its way out.
- [x] Send to Companion Memory, with not set up.
- [x] Download, with the whole place made on request and the Summary route.
- [x] Ask an AI: access off, ready, key made, each assistant, setup shown, copied and sent, the three test answers, the
  keys with and without the owner, 20 keys.
- [x] The share sheet in the app. Opened on the Fold7 on 2026-12-15 from Send the setup; cancelling it comes back. An
  iPhone hasn't been tried.

## Tests

- [x] Unit (`footprint_share.test.ts`): the words; the role links with a room's scan; the helper's link; the files
  listed; the keys in force and their end dates; what the setup message holds and that the drawn setup has no key.
- [x] Unit (`agent_check.test.ts`): the access answers and the three test results.
- [x] Server unit: the summary of a place and of one scan; a viewer gets it and a caller with nothing doesn't where
  strict auth is on.
- [x] Browser at 411 x 960: each sheet and page state above against a stubbed server; the helper's link to the camera.
- [x] `npm run verify`.

## Acceptance Criteria

- [x] Given Can comment chosen on Share Home, Copy link copies the commenter link and toasts "Link copied".
- [x] Given Share opened from Living room, the link has Living room's lead scan and Download lists "3D file of this room
  (.glb)".
- [x] Given the helper's link on a phone, it asks "Scan into Home?", Start scanning opens the camera with "Scanning into
  Home" and Cancel goes to `/`.
- [x] Given AGENT_MCP unset, Ask an AI about Home says AI access is off and shows no steps.
- [x] Given a key named Laptop for 30 days, the step reads "Key made for Laptop. It ends 14 Jan.", the list gains
  Laptop and the drawn setup shows dots where the key is.

## Risks / potential issues

- **Risk:** a key or an editor link left on the screen, in a log or in the address. **Mitigation:** the sheet draws no
  link, only its code on request; the setup is drawn with dots; nothing is written to storage or the console.
- **Risk:** the whole place's export takes minutes on a big place. **Mitigation:** the row says Building, the sheet can
  be closed and the next tap gets the file that was being made.
- **Risk:** a new native plugin. **Mitigation:** one method, called only from Send; an app without it falls back to Copy.

## Subtasks

1. [x] This ticket.
2. [x] The model and words; `agent-check.ts`; the Summary route; the share plugin.
3. [x] The Share sheet with its codes, Memory and Download, on the four screens.
4. [x] The helper's question and label.
5. [x] Ask an AI about Home.
6. [x] The browser specs; `verify`.
