/**
 * Home's state and what Places does (docs/factory/29-footprint-redesign/0004): which places there are, the one Home
 * shows, what each holds, the scans this phone hasn't sent and the ones with no place. It draws Home (./home.ts) and opens
 * Places, New place and Move (./places.ts). It saves what a place's Details changes (./place-details.ts) and deletes
 * a place (0005).
 *
 * The place Home shows is the scanner's selected place: src/main.ts owns it and hands over `selected` and `select`.
 * Everything that reads the network goes through src/project/place-list.ts and src/ui/server-library.ts.
 */
import { capturePlaceRequest, noteStaticScanSite } from '../../shared/api-base.ts'
import type { GeoPose, PlaceArea, Project, WorldProject } from '../../world/types.ts'
import { hasGeoPose } from '../../world/geo.ts'
import { homeModel, NO_ROOM_ID, placeMarks, suggestedFixes, type HomeModel, type HomeRoom, type WaitingScan } from '../../project/home-model.ts'
import { FloorReader, floorScans, homeFloors, type FloorScan, type HomeFloors } from '../../project/home-plan.ts'
import { roomModel, type InventoryThing, type RoomThing } from '../../project/room-model.ts'
import type { RoomTiles } from '../../project/room-plan.ts'
import { homeThings, thingToCheck, type HomeThing } from '../../project/home-things.ts'
import type { ServerStages } from '../../shared/server-capabilities.ts'
import type { PlaceListFailure } from '../../project/frame-sync.ts'
import { missingScanRoute, noteServerAnswered, serverAnswered, serverAnsweredAt, serverProblem, type ServerProblem } from '../../project/server-problem.ts'
import type { ServerCheck } from '../server-setting.ts'
import { panelRoomCount } from '../../viewer/home-panel-model.ts'
import { canDeletePlace, canEditPlace, createPlace, deletePlace, listPlaces, moveScans, PLACE_KIND_BY_WORD, typeWord, UNASSIGNED_PLACE_ID } from '../../project/place-list.ts'
import { PLACE_NEEDS_CONNECTION, readCreatedPlace } from '../../project/frame-sync.ts'
import type { ProjectStore } from '../../project/project-store.ts'
import { type NewRoom, waitingRoomsNamedTwice, withRoom } from '../../project/new-room.ts'
import { putPlaceChange, type PlaceSend } from '../../project/place-write.ts'
import { headsetBrowser, placeVrEditor, readPlaceLocations, readPlaceScans, readPlaceWorld } from '../server-library.ts'
import { confirmSheet } from './confirm.ts'
import type { Home, HomeState, HomeThingsState } from './home.ts'
import { HOME_COPY, placeMeta, SHARED_ROLE_WORDS, THINGS_COPY } from './home-copy.ts'
import { h } from './dom.ts'
import { fpList } from './row.ts'
import { openSheet, type SheetHandle } from './sheet.ts'
import { thingRows, type ThingAnswer } from './thing-rows.ts'
import { openPlaceNameSheet, type PlaceDetailsHandlers, type PlaceDetailsView } from './place-details.ts'
import type { PlacedRoom } from './footprint.ts'
import { openMoveOlder, openNewPlace, openPlacesPage, openPlaceSwitcher, type PlaceCard, type PlacesHandlers, type PlacesPage, type PlaceSwitcher, type PlacesView } from './places.ts'
import type { ProjectLocationEntry } from '../../viewer/geomap.ts'
import { openRoomPage, type RoomPage, type RoomPageHandlers, type RoomPageView } from './room-page.ts'
import { notChanged, ROOM_COPY, roomRemoved } from './room-copy.ts'
import { deletePlaceBody, deletePlaceTitle, PLACE_SETTINGS_COPY, placeDeletedText, placeNotDeletedText } from './settings-copy.ts'
import { showToast, type ToastOptions } from './toast.ts'
import { LINE_UP_COPY, linedUpWith, placedByHand } from './view-copy.ts'

/** The place Home shows before a first save creates one. */
export const FIRST_PLACE_NAME = 'Home'

/** Words for a place that couldn't be made, as today's form says them. */
export const PLACE_NOT_SAVED = 'Could not save this place. Try again.'

