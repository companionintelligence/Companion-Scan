# Companion Hub: how Scan finds its services

A Scan server installed from the Companion App Store, on a Companion Hub, finds
three things without anyone typing a URL or a key: the Companion Account it signs
people in with, the Companion Memory it pushes finished scans to, and the vision
model it asks to find objects. This page covers where each one comes from, what
must be true for sign-on to work and how the phone, desktop and Quest apps get past the
Hub's own login. The first-run rows and their copy are in the README's
[First-run setup status and settings](../../README.md#first-run-setup-status-and-settings), and
the settings table is in [Settings the server reads](../../README.md#settings-the-server-reads).
A Scan server that runs outside a Hub can use a Hub's inference pool instead: [HUB_POOL.md](HUB_POOL.md).

## What the Hub provides

The Scan entry in the Companion App Store is `apps/ci-web-xr-scan/config.json` in
CI-Marketplace. Its `hub_integration` block names the environment variables the Hub
writes into the app when it installs or connects it.

| Service | Marketplace setting | Variable the server reads | Read in |
| --- | --- | --- | --- |
| Companion Account (sign-in) | `oidc.issuer_env: OIDC_ISSUER_URL` | `OIDC_ISSUER_URL`, the paired Portal origin | `server/portal_auth.ts` |
| Public origin | the app is `exposable` | `APP_BASE_URL`, the app's public URL | `server/portal_auth.ts` (the sign-in redirect), `server/host_check.ts` |
| The app's own names | none: the Hub sets them for every app | `APP_LOCAL_DOMAIN`, `APP_DOMAIN`, `APP_BASE_HOST`, and from Hub v0.3.17 `HUB_GATEWAY_ALLOWED_HOSTS` | `server/host_check.ts` (the names the API answers to) |
| The proxies in front of it | none: the Hub sets it for every app, from v0.3.2 | `HUB_TRUSTED_PROXY_CIDRS`, Traefik's address and the edge hops before it | `server/forwarded.ts` (the client's address, HTTPS and the page's origin behind a proxy) |
| The Hub's own id at the Portal | none: the Hub sets it for every app once the Hub is registered with the Portal (Companion-Hub `app.helpers.ts`) | `HUB_DEVICE_ID`, which a Portal access token names as `urn:ci:device:<id>` | `server/portal_auth.ts` (Portal device tokens on the data routes, README "Portal device tokens") |
| Companion Memory | `memory.url_env` and `token_env`: `CI_SERVER_URL`, `CI_SERVER_TOKEN` | the API base and a minted, memory-scoped key | `server/memory_push.ts` |
| Vision model | `inference.ollama_host: OLLAMA_HOST`, `vision_model: OLLAMA_MODEL` | the engine host and the model name | `server/inference.ts` |

Sign-in is a form field, "Sign in with Companion Intelligence", and it is off by
default. Companion Memory connects when someone connects it in the Hub. Leave the
form's advanced Companion Memory fields blank for a Hub install.

## Sign-on

Companion Account sign-in runs the server's authorization-code flow with PKCE. The
Portal redirects only to an address it knows for the `ci-web-xr-scan` client:

- `localhost`, for development;
- the app's own host on the Hub, for an install from the store;
- a tailnet device's own name, for a self-hosted server on a tailnet.

A public domain such as `scan.ci.computer` is refused until it is connected to the
app in the Portal as a custom domain. Until then, sign-in from that domain fails.

Sign-in is fail-closed. `PORTAL_OIDC_ALLOWED_EMAILS` must list the accounts that may
sign in, and an empty list admits nobody. Each account may edit every Place on the server,
and the first email on the list is its owner, so put the person who runs the server first.

The session is a cookie on the server's own origin, so a browser keeps it. A native shell
runs on another origin and cannot send that cookie, so it signs in at the Companion Portal
with a code, or through the system browser sheet, and holds a Bearer token instead. The flow
is in [mobile/README.md](../../mobile/README.md#companion-account-sign-in). The browser-sheet
sign-in has run on the iOS simulator against a stand-in Portal. The code sign-in has run
against the real Portal on one Android phone (a Galaxy Z Fold7, 2026-12-14) and on no iPhone.

The desktop app signs in the same way through the person's default browser, and the
server returns its one-time code to `computer.ci.scan.desktop://auth`
([desktop/README.md](../../desktop/README.md#companion-account-sign-in)). The Portal
redirects only to the Scan server's own `/authenticate/oidc/callback`, as for a web
sign-in, so the apps need nothing new registered for the `ci-web-xr-scan` client. The
desktop flow is covered by unit tests only: it has not run against a real Portal.

## How the apps reach Scan on a Hub

On **Public web** a Hub puts its own login in front of an app. It covers every path, `/health` included, and
is on unless someone turned off **Enable authentication** for the app on the Hub. It is not Scan's own
sign-in, the form field above, which is off by default. A browser goes through the Hub's login page. The
phone, desktop and Quest apps show the Hub the person's Companion Account instead:

1. In the app, choose **Sign in with Companion Account**, and approve it for the Hub that runs Scan. On the
   Quest, choose **Use phone**, or **Sign in by phone** under **Settings**.
2. The Companion Portal names the Scan server on that Hub, and gives the app a token addressed to the Hub.
3. The app sends the token with its requests to that server, the first check of `/health` included, and
   the Hub's login lets them through to Scan.

The Hub has to be v0.3.20 or later, and the account has to belong to the organization the Hub is paired
with (CI-Hub's `admitDeviceAppBearer`, in `packages/backend/src/modules/auth/auth.controller.ts`). An older
Hub turns the token away. A phone or a Quest takes that for no answer, so update the Hub first.

| Hub login | Scan's own sign-in | Type the address | Sign in with Companion Account |
| --- | --- | --- | --- |
| on (default) | off (default) | leads to the Companion Account, which connects | connects |
| on | on | leads to the Companion Account, which connects | connects |
| off | on | asks for a sign-in, then connects | connects |
| off | off | connects | connects |

A typed address cannot pass the Hub's login by itself. The app asks it for `/health` with no token. When
the answer is a redirect, something in front of the server wants a sign-in, so the app says **Sign in to
connect** and offers **Sign in with Companion Account**. It does not follow the redirect, and it sends the
token only to a server the Portal named.

When the sign-in ends later, the phone and desktop apps say that the server asks you to sign in again. A request
that the login turns away looks like one to a server that is away. So the app asks for `/health` before it says
which of the two it is (`loginAsks` in `src/ui/server-setting.ts`). That holds for Home, a room's page, Settings,
**Help and tips**, **Check capture setup**, Share, Tripod, Video, Photos, downloads and the editor
(`tests/unit/node/footprint_hub_login.test.ts`, `tests/unit/node/editor_hub_login.test.ts`). A walk goes on without
the server. It says to sign in once the walk is finished, and the scan waits on the phone until then
(`tests/mock-walk-hub-login.spec.ts`). A line that only tells you to check the connection does not look for a login.

An address that a page loads by itself carries no header. So in an app the editor reads its photos, floor
plans, trained splats and downloads itself, with the token, and then shows or saves them. The desktop app
saves a file of up to 512 MiB. A phone opens the share sheet with one of up to 32 MiB. A larger file goes to
the person's browser, where the Hub asks for a sign-in first. A browser still loads all of them by their
address (`tests/unit/node/editor_hub_login.test.ts`, `tests/mock-editor-hub-login.spec.ts`).

**Settings > Account** in the phone and desktop apps says which account the app uses for that server and has
**Sign out**, with Scan's own sign-in on or off. So does **Account** in the editor
(`tests/mock-editor-hub-login.spec.ts`). **Check capture setup** names that account too. **Help and tips** says
that the app is signed in. To use another account there, sign out and sign in again.

The phone and desktop apps ask the server which other ways to sign in work there, with no token
(`otherSignIns` in `src/ui/scan-pair.ts`). The Hub's login sends that question to another page. The apps then
offer no QR, no code and no sign-in of the server's own, in Settings or anywhere else.

A browser gets through the login with a cookie, which the login gave it. The check of `/health` behind Home and
Settings carries that cookie too. When the browser's session at the Hub ends, Home, Settings, **Help and tips**
and **Check capture setup** say that the server asks you to sign in again. **Sign in** then loads the page
again, which leads through the Hub's login. An address that a person typed is asked with no cookie and no token
(`tests/unit/node/server_setting.test.ts`).

With Scan's own sign-in on, a browser there has **Sign in another device**. Behind the Hub's login that page
sends a phone or a headset to the Companion Account. Its letters and its QR are for another browser that is
through the Hub's login too. The QR shows only when you ask for it (`tests/mock-qr-sign-in.spec.ts`).

With Scan's own sign-in off, the server cannot check the token and counts it as no token. The app may then
do what anyone past the Hub's login may do there
([Strict world authorisation](../../README.md#strict-world-authorisation)). Update Scan on the Hub together
with the apps, or before them: an older server keeps and lists a signed-in app's scans, but refuses to open
their Place (`403`).

The Quest app does not check a typed address. A scan sent to one behind the Hub's login, with no sign-in for
it, stops at its first request, and the panel asks for the Companion Account
(`aRedirectIsNotFollowedAndAsksForASignIn` in `ScanServerClientTest.kt`). **Join room** and **Ask** on the
Quest need Scan's own sign-in to be on, and say so when it is off. Saving a scan does not need it.

`tests/unit/node/footprint_hub_login.test.ts` runs each row of the table in the Android, iOS and desktop
apps, against a stand-in for the Hub's login and the Portal. In each row it then opens Settings in those apps,
and behind the login it opens Settings in a browser too. With both defaults it does the same with **Help and
tips** and **Check capture setup**, signed in and signed out. Once the sign-in has ended it opens a room's page,
Share, **Ask an AI**, Video and Tripod too. Behind that login it also saves a scan on this server with sign-in
off, lists it and opens its Place.
`tests/unit/server/server_core_world_access.test.ts` holds what the token opens on the server.
For the Quest app, `HubLoginTest.kt` in `meta/app/src/test/` finds a server behind a stand-in for the Hub's
login, then sends, saves and deletes a scan there. `tests/unit/server/quest_hub_login.test.ts` holds what this
server answers the same requests.

The Hub's login still stops these:

- **Pairing with a QR or a code, and the server's own sign-in, in an app.** Their requests carry no Portal
  token, so the phone and desktop apps leave them out there. **Scan QR** and **Enter code** on the Quest are such
  a pairing, so choose **Use phone** there.
- **The editor's live connections, in an app.** The editor hears at once of a new scan, a change made on
  another device and a finished job over a WebSocket (`/events`). A page can't give one an `Authorization`
  header, so the Hub turns it away (`tests/mock-editor-hub-login.spec.ts`). The URL token that Scan takes
  there (`tests/unit/node/url_token.test.ts`) means nothing to the Hub. The Place still opens, and changes
  are still saved. What happens elsewhere shows once the Place is opened again. The live preview of a walk
  (`/rtc-signal`, off by default) can't connect either. No change to the page gets a WebSocket through. The
  Hub would have to read the same token from the one header a page can choose, `Sec-WebSocket-Protocol`, and
  check it as it does now (`admitDeviceAppBearer`), for Companion Scan alone.
- **Picture map tiles that Scan fetches, in an app.** The maps load each picture by its address, with no header.
  Scan fetches pictures only for a `raster` source with `"proxy": true` in `MAP_TILE_SOURCE`. The optional street map (`MAP_TILE_SOURCE=portal`) uses vector tiles. its tiles are read with `fetch`, like the app's other requests
  (`tests/unit/node/vector_tiles.test.ts`).

On **Private VPN**, an app's own port on the Hub's tailnet name goes straight to the container, with no Hub
login in front, so the last two rows of the table apply. With Tailscale Services set up, each app has a name
of its own instead. That address has the Hub's login, as on Public web, so the first two rows apply (CI-Hub's
`docs/private-vpn.md`).

## The names the API answers to

The API refuses a request whose `Host` header names a host it is not reached by with `421`,
against DNS rebinding (`server/host_check.ts`; the rule and the names every install answers are in
[DEPLOY.md](DEPLOY.md), "Which names the API answers to"). On a Hub the app is reached by names
the Hub writes into its env, so the server answers those too. Three are the app's own names, the
ones its Traefik routers may match on (CI-Hub's `OWN_HOST_VARIABLES`, in
`packages/backend/src/modules/app-lifecycle/commands/compose-preparation.ts`), and the fourth lists
the names that reach the app past those routers (CI-Hub's `gatewayAllowedHosts`, in
`packages/backend/src/modules/apps/gateway-allowed-hosts.ts`):

| Variable | What the Hub puts in it |
| --- | --- |
| `APP_LOCAL_DOMAIN` | `<app>.<LOCAL_DOMAIN>`, such as `ci-web-xr-scan-bdc.ci.lan`: the name Traefik's router matches, so the Host of every request the Cloudflare tunnel or the LAN sends through Traefik |
| `APP_DOMAIN` | the app's public name, or the Hub's LAN host and the app's port for an app that is not exposed |
| `APP_BASE_HOST` | the host of `APP_BASE_URL` |
| `HUB_GATEWAY_ALLOWED_HOSTS` | from Hub v0.3.17: comma-separated names, where one after a leading dot stands for every name under it, such as `ci-web-xr-scan.bdc,host.docker.internal,.ts.net` |

`HUB_GATEWAY_ALLOWED_HOSTS` holds:

- every name under `.ts.net`: Private VPN is `tailscale serve --https=<port>` straight to the
  container, which passes on the Host the tailnet browser used, such as `hub.tail1234.ts.net:18878`;
- `host.docker.internal`, which the Hub's other containers use for the app's port;
- on Private VPN, `<app>.<store>`, such as `ci-web-xr-scan.bdc`, the name of the Private VPN router;
- on Public web, the Host the Cloudflare tunnel sends;
- when the operator opened the app's port on the network, every name under `.local`, `.lan`,
  `.home`, `.home.arpa` and `.internal`, since a browser elsewhere on the LAN uses whatever name the
  LAN gives the Hub;
- the names an operator added under "More names Memory answers to", a field the Hub shows for
  Companion Memory only.

A Hub older than v0.3.17 writes no such list, and a newer one leaves it out when it cannot name
every host, yet both still route to the app by those names. So on a Hub (any of
`APP_LOCAL_DOMAIN`, `APP_DOMAIN` and `APP_BASE_HOST` set) with no list, the server answers the
entries that name no particular Hub: `host.docker.internal`, every name under `.ts.net`, and every
name under the LAN suffixes, since it cannot tell there whether the app's port is open on the
network, and a Hub as old as v0.2.65 opened it on every interface.

Any IP address and the container's own name, of one label, are answered too. A name none of these
gives, such as another app's public name on the same Hub, is refused, and the server log says
once which names the Hub gives. `tests/unit/server/host_check.test.ts` holds the rules, and
`host_check_server.test.ts` runs the server with the env Hub v0.3.17 writes for Private VPN and
with the env of a Hub that writes no list.

On a Hub a name outside these cannot be added: the app's env is the Hub's to write, and Scan's
install form has no field for `ALLOWED_ORIGIN_PREFIX`. A browser that reaches the Hub by another
name, such as a router's `hub.fritz.box`, gets `421`; open the app by the Hub's address or by one of
the names above.

## The proxies in front of the app

On a Hub, Traefik stands between the browser and the app: a request reaches the app from Traefik's
address, with `X-Forwarded-For`, `-Proto` and `-Host` saying who sent it and how. The server believes
those headers only from a proxy it trusts (`server/forwarded.ts`): a loopback address, and the
addresses in `HUB_TRUSTED_PROXY_CIDRS`. From v0.3.2 the Hub writes that list into every app's env:
Traefik's current address on the Hub network and the two edge hops before it, cloudflared and the
Tailscale sidecar, each as a `/32` (CI-Hub's `ProxyTrustService`, in
`packages/backend/src/modules/network/proxy-trust.service.ts`). It leaves the variable out while it
can vouch for none, and the server then believes no other container's forwarded headers.

Behind Traefik, then, each visitor has its own sign-in rate-limit bucket, and the device approval
page names the visitor's address rather than Traefik's. The addresses sign-in sends people back to do
not depend on those headers on a Hub, since the Hub sets `APP_BASE_URL` for an `exposable` app such
as Scan. Private VPN is `tailscale serve` straight to the container, from a bridge address in neither
set: there the headers are ignored and every tailnet visitor has that one address, a narrower answer
but never a spoofable one. `tests/unit/server/forwarded_server.test.ts` runs the server reached from
another address, with no proxy listed and with that address listed as a Hub's Traefik.

The list can go stale. Docker gives a recreated Traefik a new address and hands the old one to the
next container that asks. The Hub re-reads the hops every minute, and recreates the running apps
whose compose file names `HUB_TRUSTED_PROXY_CIDRS` when their copy no longer matches; the rest carry
the value unread (CI-Hub's `TrustedProxyRefreshService`). Scan's compose file in CI-Marketplace
(`apps/ci-web-xr-scan/docker-compose.json`) does not name it, so a Scan container keeps the list it
started with until it restarts: until then it ignores the new Traefik's headers, and believes those
of whatever container holds the old address. Naming the variable in that manifest would let the Hub
restart Scan with the new list; that change is CI-Marketplace's to make.

## Companion Memory

Connecting Companion Memory makes sharing available. An editor chooses what to send from the **World** panel after selecting a scan, or lets a Place's scans go by themselves (below). Nothing goes until a person does one of these. A sign-in or editor credential is required even on an otherwise open Scan server.

- **Send summary** sends common label counts, split into user labels, capture labels and unreviewed photo sightings. A repeated sighting may show the same item. Labels outside a fixed vocabulary count as `other`. The event contains an opaque scan reference, a revision and the time of sharing. Photos, models, coordinates, addresses, object values, custom fields and notes stay on Scan.
- **Publish** sends the full scan and queues a world export. The full event can include the GLB, a splat, the floor plan (room sizes and outlines, ceiling height, doors and windows, only when its numbers are metres or estimated metres, `tests/unit/server/memory_floor_plan.test.ts`), object positions, values, custom fields, notes, capture identifiers and time, GPS, street address and the Place reference frame. Saved edits apply to the event's object list. The original model can still contain hidden information.

### Scans that go by themselves

The phone asks once for each Place, after the first scan the server has of it: **Send Home to Companion Memory?** It lists what goes, says that it goes to the owner of the Memory connected to this server, and how to stop it (`tests/unit/node/memory_question.test.ts` holds the list to the full event above). **Turn on** sends that event for every scan the Place has, and for each later one once no other job is waiting to work on it. **Not now** sends nothing. **Keep Companion Memory up to date** in Share turns it on or off at any time, and `/agents.html` offers it too (`tests/mock-footprint-share.spec.ts`).

- `GET` and `POST /worlds/:slug/memory-keep` (`{"on": true, "terms": 2}`) read and set it, with the credential a push by hand needs. `terms` is the number of the words the person read (`MEMORY_KEEP_TERMS`, `src/shared/memory-keep.ts`). A yes to other words is refused.
- A yes covers the words it was given to and the Memory the server had then, known by `CI_SERVER_URL` and `CI_SERVER_TOKEN`. When one of them changes nothing goes, and the phone asks once more. The Hub makes a new key with each **Connect Memory**, so connecting the same Memory again asks too. Turning sign-in on or off ends a yes as well: with it off nobody can tell whose a scan is.
- The server has one Memory for all its accounts. With sign-in on, only the server's owner (the first on the allowlist) can turn it on, and only the owner's scans go, with those that name no account. Another account sends its own scans by hand.
- A version of a scan is sent once. A resave, an edit, a move to another room, the room's new name, the Place's new position on the map, an address found later, or a 3D file, floor plan or splat made later makes a new version, which goes after the Place's next job or when the server restarts, not at once.
- Share counts the scans that went as they are now, with their 3D files. A file over the limit or refused by Memory is not tried again by itself. **Send to Companion Memory** stays there to send a change at once, or a scan again: a repeat that brings a missing file is a new event.
- A push that fails is tried again after 10 minutes, then after twice as long each time up to a day, and when the server restarts.
- Turning it off stops the pushes still waiting. Memory keeps what it has.
- When several pushes of a Place fail, they are tried again together, not each after a wait of its own.
- What the app saves in the middle of a walk does not go by itself, and Share does not count it. With Auto photos off the app saves the walk so far after each photo or tag; the finished walk goes as one scan. A person can still send such a save by hand from the editor.

`server/memory_keep.ts` decides what is due (`tests/unit/server/memory_keep.test.ts`), and `server/memory_keep_retries.ts` when a failed push is tried again (`tests/unit/server/memory_keep_retries.test.ts`).

### Delivery

The editor posts `{"type":"memory-summary","scanId":"…"}` or `{"type":"memory-push","scanId":"…"}` to `/worlds/:slug/jobs`. Use the distinct summary request name so a legacy server rejects it safely. Both run as `memory-push` jobs, with `payload.memoryMode` set to `summary` only for counts. The two modes never reuse one another's jobs or revision records.

Check the job list for delivery status. Each mode records the revision only after Memory reports one ingested or duplicate event. Full pushes request `promote_observation` via `/v1/ingest/finish` after acknowledgement. Promotion is best effort. Summaries contain no positioned objects to promote. A retry can re-upload attachments even if the full event already exists.

Review the destination before sharing. Corrected counts and tags can be sent again as a new revision. Deleting a local scan clears its receipts on Scan. It cannot recall events or uploads already delivered to Memory, and the questions that delete a scan or a Place say so.

## Checking a server

```bash
curl -s https://<server>/health              # model, modelReady, engineLoadState
curl -s https://<server>/memory/status       # enabled and reachable; never the key
curl -s https://<server>/authenticate/status # {"enabled": true} or {"enabled": false}
```

## Not yet

- No phone or headset is on record reaching Scan through a running Hub's login. The tests use a stand-in
  that answers as CI-Hub's code does (see *How the apps reach Scan on a Hub*).
- The code sign-in has run on no iPhone, and the browser-sheet sign-in on the iOS simulator alone,
  against a stand-in Portal (see *Sign-on*).
- Saving a file from the editor has run on no phone and in no installed desktop app. The browser tests use a
  stand-in for the share sheet and the browser's own way to save (see *How the apps reach Scan on a Hub*).
- The store listing pins one published image. A change here reaches a Hub once CI-Marketplace pins a newer
  image and the Hub updates Scan.
- A name outside the Hub's list, such as a router's `.fritz.box`, cannot be added for Scan:
  its install form has no field for it, and the Hub shows "More names" for Companion Memory
  only (see *The names the API answers to*).
- A Scan container keeps the `HUB_TRUSTED_PROXY_CIDRS` it started with until it restarts, since
  Scan's compose file does not name the variable (see *The proxies in front of the app*).
- No request through a running Hub's Tailscale serve has reached this build yet. The names
  above are the ones CI-Hub's code writes, and the tests run the server with that env.