export interface HomeScreenOptions {
  doc?: Document
  home: Home
  /** The place Home shows: the scanner's selected place. */
  selected(): Project | null
  /** Makes `project` the place Home shows and the walk scans into. */
  select(project: Project | null): void
  /** The place to open with none chosen, of the ones the server just listed. Null leaves it to the person. */
  placeToOpen?: (places: readonly Project[]) => Promise<Project | null>
  /** Whether a server is set at all. */
  noServer(): boolean
  /**
   * The server as Home's card says it (A33): the phone's connection, what `GET /health` finds when the places couldn't be
   * read, whether Settings can change the address and the address itself.
   */
  server(): { online: boolean, addressCanChange: boolean, address: string }
  checkServer(): Promise<ServerCheck>
  /** Signs in again at that server, as Home's card does. `redirected` is `ServerProblem`'s. */
  signIn?(redirected?: boolean): void
  /** Whether this phone can scan as you walk. */
  live(): boolean
  /** Whether the server builds rooms from Tripod, Video and Photos. */
  rebuilds(): Promise<'yes' | 'no' | 'unknown'>
  /** The server's short name (beta-red). */
  serverName(): string
  /** The scans this phone keeps and hasn't sent, by place and room. */
  waiting(): Promise<WaitingScan[]>
  /** Whether a scan made now, with no answer from the server, is sent once it answers. Absent: yes. */
  sendsLater?(): boolean
  /** The rooms those scans bring, which their places may not have yet. */
  waitingRooms?: () => Promise<readonly NewRoom[]>
  /** `POST /projects` with this body, never queued; null when it couldn't be sent or `signal` gave up on it. */
  sendNewPlace(body: string, signal?: AbortSignal): Promise<Response | null>
  /** A PATCH to this path with an empty body; null when it couldn't be sent. */
  patch(path: string): Promise<Response | null>
  /** Runs each time the switcher opens. */
  opened?: () => void
  /** Where a new place is: the phone's fix as a pose, or null with no fix. */
  newPlacePose?: () => GeoPose | null
  /** `PUT /projects/:id` with this Place, never queued; null when it couldn't be sent. */
  putPlace: PlaceSend
  /** A DELETE to this path, never queued; null when it couldn't be sent. */
  remove(method: 'DELETE', path: string): Promise<Response | null>
  /** Settings, from Places' bar. */
  settings?(): void
  /** The editor on a place, for what Details doesn't edit on the phone. */
  openEditor(projectId: string): void
  /** The Room page (0011): a JSON POST to the server, as the editor sends its jobs and comments. */
  post?(path: string, body: unknown): Promise<Response | null>
  /** The place's inventory (`GET /worlds/:slug/inventory`), or null when it can't be read. */
  readInventory?(projectId: string): Promise<InventoryThing[] | null>
  /** What the server makes (`serverStages`), or null when it didn't say. */
  stages?(): Promise<ServerStages | null>
  /**
   * The editor on one scan of the place, to line it up with `edit`. `view` adds the 3D view's own query: `place`,
   * `name` and `from` for Place it, `add` for Add a thing (0012).
   */
  openScan?(projectId: string, scanId: string | null, edit?: boolean, view?: Readonly<Record<string, string>>): void
  /**
   * Names the open Room page in the address (`/?project=<id>&room=<areaId>`, as the 3D view's Back does) before it goes
   * to the editor, so the browser's Back comes back to the page.
   */
  roomInAddress?(projectId: string, roomId: string): void
  /**
   * A room whose page opens once Home has read its place: the 3D view's Back, `/?project=<id>&room=<areaId>` (0012), or
   * the room a walk was just saved into (A17).
   */
  startingWalk?: () => boolean
  roomFirst?: { projectId: string, roomId: string } | null
  /** A place whose Details open once Home has read it: Back from the editor Details opened (0005). */
  placeSettingsFirst?: { projectId: string } | null
  /** Photos for 3D: whether they are on and the Room page's Turn on, which asks first, for a walk that sent none (A18). */
  photosFor3d?: { on(): boolean, turnOn(): Promise<void> }
  /** What that save has to say, over the page it opens (A17c). Said once, when the place has been read. */
  savedNews?: Pick<ToastOptions, 'message' | 'kind'> | null
  /** Called once after that, with the place Home then shows. */
  savedSaid?(place: Project): void
  /**
   * A move Line up by hand saved (A26, 0013), from `&placed=<scanId>&patch=<patchId>&match=<scanId>` on the address: Home
   * says it once it has read the place, with Undo while the patch is known.
   */
  placedFirst?: PlacedFirst | null
  /** Share (A29, 0015) for a place: from its page, or on the lead scan of the room it was opened from. */
  share?(place: Project, scanId: string | null, canEdit: boolean): void
  /** Ask an AI about the place, from Home (A30). */
  askAi?(place: Project): void
  /** Ask an AI (A30): the person's own, with a key to this place. */
  ownAi?(place: Project): void
  /** A walk in the place whose Finish names the room `name`. */
  scanAgain?(name: string | null): void
  download?(filename: string): void
  /** An object URL for a keyframe the inventory names, or null. */
  loadPhoto?(url: string): Promise<string | null>
  /** The address of a scan's first picture (`GET /worlds/:slug/frames/:scanId`), or null when it has none (0014). */
  firstFrame?(projectId: string, scanId: string): Promise<string | null>
  /**
   * The floor a scan saw, from its model, for the Room page's rough plan, or null when there is none to draw. With
   * `placement` it is where the scan stands in the place, for Home's plan.
   */
  roomTiles?(filename: string, placement?: readonly number[] | null): Promise<RoomTiles | null>
  /** The spots of a tripod capture kept on this phone (A27f, 0014): 0 for none. */
  tripodKept?(): Promise<number>
  /** Whether this is a headset's browser, for Edit this place in VR. `headsetBrowser` when absent; tests pass their own. */
  headset?(): Promise<boolean>
}

/** What Line up by hand's Done or Accept left on the address (A26, 0013). */
export interface PlacedFirst {
  projectId: string
  /** The scan that was moved. */
  scanId: string
  /** The patch that moved it, which Undo reverts; null when the save was queued offline and has none yet. */
  patchId: string | null
  /** The lined-up scan it was matched to, or null when it was placed by hand. */
  matchedScanId: string | null
}

export interface HomeScreen {
  /** The phone's store of places, once it is open. */
  setStore(store: ProjectStore): void
  forgetAccount(): void
  /** Draws Home from what is known. */
  render(): void
  /** Reads the places, the shown place's world, the unsent scans and the ones with no place again, then draws. */
  refresh(): Promise<void>
  /**
   * Opens Places. For something that needs a place first it is a sheet to pick one from: `onChosen` runs once a place
   * was opened, `onDismiss` when it was left without one.
   */
  openSwitcher(options?: { onChosen?: () => void, onDismiss?: () => void }): void
  /** The rooms Home shows now. */
  rooms(): HomeRoom[]
  /** Share for the place Home shows. */
  share(): void
  askAi(): void
  ownAi(): void
  /** The editor on the shown place: on its one room's scan, or on all of it. */
  edit(): void
  newPlace(): void
  /** Home is Places, with none chosen: what each place holds is read while it is. */
  placesShown(shown: boolean): void
  /** What a place in Places does. */
  readonly places: PlacesHandlers
  /** What the shown place's Details does. */
  readonly details: PlaceDetailsHandlers
  /**
   * Finish's Change (0009): the switcher over the Finish sheet, on the walk's place. Resolves with the place picked for
   * this walk, or null when none was. Home's place stays as it is.
   */
  pickPlace(current: Project | null): Promise<Project | null>
  /** The place a first save makes (0009): Home, of the type Home. Null when it couldn't be made, or `signal` gave up on it. */
  createHome(signal?: AbortSignal): Promise<Project | null>
  /**
   * A new room in a place, now: the place with one more area, a room under its site, written whole. For Tripod, Video and
   * Photos, whose requests name a room the server has (0014). A walk's room goes with its scan (src/project/new-room.ts).
   * Resolves with the place as saved, or null when it couldn't be written.
   */
  addRoom(place: Project, area: PlaceArea): Promise<Project | null>
  /** The Room page (A18, 0011) for one of Home's rooms. */
  openRoom(room: HomeRoom): void
  /**
   * The room a tripod capture, a video or photos were sent into (0014): Home shows its place, reads it again and opens
   * the room's page. False when there is no such room to open: the place couldn't be read back.
   */
  showRoom(place: Project, roomId: string | null): Promise<boolean>
  /** A thing on Things or in the search (A23): its sheet in its room's 3D view, or its room's page when its spot wasn't found. */
  openThing(thing: HomeThing): void
  /** Things > Check these (A23): a sheet with the Room page's rows to check, for every room. */
  openCheckThese(): void
}

/** A Place as a whole-record PUT sends it: what this account may do with it is the server's answer, not the Place's. */
function withoutAccess(place: Project): Project {
  const { access: _access, ...rest } = place
  return rest
}

/** The role's words on a place somebody else shared with the signed-in account; null on its own. */
function sharedRole(place: Project): string | null {
  return place.access && !place.access.owned ? SHARED_ROLE_WORDS[place.access.role] ?? null : null
}

/** When a place's newest scan was made, or null with none dated. */
function newestOf(world: WorldProject | null): number | null {
  const times = (world?.scans ?? []).map((scan) => Date.parse(scan.capturedAt ?? '')).filter(Number.isFinite)
  return times.length ? Math.max(...times) : null
}

export function createHomeScreen(options: HomeScreenOptions): HomeScreen {
  const doc = options.doc ?? document
  let store: ProjectStore | null = null
  let places: Project[] = []
  let offline = false
  /** Why the places couldn't be read and what the server's health says when it was asked. */
  let failure: PlaceListFailure | null = null
  let check: ServerCheck | null = null
  /** Each place's world, once read; null when it couldn't be read. Absent while unread. */
  const worlds = new Map<string, WorldProject | null>()
  /** The places whose world was asked for last and met a sign-in. */
  const signedOutOf = new Set<string>()
  let waiting: WaitingScan[] = []
  /** The rooms the waiting scans bring, as the place list last read them (`options.waitingRooms`). */
  let owedRooms: readonly NewRoom[] = []
  let olderIds: string[] = []
  let rebuilds: 'yes' | 'no' | 'unknown' = 'unknown'
  let switcher: PlaceSwitcher | null = null
  let placesPage: PlacesPage | null = null
  /** Home is the list of places, with none chosen. */
  let placesOnHome = false
  /** The place being deleted. */
  let deleting: string | null = null
  let reading = 0
  let roomPage: RoomPage | null = null
  let roomId: string | null = null
  let inventory: { projectId: string, rows: InventoryThing[] | null } | null = null
  /** Each place's things (A23): the server's once read, else the phone's copy. */
  const things = new Map<string, HomeThingsState>()
  /** The place's things with their rooms, which Home, the Room page and Places count. Null until they are read. */
  const filed = (place: Project | null): readonly { roomId: string }[] | null => (place ? things.get(place.projectId)?.things ?? null : null)
  /** The rooms' floors, read from their walks' models for Home's plan and footprints (0009). */
  const floors = options.roomTiles
    ? new FloorReader((filename, placement) => options.roomTiles!(filename, placement), () => {
        options.home.drawFloors(floorsNow())
        if (placesOnHome) options.home.drawPlaces(view())
        const planOf = (id: string): PlacedRoom[] => cardPlan(places.find((place) => place.projectId === id) ?? options.selected())
        switcher?.drawPlans(planOf)
        placesPage?.drawPlans(planOf)
      })
    : null
  /** The places whose plan has been drawn: a room added to one joins it without the rest going away first. */
  const planned = new Set<string>()
  let checkSheet: { sheet: SheetHandle, draw(): void } | null = null
  let thingsLoading = false
  let stages: ServerStages | null = null
  let tripodSpots = 0
  /** Asked once: whether this browser can start a VR session (Edit this place in VR). */
  const onHeadset = (options.headset ?? headsetBrowser)().catch(() => false)
  let headset = false

  /** What Home knows of a place. One whose world is still being read has none yet; offline or unreadable, its rooms by name. */
  const modelOf = (place: Project | null): HomeModel | null => {
    const world = place ? worlds.get(place.projectId) : null
    return place && world === undefined && !offline ? null : homeModel(place, world ?? null, waiting, filed(place))
  }

  /** The walks a place's rooms stand on. */
  const walksOf = (place: Project | null): FloorScan[] => {
    const world = place ? worlds.get(place.projectId) : null
    const model = modelOf(place)
    return model && world ? floorScans(model, world) : []
  }

  /** The floors to read: the shown place's. With the places listed, the ones on the other places' plans too (A08). */
  const walksWanted = (): FloorScan[] => [
    ...walksOf(options.selected()),
    ...(switcher?.sheet.open || placesPage?.open || placesOnHome ? places.flatMap((place) => walksOf(place).filter((walk) => walk.onPlan)) : []),
  ]

  const readFloors = (again = false): void => {
    if (!offline && !options.noServer()) floors?.want(walksWanted(), again)
  }

  /** A place's plan on its card in Places, once its floors are read. */
  const cardPlan = (place: Project | null): PlacedRoom[] => {
    const walks = floors ? walksOf(place).filter((walk) => walk.onPlan) : []
    if (!floors || walks.some((walk) => floors.of(walk) === undefined)) return []
    return homeFloors(walks, (walk) => floors.of(walk), [], false).plan
  }

  /**
   * The shown place's floors, as far as they are read. The plan is drawn once they all are, so it doesn't change its
   * size under the reader with each room; the footprints come as they are read.
   */
  const floorsNow = (): HomeFloors | null => {
    const place = options.selected()
    const walks = floors ? walksOf(place) : []
    if (!floors || !place || walks.length === 0) return null
    const reading = !offline && walks.some((walk) => walk.onPlan && floors.of(walk) === undefined)
    if (!reading && !offline) planned.add(place.projectId)
    return homeFloors(walks, (walk) => floors.of(walk), things.get(place.projectId)?.things ?? [], reading && !planned.has(place.projectId))
  }

  const problemNow = (): ServerProblem | null => {
    const server = options.server()
    return serverProblem({
      noServer: options.noServer(),
      failure,
      check,
      online: server.online,
      addressCanChange: server.addressCanChange,
      lastAnswerAt: serverAnsweredAt(server.address),
      waiting: waiting.some((scan) => scan.sending) ? 0 : waiting.filter((scan) => scan.waits).length,
    })
  }

  const state = (): HomeState => {
    const place = options.selected()
    // With places to open and none chosen, Home asks for one: No rooms yet would be said of a place nobody has.
    const choose = place === null && places.length > 0
    const model = choose ? null : modelOf(place)
    return {
      placeName: place?.name ?? (choose ? HOME_COPY.choosePlace : FIRST_PLACE_NAME),
      model,
      offline,
      noServer: options.noServer(),
      problem: problemNow(),
      serverAddress: options.server().address,
      sendsLater: options.sendsLater?.() ?? true,
      live: options.live(),
      rebuilds,
      serverName: options.serverName(),
      placeActions: place !== null && !options.noServer(),
      canShare: place !== null && options.share !== undefined && (canEditPlace(place) || (model?.rooms.length ?? 0) > 0),
      canAsk: place !== null && options.askAi !== undefined && canEditPlace(place),
      canEdit: place !== null && canEditPlace(place),
      places: view(),
      details: place !== null && !options.noServer() ? detailsView(place) : null,
      vrEditor: placeVrEditor(place, headset),
      things: place ? things.get(place.projectId) ?? null : null,
      floors: floorsNow(),
      tripodKept: tripodSpots,
    }
  }

  const detailsView = (place: Project): PlaceDetailsView => {
    const world = worlds.get(place.projectId) ?? null
    const model = homeModel(place, world, waiting, filed(place))
    const parent = place.parentProjectId
      ? places.find((candidate) => candidate.projectId === place.parentProjectId)?.name ?? place.buildingName ?? null
      : null
    return {
      name: place.name,
      type: typeWord(place),
      address: place.address?.trim() || null,
      notes: place.notes?.trim() || null,
      things: model.things,
      scans: world?.scans.length ?? null,
      lastScanned: newestOf(world),
      added: place.createdAt > 0 ? place.createdAt : null,
      role: sharedRole(place),
      onMap: Boolean(place.georeference || place.geoPose),
      scanOnMap: (world?.scans ?? []).some((scan) => hasGeoPose(scan.geoPose)),
      parent,
      // The rooms the editor's panel lists, the ones nobody has scanned yet included, as its Place settings counts them.
      // A room a walk waits on this phone to bring is counted once when another room listed has its name. The walk is
      // filed in that room when it is sent.
      rooms: panelRoomCount(place, model, (listed) => waitingRoomsNamedTwice(place, owedRooms, listed)),
      marks: placeMarks(place, world),
      fixes: world ? suggestedFixes(world) : null,
      canEdit: canEditPlace(place),
      canDelete: canDeletePlace(place),
      canShareWithAi: options.ownAi !== undefined && canEditPlace(place) && model.rooms.length > 0 && !offline,
      deleting: deleting === place.projectId,
    }
  }

  const roomView = (): RoomPageView | null => {
    const place = options.selected()
    if (!place || roomId === null) return null
    const world = worlds.get(place.projectId)
    const rows = inventory?.projectId === place.projectId ? inventory.rows : null
    const model = roomModel({ place, world: world ?? null, roomId, waiting, inventory: rows, filed: filed(place), stages })
    if (!model) return null
    const signedOut = problemNow()?.kind === 'sign-in' || signedOutOf.has(place.projectId)
    return {
      model,
      placeName: place.name,
      serverName: options.serverName(),
      offline: (offline || world === null) && (signedOut ? 'sign-in' : true),
      canTryAgain: options.server().online,
      thingsLoading,
      canEdit: canEditPlace(place),
      photosOn: options.photosFor3d?.on() ?? false,
      now: Date.now(),
    }
  }

  const render = (): void => {
    options.home.update(state())
    readFloors()
    switcher?.update(view())
    placesPage?.update(view())
    if (checkSheet?.sheet.open) checkSheet.draw()
    if (roomPage?.open) {
      const next = roomView()
      // A room that is gone (deleted elsewhere, or its place changed) closes its page.
      if (next) roomPage.update(next)
      else roomPage.close()
    }
  }

  const card = (place: Project): PlaceCard => {
    const model = homeModel(place, worlds.get(place.projectId) ?? null, waiting, filed(place))
    const rooms = model.rooms.length
    const unsent = waiting.filter((scan) => scan.projectId === place.projectId).length
    // A shared place gives its role's words, and its rooms alone (A08).
    const role = sharedRole(place)
    const meta = placeMeta(rooms, role ? null : model.things)
    return { projectId: place.projectId, name: place.name, meta, waiting: unsent, empty: rooms === 0, plan: cardPlan(place), canEdit: canEditPlace(place), canDelete: canDeletePlace(place), ...(role ? { role } : {}) }
  }

  const view = (): PlacesView => {
    const current = options.selected()
    // The place Home shows is listed even when the list couldn't be read.
    const listed = current && !places.some((place) => place.projectId === current.projectId) ? [current, ...places] : places
    return { cards: listed.map(card), current: current?.projectId ?? null, ...(listed.length > 0 ? {} : { firstPlace: FIRST_PLACE_NAME }), older: olderIds.length }
  }

  const readWorld = async (projectId: string): Promise<void> => {
    const read = await readPlaceWorld(projectId)
    worlds.set(projectId, read.ok ? read.value : null)
    if (!read.ok && read.problem === 'sign-in') signedOutOf.add(projectId)
    else signedOutOf.delete(projectId)
  }

  const refresh = async (): Promise<void> => {
    const run = ++reading
    if (options.noServer()) {
      places = []
      offline = false
      failure = null
      check = null
      olderIds = []
      render()
      return
    }
    // The rooms the places were drawn with, kept for Place settings' count.
    const readRooms = options.waitingRooms
    let owed: readonly NewRoom[] = []
    const listing = await listPlaces(store, undefined, readRooms && (async () => (owed = await readRooms())))
    if (run !== reading) return
    const previous = options.selected()
    if (previous && !listing.places.some(place => place.projectId === previous.projectId)) clearAccountView(listing.offline ? null : listing.places)
    places = listing.places
    owedRooms = owed
    offline = listing.offline
    failure = listing.failure
    switcher?.update(view())
    // The card says when the server last answered.
    const server = options.server()
    if (serverAnswered(failure)) noteServerAnswered(server.address, Date.now())
    if (!failure || failure.status === 401 || !server.online) check = null
    else if (check === null) render()
    const checked = failure && failure.status !== 401 && server.online ? options.checkServer() : Promise.resolve(null)
    if (options.selected() === null && !offline) {
      const own = await options.placeToOpen?.(places) ?? null
      if (run !== reading) return
      if (own && options.selected() === null) options.select(own)
    }
    // The place Home shows, as the list has it now: a rename elsewhere is read here.
    const current = options.selected()
    const fresh = current ? places.find((place) => place.projectId === current.projectId) : undefined
    if (fresh && fresh !== current) options.select(fresh)
    const [found, , unsent, older, builds, kept, vr] = await Promise.all([
      checked,
      current && !offline ? readWorld(current.projectId) : Promise.resolve(),
      options.waiting().catch(() => [] as WaitingScan[]),
      offline ? Promise.resolve(null) : readPlaceScans(UNASSIGNED_PLACE_ID),
      options.rebuilds().catch(() => 'unknown' as const),
      options.tripodKept ? options.tripodKept().catch(() => 0) : Promise.resolve(0),
      onHeadset,
    ])
    if (run !== reading) return
    check = found
    if (found === 'not-scan' && missingScanRoute(failure?.status) && !server.addressCanChange && serverAnsweredAt(server.address) === null) noteStaticScanSite()
    waiting = unsent
    tripodSpots = kept
    headset = vr
    if (older) olderIds = older.ok ? older.value.scans.map((scan) => scan.scanId) : olderIds
    rebuilds = builds
    render()
    readFloors(true)
    openRoomFirst()
    openPlaceSettingsFirst()
    saySaved()
    sayPlacedFirst()
    // Things in Home (A23): the phone's copy at once, the server's once it answers.
    if (current && (state().model?.rooms.length ?? 0) > 0) void readThings(current)
  }

  // The 3D view's Back names a room: its page opens once the place it is in has been read. Only in that place.
  let roomFirst = options.roomFirst ?? null
  const openRoomFirst = (): void => {
    const owed = roomFirst
    const current = options.selected()
    const rooms = state().model?.rooms
    if (!owed || !current || !rooms) return
    roomFirst = null
    if (options.startingWalk?.()) return
    const room = current.projectId === owed.projectId ? rooms.find((row) => row.id === owed.roomId) : undefined
    if (room) openRoom(room)
  }

  // Back from the editor that Details opened: Details again, once its place has been read. Only in that place. A touch or
  // key press before that read lands drops it: Scan a room, Places or another tab is the person's own then.
  let placeSettingsFirst = options.placeSettingsFirst ?? null
  if (placeSettingsFirst) {
    const movedOn = (): void => { placeSettingsFirst = null }
    doc.addEventListener('pointerdown', movedOn, { capture: true, once: true })
    doc.addEventListener('keydown', movedOn, { capture: true, once: true })
  }
  const openPlaceSettingsFirst = (): void => {
    const owed = placeSettingsFirst
    const current = options.selected()
    if (!owed || !current) return
    placeSettingsFirst = null
    if (current.projectId === owed.projectId) options.home.showList('details')
  }

  // The room a walk was saved into has opened by now, so its toast is over the room's page (A17c).
  let savedNews = options.savedNews ?? null
  let savedSaid = options.savedSaid ?? null
  const saySaved = (): void => {
    const place = options.selected()
    if (savedSaid && place) {
      savedSaid(place)
      savedSaid = null
    }
    if (!savedNews) return
    showToast(doc, savedNews)
    savedNews = null
  }

  // Line up by hand's Done (A26): Bedroom placed by hand, or lined up with Hall, with Undo. Only in that place.
  let placedFirst = options.placedFirst ?? null
  const sayPlacedFirst = (): void => {
    const owed = placedFirst
    const current = options.selected()
    const world = current ? worlds.get(current.projectId) : undefined
    const rooms = state().model?.rooms
    if (!owed || !current || !world || !rooms) return
    placedFirst = null
    if (current.projectId !== owed.projectId) return
    const ids = new Set(rooms.map((room) => room.id))
    const roomName = (scanId: string): string => {
      const scan = world.scans.find((row) => row.scanId === scanId)
      const id = scan?.areaId && ids.has(scan.areaId) ? scan.areaId : NO_ROOM_ID
      return rooms.find((room) => room.id === id)?.name ?? HOME_COPY.noRoom
    }
    const room = roomName(owed.scanId)
    const message = owed.matchedScanId ? linedUpWith(room, roomName(owed.matchedScanId)) : placedByHand(room)
    const patchId = owed.patchId
    const post = options.post
    showToast(doc, {
      message,
      kind: 'ok',
      ...(patchId && post
        ? {
            action: {
              label: LINE_UP_COPY.undo,
              run: () => {
                void (async () => {
                  const path = `/worlds/${encodeURIComponent(`project-${current.projectId}`)}/patches/revert`
                  const response = await post(path, { scanId: owed.scanId, patchId })
                  if (!response?.ok) showToast(doc, { message: notChanged(options.serverName()), kind: 'err' })
                  await readWorld(current.projectId)
                  render()
                })()
              },
            },
          }
        : {}),
    })
  }

  const open = (place: Project): void => {
    options.select(place)
    render()
    const things = (): void => {
      if ((state().model?.rooms.length ?? 0) > 0) void readThings(place)
    }
    if (!worlds.has(place.projectId) && !offline) {
      void readWorld(place.projectId).then(() => {
        render()
        things()
      })
    } else things()
  }

  /** Reads what each place holds, for the ones not read yet, so their cards fill in. */
  const readPlaces = (): void => {
    readFloors()
    if (offline) return
    const unread = places.filter((place) => !worlds.has(place.projectId)).slice(0, 12)
    if (unread.length > 0) void Promise.all(unread.map((place) => readWorld(place.projectId))).then(render)
  }

  const placeListed = (projectId: string): Project | null => {
    const current = options.selected()
    return places.find((item) => item.projectId === projectId) ?? (current?.projectId === projectId ? current : null)
  }

  /** New place, over the list it was pressed in. `made` runs once it is saved and open. */
  const newPlace = (made?: () => void): void => {
    openNewPlace({
      doc,
      save: async (name, word) => {
        const saved = await createPlace(name, PLACE_KIND_BY_WORD[word] ?? 'other', options.sendNewPlace, store, options.newPlacePose?.() ?? null)
        if (!saved.ok) return saved.reason === 'needs-connection' ? PLACE_NEEDS_CONNECTION : PLACE_NOT_SAVED
        // Discard an older listing that cannot include this new place.
        reading++
        places = [saved.place, ...places.filter((place) => place.projectId !== saved.place.projectId)]
        worlds.set(saved.place.projectId, null)
        open(saved.place)
        made?.()
        void refresh()
        return null
      },
    })
  }

  /** Move N older scans, over the list it was pressed in. */
  const moveOlder = (): void => {
    const ids = [...olderIds]
    openMoveOlder({
      doc,
      count: ids.length,
      cards: view().cards,
      current: options.selected()?.projectId ?? null,
      move: async (projectId) => {
        const moved = await moveScans(ids, projectId, options.patch)
        if (moved > 0) worlds.delete(projectId)
        await refresh()
      },
    })
  }

  const openListed = (projectId: string): void => {
    const place = placeListed(projectId)
    if (place && place.projectId !== options.selected()?.projectId) open(place)
  }

  const placesHandlers: PlacesHandlers = {
    open: openListed,
    details: (projectId) => {
      openListed(projectId)
      placesPage?.close()
      options.home.showList('details')
    },
    rename: (projectId) => {
      const place = placeListed(projectId)
      if (place) openPlaceNameSheet(doc, place.name, (name) => writePlace((base) => ({ ...base, name }), true, placeListed(projectId)))
    },
    remove: (projectId) => { void removePlace(placeListed(projectId)) },
    move: moveOlder,
    // The server's map of the places counts their registration and their scans' fixes. Without it, each place's own pin.
    locations: async () => {
      const read = offline ? null : await readPlaceLocations()
      if (read?.ok) return read.value
      return places.map((place): ProjectLocationEntry => {
        const at = place.georeference?.origin ?? place.geoPose
        return { projectId: place.projectId, name: place.name, lat: at?.lat ?? null, lng: at?.lng ?? null, address: place.address ?? null, capturedAt: null, scanCount: 0 }
      })
    },
  }

  const openPlaces = (): void => {
    if (placesPage?.open) return
    options.opened?.()
    const settings = options.settings
    placesPage = openPlacesPage({
      doc,
      view: view(),
      handlers: placesHandlers,
      onNewPlace: () => newPlace(() => placesPage?.close()),
      ...(settings ? { actions: [{ icon: 'settings' as const, label: HOME_COPY.settings, iconOnly: true, onClick: () => settings() }] } : {}),
      onClose: () => {
        placesPage = null
        readFloors()
      },
    })
    readPlaces()
    if (!options.startingWalk?.()) void refresh().then(() => { if (placesPage?.open) readPlaces() })
  }

  const openSwitcher = (opened: { onChosen?: () => void, onDismiss?: () => void } = {}): void => {
    if (!opened.onChosen && !opened.onDismiss) {
      openPlaces()
      return
    }
    if (switcher?.sheet.open) return
    options.opened?.()
    let chosen = false
    switcher = openPlaceSwitcher({
      doc,
      view: view(),
      onOpen: (projectId) => {
        const place = placeListed(projectId)
        if (!place) return
        chosen = true
        open(place)
        switcher?.sheet.close()
      },
      onNewPlace: () => {
        newPlace(() => {
          chosen = true
          switcher?.sheet.close()
        })
      },
      onMove: moveOlder,
      onClose: () => {
        switcher = null
        if (chosen) opened.onChosen?.()
        else opened.onDismiss?.()
        // The other places' plans are for these cards alone.
        readFloors()
      },
    })
    readPlaces()
    if (!options.startingWalk?.()) void refresh().then(() => { if (switcher?.sheet.open) readPlaces() })
  }

  /** Writes a change to a place, the one Home shows by default. Resolves with the words for the sheet, or null once it is saved. */
  const writePlace = async (change: (place: Project) => Project, retryOnConflict = true, place = options.selected()): Promise<string | null> => {
    const current = capturePlaceRequest()
    if (!place || !current()) return PLACE_SETTINGS_COPY.notSaved
    // Never replay a room removal over a newer version that wasn't in the confirmation.
    const response = retryOnConflict
      ? await putPlaceChange(options.putPlace, place, (base) => withoutAccess(change(base)))
      : await options.putPlace({ ...withoutAccess(change(place)), expectedUpdatedAt: place.updatedAt })
    const saved = response ? await readCreatedPlace(response) : null
    if (!current() || !saved?.ok || saved.place.projectId !== place.projectId) return PLACE_SETTINGS_COPY.notSaved
    // The server's record, with what this account may do with it as the list said.
    const next: Project = { ...saved.place, ...(place.access ? { access: place.access } : {}) }
    // A list read sent before this write holds the place as it was and would put it back, so that read is dropped.
    reading++
    places = places.map((candidate) => (candidate.projectId === next.projectId ? next : candidate))
    await store?.updateProject({ ...next }).catch(() => undefined)
    if (!current()) return PLACE_SETTINGS_COPY.notSaved
    if (options.selected()?.projectId === next.projectId) options.select(next)
    render()
    return null
  }

  const details: PlaceDetailsHandlers = {
    rename: (name) => writePlace((base) => ({ ...base, name })),
    setType: (word) => writePlace((base) => ({ ...base, placeKind: PLACE_KIND_BY_WORD[word] ?? 'other' })),
    // The server drops what a whole-record write leaves out, so an emptied one is taken away.
    setAddress: (address) => writePlace((base) => ({ ...base, address: address || undefined })),
    setNotes: (notes) => writePlace((base) => ({ ...base, notes: notes || undefined })),
    show: (list) => options.home.showList(list),
    openEditor: () => {
      const place = options.selected()
      if (place) options.openEditor(place.projectId)
    },
    ownAi: () => {
      const place = options.selected()
      if (place) options.ownAi?.(place)
    },
    deletePlace: () => { void removePlace() },
  }

  const removePlace = async (place = options.selected()): Promise<void> => {
    const current = capturePlaceRequest()
    if (!place || deleting || !canDeletePlace(place)) return
    const openedOn = options.server().address
    const yes = await confirmSheet(doc, {
      title: deletePlaceTitle(place.name),
      body: deletePlaceBody(options.serverName()),
      action: PLACE_SETTINGS_COPY.deletePlace,
    })
    if (!yes || deleting || !current()) return
    deleting = place.projectId
    render()
    const result = await deletePlace(place.projectId, (method, path) => {
      const listed = placeListed(place.projectId)
      if (!listed || !canDeletePlace(listed) || options.server().address !== openedOn) {
        return Promise.resolve(null)
      }
      return options.remove(method, path)
    }, async () => {
      const [unsent, frame] = await Promise.all([options.waiting(), store?.getPendingFrame(place.projectId)])
      return !!frame || unsent.some((scan) => scan.projectId === place.projectId)
    })
    deleting = null
    if (!current()) return
    if (!result.ok) {
      // The server may have newer membership than the last read.
      worlds.delete(place.projectId)
      showToast(doc, { message: placeNotDeletedText(place.name, result.reason), kind: 'err' })
      void refresh()
      return
    }
    await store?.forgetProjectMirror(place.projectId).catch(() => undefined)
    if (!current()) return
    places = places.filter((candidate) => candidate.projectId !== place.projectId)
    worlds.delete(place.projectId)
    if (options.selected()?.projectId === place.projectId) options.select(places[0] ?? null)
    render()
    showToast(doc, { message: placeDeletedText(place.name), kind: 'ok' })
    void refresh()
  }

  /** A place the server just made, listed first. */
  const listNew = (place: Project): void => {
    places = [place, ...places.filter((candidate) => candidate.projectId !== place.projectId)]
    worlds.set(place.projectId, null)
  }

  const pickPlace = (current: Project | null): Promise<Project | null> => new Promise((resolve) => {
    let picked: Project | null = null
    const listed = (): Project[] => (current && !places.some((place) => place.projectId === current.projectId) ? [current, ...places] : places)
    const pickView = (): PlacesView => ({
      cards: listed().map(card),
      current: current?.projectId ?? null,
      ...(current ? {} : { firstPlace: FIRST_PLACE_NAME }),
      // Moving older scans is Home's, not a save's.
      older: 0,
    })
    const picker = openPlaceSwitcher({
      doc,
      view: pickView(),
      onOpen: (projectId) => {
        picked = listed().find((place) => place.projectId === projectId) ?? null
        picker.sheet.close()
      },
      onNewPlace: () => {
        openNewPlace({
          doc,
          save: async (name, word) => {
            const made = await createPlace(name, PLACE_KIND_BY_WORD[word] ?? 'other', options.sendNewPlace, store, options.newPlacePose?.() ?? null)
            if (!made.ok) return made.reason === 'needs-connection' ? PLACE_NEEDS_CONNECTION : PLACE_NOT_SAVED
            listNew(made.place)
            picked = made.place
            picker.sheet.close()
            void refresh()
            return null
          },
        })
      },
      onMove: () => {},
      onClose: () => resolve(picked),
    })
    // As openSwitcher reads them again.
    void refresh().then(() => picker.update(pickView()))
  })

  const createHome = async (signal?: AbortSignal): Promise<Project | null> => {
    const send = (body: string): Promise<Response | null> => options.sendNewPlace(body, signal)
    const made = await createPlace(FIRST_PLACE_NAME, 'home', send, store, options.newPlacePose?.() ?? null).catch(() => null)
    if (!made?.ok) return null
    listNew(made.place)
    return made.place
  }

  const addRoom = async (place: Project, room: PlaceArea): Promise<Project | null> => {
    const current = capturePlaceRequest()
    const response = await putPlaceChange(options.putPlace, place, (base) => withoutAccess(withRoom(base, room))).catch(() => null)
    const saved = response ? await readCreatedPlace(response) : null
    if (!current() || !saved?.ok || saved.place.projectId !== place.projectId || !(saved.place.areas ?? []).some((area) => area.areaId === room.areaId)) return null
    const next: Project = { ...saved.place, ...(place.access ? { access: place.access } : {}) }
    places = places.map((candidate) => (candidate.projectId === next.projectId ? next : candidate))
    await store?.updateProject({ ...next }).catch(() => undefined)
    return current() ? next : null
  }

  /** The phone's copy of a place's things, when Home has nothing better (offline, or before the inventory answers). */
  const loadThingsCopy = async (projectId: string): Promise<void> => {
    if (things.has(projectId) || !store) return
    const copy = await store.getThingsCopy(projectId).catch(() => null)
    if (!copy || things.has(projectId)) return
    things.set(projectId, { things: copy.things, fromPhone: true })
    render()
  }

  /**
   * The place's inventory: the Room page's things and Home's (A23). Home's are kept on the phone each time they are
   * read, so the search answers offline. Null when it couldn't be read.
   */
  const readPlaceInventory = async (place: Project): Promise<InventoryThing[] | null> => {
    if (offline || !options.readInventory) return null
    const rows = await options.readInventory(place.projectId).catch(() => null)
    inventory = { projectId: place.projectId, rows }
    const world = worlds.get(place.projectId)
    if (rows && world) {
      const list = homeThings(place, world, rows)
      things.set(place.projectId, { things: list, fromPhone: false })
      void store?.putThingsCopy({ projectId: place.projectId, savedAt: Date.now(), things: list }).catch(() => undefined)
    }
    return rows
  }

  /** Home's things for the place it shows: the server's when it answers, the phone's copy until then. */
  const readThings = async (place: Project): Promise<void> => {
    await loadThingsCopy(place.projectId)
    if (offline) return
    const before = things.get(place.projectId)
    await readPlaceInventory(place)
    if (things.get(place.projectId) !== before) render()
  }

  /** What the Room page reads beyond the world: the inventory and the server's report. */
  const readRoomData = async (place: Project): Promise<void> => {
    if (offline || !options.readInventory) return
    thingsLoading = true
    render()
    const [, report] = await Promise.all([
      readPlaceInventory(place),
      (options.stages?.() ?? Promise.resolve(null)).catch(() => null),
    ])
    stages = report
    thingsLoading = false
    render()
  }

  /** A Check these answer (the Room page's and Home's sheet's): the scan's tag edit, then the things read again. */
  const answerThing = async (place: Project, thing: RoomThing, answer: ThingAnswer): Promise<string | null> => {
    if (!thing.objectId || !thing.filename || !options.post) return notChanged(options.serverName())
    const body = answer.kind === 'remove'
      ? { objectId: thing.objectId, visible: false }
      : { objectId: thing.objectId, label: answer.kind === 'rename' ? answer.label : thing.label }
    const response = await options.post(`/scans/${encodeURIComponent(thing.filename)}/tag-edits`, body)
    if (!response?.ok) return notChanged(options.serverName())
    await readRoomData(place)
    return null
  }

  const roomHandlers = (place: Project): RoomPageHandlers => {
    const server = (): string => options.serverName()
    const openedOn = options.server().address
    const lead = (): string | null => roomView()?.model.lead?.scanId ?? null
    const worldPath = (rest: string): string => `/worlds/${encodeURIComponent(`project-${place.projectId}`)}${rest}`
    const reread = async (): Promise<void> => {
      await readWorld(place.projectId)
      render()
    }
    /** The editor from this page. The address names the room first, so the browser's Back opens the page again. */
    const toEditor = (scanId: string | null, edit?: boolean, view?: Readonly<Record<string, string>>): void => {
      if (roomId !== null) options.roomInAddress?.(place.projectId, roomId)
      options.openScan?.(place.projectId, scanId, edit, view)
    }
    return {
      signIn: () => {
        const problem = problemNow()
        options.signIn?.(problem?.kind === 'sign-in' && problem.redirected)
      },
      // Home's card's Try again (tryServer in src/main.ts) is this refresh too. A page opened while the server was away
      // never read the server's report or the room's things, so once the room is read they are read as openRoom does.
      tryAgain: async () => {
        await refresh()
        const current = options.selected()
        if (!roomPage?.open || current?.projectId !== place.projectId || roomView()?.offline !== false) return
        await readRoomData(current)
      },
      lookAround: () => toEditor(lead()),
      share: () => options.share?.(place, lead(), canEditPlace(place)),
      scanAgain: () => {
        const name = roomView()?.model.room.name ?? null
        roomPage?.close()
        options.scanAgain?.(name)
      },
      // Line up by hand (A26) comes back to this page: its Cancel and Done name it.
      lineUp: () => toEditor(lead(), true, { back: 'room' }),
      openScan: (scanId) => toEditor(scanId),
      placeIt: (thing) => {
        if (!thing.objectId || !thing.filename) return
        toEditor(lead(), false, { place: thing.objectId, name: thing.label, from: thing.filename })
      },
      addThing: () => toEditor(lead(), false, { add: '1' }),
      download: (scan) => options.download?.(scan.filename),
      deleteScan: async (scan) => {
        // The person asked to delete this specific scan on the server. Catch a stale selection before
        // issuing the global request. This read cannot prevent a subsequent concurrent move.
        const read = await readPlaceWorld(place.projectId)
        const selected = options.selected()
        if (!read.ok || selected?.projectId !== place.projectId || !canEditPlace(selected) ||
          options.server().address !== openedOn || roomId === null) return notChanged(server())
        const model = roomModel({ place: selected, world: read.value, roomId })
        const item = read.value.scans.find((candidate) => candidate.scanId === scan.scanId)
        if ((item?.projectId && item.projectId !== place.projectId) || !model?.scans.some((candidate) =>
          candidate.scanId === scan.scanId && candidate.filename === scan.filename && candidate.capturedAt === scan.capturedAt)) {
          worlds.set(place.projectId, read.value)
          render()
          return ROOM_COPY.scanChanged
        }
        const response = await options.remove('DELETE', `/scans/${encodeURIComponent(scan.filename)}`)
        const result = await response?.json().catch(() => null) as { ok?: boolean, filename?: string, pending?: boolean } | null
        await reread()
        if (!response || result?.ok !== true || result.filename !== scan.filename) return notChanged(server())
        const pending = response.status === 202 && result.pending === true
        if (!pending && response.status !== 200) return notChanged(server())
        showToast(doc, { message: pending ? ROOM_COPY.scanPending : ROOM_COPY.scanDeleted, kind: pending ? 'info' : 'ok' })
        return null
      },
      rename: (name) => writePlace((base) => ({
        ...base,
        areas: (base.areas ?? []).map((area) => (area.areaId === roomId ? { ...area, name } : area)),
      })),
      removeRoom: async (gone, name) => {
        const selected = options.selected()
        const area = selected?.areas?.find((candidate) => candidate.areaId === gone)
        if (gone === NO_ROOM_ID || gone !== roomId || selected?.projectId !== place.projectId ||
          !canEditPlace(selected) || options.server().address !== openedOn || area?.name !== name || area.kind === 'site') {
          showToast(doc, { message: notChanged(server()), kind: 'err' })
          return
        }
        if (selected.areas?.some((candidate) => candidate.parentAreaId === gone)) {
          showToast(doc, { message: ROOM_COPY.linkedRoom, kind: 'err' })
          return
        }
        // Home groups scans whose area is gone under No room set. Removing a room must never issue
        // file deletes, including when its scans have moved elsewhere since the page opened.
        const words = await writePlace((base) => ({
          ...base,
          areas: (base.areas ?? []).filter((candidate) => candidate.areaId !== gone),
        }), false)
        if (!words && roomId === gone) roomPage?.close()
        showToast(doc, { message: words ?? roomRemoved(name), kind: words ? 'err' : 'ok' })
        worlds.delete(place.projectId)
        void refresh()
      },
      answer: (thing, answer) => answerThing(place, thing, answer),
      make: async (row) => {
        const scanId = lead()
        if (!scanId || !options.post) return notChanged(server())
        const response = await options.post(worldPath('/jobs'), { type: row.job, scanId })
        if (!response?.ok) return notChanged(server())
        await reread()
        return null
      },
      turnOnPhotos: async () => {
        await options.photosFor3d?.turnOn()
        render()
        return null
      },
      openMade: () => toEditor(lead()),
      addNote: async (text) => {
        if (!options.post || roomId === null) return notChanged(server())
        const response = await options.post(worldPath('/comments'), { body: text, ...(roomId === NO_ROOM_ID ? {} : { areaId: roomId }) })
        if (!response?.ok) return notChanged(server())
        await reread()
        return null
      },
      loadPhoto: (photo) => options.loadPhoto?.(photo.url) ?? Promise.resolve(null),
      roomTiles: (filename) => options.roomTiles?.(filename) ?? Promise.resolve(null),
      roomPhoto: async (scanId) => {
        const url = (await options.firstFrame?.(place.projectId, scanId).catch(() => null)) ?? null
        return url === null ? null : (await options.loadPhoto?.(url)) ?? null
      },
      problem: (words) => { showToast(doc, { message: words, kind: 'err' }) },
      closed: () => {
        roomPage = null
        roomId = null
      },
    }
  }

  const openRoom = (room: HomeRoom): void => {
    const place = options.selected()
    if (!place || roomPage?.open) return
    roomId = room.id
    const first = roomView()
    if (!first) {
      roomId = null
      return
    }
    roomPage = openRoomPage(doc, first, roomHandlers(place))
    if (!worlds.has(place.projectId) && !offline) void readWorld(place.projectId).then(render)
    void readRoomData(place)
  }

  const openThing = (thing: HomeThing): void => {
    const place = options.selected()
    if (!place) return
    if (thing.position && thing.objectId) {
      options.openScan?.(place.projectId, thing.scanId, false, { thing: thing.objectId })
      return
    }
    // A thing whose spot wasn't found has no place in 3D yet: its room's page, where Place it is.
    const room = state().model?.rooms.find((candidate) => candidate.id === thing.roomId)
    if (room) openRoom(room)
  }

  const openCheckThese = (): void => {
    const place = options.selected()
    if (!place || checkSheet?.sheet.open) return
    const busy = new Set<string>()
    const body = h(doc, 'div', 'fp-check-these', { id: 'home-check-these' })
    const newestIn = (roomId: string): string | null => state().model?.rooms.find((room) => room.id === roomId)?.latestScanId ?? null
    const draw = (): void => {
      const list = (things.get(place.projectId)?.things ?? []).filter(thingToCheck)
      const rooms = state().model?.rooms ?? []
      const parts: HTMLElement[] = []
      for (const room of rooms) {
        const mine = list.filter((thing) => thing.roomId === room.id)
        if (!mine.length) continue
        const name = room.name ?? HOME_COPY.noRoom
        parts.push(
          h(doc, 'h3', 'fp-things-room fp-check-room', {}, [name]),
          fpList(doc, mine.map((thing) => (thing.position ? rows.unsureRow(thing) : rows.notFoundRow(thing))), name),
        )
      }
      body.replaceChildren(...parts)
    }
    const run = async (key: string, work: () => Promise<string | null>): Promise<void> => {
      if (busy.has(key)) return
      busy.add(key)
      draw()
      const words = await work()
      busy.delete(key)
      if (words) showToast(doc, { message: words, kind: 'err' })
      if (sheet.open) draw()
    }
    const rows = thingRows(doc, {
      loadPhoto: (photo) => options.loadPhoto?.(photo.url) ?? Promise.resolve(null),
      answer: (thing, answer) => answerThing(place, thing, answer),
      placeIt: (thing) => {
        const home = thing as HomeThing
        const scanId = newestIn(home.roomId)
        if (!thing.objectId || !thing.filename || !scanId) return
        sheet.close()
        options.openScan?.(place.projectId, scanId, false, { place: thing.objectId, name: thing.label, from: thing.filename })
      },
      canEdit: () => canEditPlace(place),
      canPlace: (thing) => newestIn((thing as HomeThing).roomId) !== null,
      run,
      busy,
      redraw: draw,
      isOpen: () => sheet.open,
    })
    const sheet = openSheet(doc, { title: THINGS_COPY.checkThese, body: [body], onClose: () => rows.dispose() })
    sheet.element.id = 'home-check-sheet'
    checkSheet = { sheet, draw }
    draw()
  }

  /**
   * Forgets what Home read. `left` is the server's new list, when the place Home shows is gone from it: Your places, which
   * asked for that list, stays open on what is left.
   */
  const clearAccountView = (left: Project[] | null = null): void => {
    tripodSpots = 0
    places = left ?? []
    waiting = []
    owedRooms = []
    olderIds = []
    worlds.clear()
    things.clear()
    planned.clear()
    inventory = null
    roomId = null
    roomPage?.close()
    if (!left) placesPage?.close()
    checkSheet?.sheet.close()
    if (!left) switcher?.sheet.close()
    options.select(null)
    render()
  }

  return {
    forgetAccount: () => { reading++; clearAccountView() },
    setStore: (next) => { store = next },
    render,
    refresh,
    openSwitcher,
    rooms: () => state().model?.rooms ?? [],
    askAi: () => {
      const place = options.selected()
      if (place) options.askAi?.(place)
    },
    ownAi: () => {
      const place = options.selected()
      if (place) options.ownAi?.(place)
    },
    edit: () => {
      const place = options.selected()
      if (place) options.openScan?.(place.projectId, null)
    },
    newPlace: () => newPlace(),
    placesShown: (shown) => {
      if (placesOnHome === shown) return
      placesOnHome = shown
      // Asked for while Home is being drawn: read once that is over.
      if (shown) queueMicrotask(readPlaces)
    },
    share: () => {
      const place = options.selected()
      if (place) options.share?.(place, null, canEditPlace(place))
    },
    places: placesHandlers,
    details,
    pickPlace,
    createHome,
    addRoom,
    openRoom,
    showRoom: async (place, roomId) => {
      options.select(place)
      await refresh()
      const room = state().model?.rooms.find((row) => row.id === roomId)
      if (!room || options.selected()?.projectId !== place.projectId) return false
      openRoom(room)
      return roomPage?.open === true
    },
    openThing,
    openCheckThese,
  }
}
