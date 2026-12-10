// -*- mode: Bluespec; -*-
/**
 * Place links, their staleness and the answers computed through them (ADR 0018 decisions 4 and 5, over ADR 0011's
 * frame generations), as wave 22's tickets 0004, 0007 and 0008 pin the code, written before that code (CLAUDE.md,
 * "Specifications and verification", rule 2). One model, placeLinkModel. Its gate is spec/quint/check-links.mjs
 * (npm run spec:links), and the planted bugs are the module instances at the end of the file, each of which the gate
 * requires to fail. The rule ADR 0018 names: no answer passes through a stale link.
 *
 * This checkout currently contains the model and design documents, but not the implementation paths named below.
 * Passing the model gate is not code-conformance evidence; the registry keeps this entry planned until implementation
 * and trace-replay artefacts land here.
 *
 * The model's words are the code's, so that each replay maps one to one:
 *
 *  - newGeneration(p) is applySpatialFrameWrite (server/wp-a-projects.ts) storing a new generation of Place p's frame
 *    (decideReplacement, server/place_frames.ts), and removePlace(p) is the delete or the merge that takes Place p away.
 *    Each runs markPlaceLinksStale (0007) and markStaleVpsMaps (0004) in its own mutateProjects step.
 *  - activateMap(p) is the owner activating a revision of the frame Place p holds (0004); answeringRevision then
 *    answers with it.
 *  - startJob(fromPlace, toPlace) and finishJob are one `place-link` job (0007). Its proposal is an artifact, never a
 *    stored link: only the write stores one.
 *  - readPlace(r, p) is reviewer r reading Place p's placeLinksVersion (GET /projects). write(r, linkId, decision,
 *    owners) is the compare-and-swap write of server/world/place_link_write.ts on the `from` Place's placeLinksVersion
 *    (PUT /projects/:id/place-links), sent with the version r last read; `owners` stands for the owner tokens of both
 *    Places, which the route checks.
 *  - answer(origin, viaMap) reads the network through placeNetworkFor (0008), whose input only
 *    networkInputFromPlaces builds: a localization answered by the origin's map (answeringRevision), or, without
 *    viaMap, any other reader of the network.
 *
 * Abstractions:
 *
 *  - A frame write is one step that mints a generation no Place has held. Its own rules, the compare-and-swap on
 *    spatialFrameRevision, the replace rule and the history, and aSupersededGenerationNeverReturns, are frameModel's
 *    (spec/quint/worldHandOver.qnt) and are assumed here.
 *  - A deleted or merged-away Place leaves for good: its generation reads 0. The links stored on it leave with its
 *    record; the model keeps them, stale, which is all a reader can find of them. One Place, LEAVING, may leave, once:
 *    the Places are alike, so which one does not matter, and a second that left would stale its links as the first
 *    did.
 *  - The solve is reachability over the links it takes in (its least squares is 0008's), and a link carries no
 *    transform, covariance, evidence or method. Member tokens are one boolean (`owners`); the worker is none.
 *  - The pump runs one job at a time.
 *
 * Bounds: Places 1 to 3, starting on generations 1 to 3; generation ids up to 8; link ids 1 to 4, each minted once by
 * the job; two reviewers.
 */
module placeLinkModel {
  /**
   * markPlaceLinksStale in the steps that change a generation, effectivePlaceLinkStatus for every reader, and the
   * write's and answeringRevision's current-frame checks. False is a planted bug: none of them.
   */
  const CHECK_GENERATIONS: bool
  /** The write refuses an expectedVersion that is not the `from` Place's placeLinksVersion. False is a planted bug. */
  const CHECK_VERSION: bool
  /** The job's result is an artifact. False is a planted bug: the job stores its link, accepted. */
  const JOB_PROPOSES_ONLY: bool
  /** placeNetworkFor reuses its solution only while its key matches. False is a planted bug: whatever changed. */
  const CACHE_KEYED: bool

  // ── Bounds ───────────────────────────────────────────────────────────────────────────────────────

  pure val PLACES = Set(1, 2, 3)
  /** The Place that may leave, once. */
  pure val LEAVING = 3
  /** Generation ids up to 8: Places 1 to 3 start on generations 1 to 3, and five more can be minted. */
  pure val MAX_GENERATION = 8
  /** Link ids 1 to 4. The job mints them in order, each once: a new id per proposal, as 0007 pins it. */
  pure val LINK_IDS = Set(1, 2, 3, 4)
  pure val REVIEWERS = Set(1, 2)

  // ── Types ────────────────────────────────────────────────────────────────────────────────────────

  /** PlaceLinkStatus, and Absent for a link id no Place holds. */
  type Status = Absent | Proposed | Accepted | Stale | Rejected

  /** What a write may set: 0007's route takes a new link as proposed, accepted or rejected. */
  pure val DECISIONS = Set(Proposed, Accepted, Rejected)

  /**
   * A PlaceLink as the `from` Place stores it: its two Places (from.projectId and to.projectId), the generations it
   * was measured against (from.frameId and to.frameId), and its status. `byPerson`: a person's write stored this
   * status, through the route. `owners`: that write held an owner token of both Places.
   */
  type Link = { from: int, to: int, fromGen: int, toGen: int, status: Status, byPerson: bool, owners: bool }

  /**
   * A link by its id, its Places and the generations it was measured against: what the network takes in (0008's
   * NetworkLink: linkId, from, to) and what an answer passes through. A proposal, the job's artifact, is one too.
   */
  type Used = { link: int, from: int, to: int, fromGen: int, toGen: int }

  /**
   * The write's refusals, in 0007's order: the owner tokens, the version, the transition, the current generations.
   * The record already held is judged after the owner tokens and answers unchanged, which is no refusal.
   */
  type Code = NoCode | NotOwners | VersionChanged | NotAllowed | NotCurrent

  /** The place-link job: the Places it measures, and the generations they held when it started. */
  type Job = { busy: bool, from: int, to: int, fromGen: int, toGen: int }

  /** placeNetworkFor's one solution: its key, every Place's (placeLinksVersion, generation), and its input. */
  type Cache = { built: bool, key: int -> (int, int), input: Set[Used] }

  /**
   * The last write: its refusal, whether it was stored or answered unchanged, the version it named, the one the
   * `from` Place held, and the status it asked for.
   */
  type Write = { code: Code, stored: bool, unchanged: bool, expected: int, before: int, decision: Status }

  /**
   * The last answer: its origin, whether a map of the origin answered it and that map's generation, the links it
   * passed through, the Places it reached, whether placeNetworkFor built its solution again, and whether that was
   * because a Place holds another generation than the solution it replaced was keyed on.
   */
  type Answer = {
    origin: int,
    viaMap: bool,
    originGen: int,
    used: Set[Used],
    reached: Set[int],
    rebuilt: bool,
    frameChanged: bool,
  }

  // ── State ────────────────────────────────────────────────────────────────────────────────────────

  /** A Place's current generation (frameIdOf its spatialFrame); 0 once the Place is gone. */
  var gen: int -> int
  /** The generation of its active revision (0004); 0 for none. */
  var mapGen: int -> int
  /** Every link id, as the `from` Place stores it; Absent while none does. */
  var links: int -> Link
  /** Each Place's placeLinksVersion (absent reads as 0). */
  var version: int -> int
  /** The job's artifacts, by linkId. */
  var proposals: int -> Used
  var job: Job
  /** Each reviewer's last read of each Place's placeLinksVersion. */
  var reads: int -> (int -> int)
  var cache: Cache
  var lastWrite: Write
  var lastAnswer: Answer
  /** The links that went stale or were rejected. */
  var retired: Set[int]
  /** The links that were ever stored accepted. */
  var everAccepted: Set[int]
  /** The next generation id to mint: no Place has held it. */
  var nextGen: int

  pure val NO_LINK: Link = { from: 0, to: 0, fromGen: 0, toGen: 0, status: Absent, byPerson: false, owners: false }
  pure val IDLE_JOB: Job = { busy: false, from: 0, to: 0, fromGen: 0, toGen: 0 }
  pure val NO_WRITE: Write = { code: NoCode, stored: false, unchanged: false, expected: 0, before: 0, decision: Absent }
  pure val NO_ANSWER: Answer = {
    origin: 0, viaMap: false, originGen: 0, used: Set(), reached: Set(), rebuilt: false, frameChanged: false,
  }

  action init = all {
    gen' = PLACES.mapBy(p => p),
    mapGen' = PLACES.mapBy(_ => 0),
    links' = LINK_IDS.mapBy(_ => NO_LINK),
    version' = PLACES.mapBy(_ => 0),
    proposals' = Map(),
    job' = IDLE_JOB,
    reads' = REVIEWERS.mapBy(_ => PLACES.mapBy(_ => 0)),
    cache' = { built: false, key: PLACES.mapBy(_ => (0, 0)), input: Set() },
    lastWrite' = NO_WRITE,
    lastAnswer' = NO_ANSWER,
    retired' = Set(),
    everAccepted' = Set(),
    nextGen' = PLACES.size() + 1,
  }

  // ── The rules of src/world/place-links.ts (0007) and src/world/place-network.ts (0008) ─────────────

  pure def isLive(s: Status): bool = s == Proposed or s == Accepted

  /** Both of the link's Places hold the generations it was measured against, under generations `g`. */
  pure def currentIn(g: int -> int, l: Link): bool = g.get(l.from) == l.fromGen and g.get(l.to) == l.toGen

  /** The same, for a link as the network takes it in, or a proposal. */
  pure def usedCurrentIn(g: int -> int, u: Used): bool = g.get(u.from) == u.fromGen and g.get(u.to) == u.toGen

  /** effectivePlaceLinkStatus: a proposed or accepted link of a generation a Place no longer holds reads stale. */
  def effectivePlaceLinkStatus(l: Link): Status =
    if (CHECK_GENERATIONS and isLive(l.status) and not(currentIn(gen, l))) Stale else l.status

  /**
   * What a write may do to a link's stored status (0007): a new link id may be stored proposed, accepted or rejected;
   * a held link moves only from proposed to accepted or rejected, or from accepted to rejected.
   */
  pure def allowed(held: Status, decision: Status): bool = or {
    held == Absent,
    held == Proposed and (decision == Accepted or decision == Rejected),
    held == Accepted and decision == Rejected,
  }

  pure def usedOf(id: int, l: Link): Used = { link: id, from: l.from, to: l.to, fromGen: l.fromGen, toGen: l.toGen }

  /** networkInputFromPlaces: the links whose effective status is accepted, and nothing else. */
  def networkInputFromPlaces: Set[Used] =
    LINK_IDS.filter(id => effectivePlaceLinkStatus(links.get(id)) == Accepted).map(id => usedOf(id, links.get(id)))

  /** placeNetworkFor's key: every Place's placeLinksVersion and frame generation. */
  def networkKey: int -> (int, int) = PLACES.mapBy(p => (version.get(p), gen.get(p)))

  /** The Places of `s`, and those one link of `input` joins to them, either way. */
  pure def widened(s: Set[int], input: Set[Used]): Set[int] =
    s.union(input.filter(u => s.contains(u.from) or s.contains(u.to)).map(u => Set(u.from, u.to)).flatten())

  /** The origin's component over `input`: one widening per Place reaches every Place a chain of links joins to it. */
  pure def component(origin: int, input: Set[Used]): Set[int] = PLACES.fold(Set(origin), (s, _) => widened(s, input))

  /** answeringRevision: the Place's active revision, when it is of the generation the Place holds. */
  def answeringRevision(p: int): bool = mapGen.get(p) > 0 and (not(CHECK_GENERATIONS) or mapGen.get(p) == gen.get(p))

  // ── Frames: markPlaceLinksStale and markStaleVpsMaps ─────────────────────────────────────────────

  /**
   * One mutateProjects step that changes the Places' generations to `g`: markStaleVpsMaps leaves the changed Place no
   * active revision, and markPlaceLinksStale stores stale every proposed or accepted link of a generation a Place no
   * longer holds, and raises placeLinksVersion once on each Place still there that holds one.
   */
  action framesBecome(g: int -> int, p: int): bool = {
    val staled =
      if (CHECK_GENERATIONS) LINK_IDS.filter(id => isLive(links.get(id).status) and not(currentIn(g, links.get(id))))
      else Set()
    val holders = staled.map(id => links.get(id).from)
    all {
      gen' = g,
      mapGen' = mapGen.set(p, 0),
      links' = LINK_IDS.mapBy(id => if (staled.contains(id)) { ...links.get(id), status: Stale } else links.get(id)),
      version' = PLACES.mapBy(q => if (holders.contains(q) and g.get(q) > 0) version.get(q) + 1 else version.get(q)),
      retired' = retired.union(staled),
      proposals' = proposals,
      job' = job,
      reads' = reads,
      cache' = cache,
      everAccepted' = everAccepted,
      lastWrite' = NO_WRITE,
      lastAnswer' = NO_ANSWER,
    }
  }

  /** applySpatialFrameWrite stores a new generation of Place p's frame, minted now, so no Place has held it. */
  action newGeneration(p: int): bool = all {
    gen.get(p) > 0,
    nextGen <= MAX_GENERATION,
    framesBecome(gen.set(p, nextGen), p),
    nextGen' = nextGen + 1,
  }

  /** The delete, or the merge that takes Place p away: it leaves for good. Only LEAVING leaves, once. */
  action removePlace(p: int): bool = all {
    p == LEAVING,
    gen.get(p) > 0,
    framesBecome(gen.set(p, 0), p),
    nextGen' = nextGen,
  }

  // ── Maps ─────────────────────────────────────────────────────────────────────────────────────────

  /** The owner activates a revision of the generation Place p holds (0004: only a current revision is activated). */
  action activateMap(p: int): bool = all {
    gen.get(p) > 0,
    mapGen.get(p) != gen.get(p),
    mapGen' = mapGen.set(p, gen.get(p)),
    gen' = gen, links' = links, version' = version, proposals' = proposals, job' = job, reads' = reads,
    cache' = cache, retired' = retired, everAccepted' = everAccepted, nextGen' = nextGen,
    lastWrite' = NO_WRITE, lastAnswer' = NO_ANSWER,
  }

  // ── The place-link job ───────────────────────────────────────────────────────────────────────────

  /** The id the job mints next: ids go in order and each proposal takes one. */
  def nextLinkId: int = proposals.keys().size() + 1

  /** A proposal is asked for (POST /projects/:id/place-links/proposals): the job measures the frames held now. */
  action startJob(fromPlace: int, toPlace: int): bool = all {
    not(job.busy),
    fromPlace != toPlace,
    gen.get(fromPlace) > 0,
    gen.get(toPlace) > 0,
    LINK_IDS.contains(nextLinkId),
    job' = { busy: true, from: fromPlace, to: toPlace, fromGen: gen.get(fromPlace), toGen: gen.get(toPlace) },
    gen' = gen, mapGen' = mapGen, links' = links, version' = version, proposals' = proposals, reads' = reads,
    cache' = cache, retired' = retired, everAccepted' = everAccepted, nextGen' = nextGen,
    lastWrite' = NO_WRITE, lastAnswer' = NO_ANSWER,
  }

  /**
   * The job ends with its artifact: a proposal under a new link id, of the generations it measured, whatever the
   * Places hold now. JOB_PROPOSES_ONLY false is the planted bug: the job also stores the link, accepted.
   */
  action finishJob: bool = all {
    job.busy,
    val id = nextLinkId
    val proposal = { link: id, from: job.from, to: job.to, fromGen: job.fromGen, toGen: job.toGen }
    all {
      proposals' = proposals.put(id, proposal),
      job' = IDLE_JOB,
      if (JOB_PROPOSES_ONLY) all {
        links' = links,
        version' = version,
        everAccepted' = everAccepted,
      } else all {
        links' = links.set(id, {
          from: job.from, to: job.to, fromGen: job.fromGen, toGen: job.toGen, status: Accepted, byPerson: false, owners: false,
        }),
        version' = version.set(job.from, version.get(job.from) + 1),
        everAccepted' = everAccepted.union(Set(id)),
      },
      gen' = gen, mapGen' = mapGen, reads' = reads, cache' = cache, retired' = retired, nextGen' = nextGen,
      lastWrite' = NO_WRITE, lastAnswer' = NO_ANSWER,
    },
  }

  // ── Reviewers: the read and the write ────────────────────────────────────────────────────────────

  /** Reviewer r reads Place p (GET /projects): its placeLinksVersion, which r's next write to it names. */
  action readPlace(r: int, p: int): bool = all {
    gen.get(p) > 0,
    reads' = reads.set(r, reads.get(r).set(p, version.get(p))),
    gen' = gen, mapGen' = mapGen, links' = links, version' = version, proposals' = proposals, job' = job,
    cache' = cache, retired' = retired, everAccepted' = everAccepted, nextGen' = nextGen,
    lastWrite' = NO_WRITE, lastAnswer' = NO_ANSWER,
  }

  /**
   * Reviewer r writes proposal linkId with `decision` (the card's Accept or Reject, or the route's proposed), naming
   * the version r last read of the `from` Place. Judged in 0007's order: the owner tokens of both Places; the record
   * already held, which answers unchanged whatever version is named; the version; the transition; the Places' current
   * generations. A write to a Place that is gone is the route's 404, before anything this models, so none is sent.
   */
  action write(r: int, linkId: int, decision: Status, owners: bool): bool = all {
    proposals.keys().contains(linkId),
    val p = proposals.get(linkId)
    all {
      gen.get(p.from) > 0,
      gen.get(p.to) > 0,
      val held = links.get(linkId).status
      val expected = reads.get(r).get(p.from)
      val before = version.get(p.from)
      val unchanged = owners and held == decision
      val code =
        if (not(owners)) NotOwners
        else if (unchanged) NoCode
        else if (CHECK_VERSION and expected != before) VersionChanged
        else if (not(allowed(held, decision))) NotAllowed
        else if (CHECK_GENERATIONS and not(usedCurrentIn(gen, p))) NotCurrent
        else NoCode
      val stored = code == NoCode and not(unchanged)
      val record = {
        from: p.from, to: p.to, fromGen: p.fromGen, toGen: p.toGen, status: decision, byPerson: true, owners: owners,
      }
      all {
        links' = if (stored) links.set(linkId, record) else links,
        version' = if (stored) version.set(p.from, before + 1) else version,
        everAccepted' = if (stored and decision == Accepted) everAccepted.union(Set(linkId)) else everAccepted,
        retired' = if (stored and decision == Rejected) retired.union(Set(linkId)) else retired,
        lastWrite' = {
          code: code, stored: stored, unchanged: unchanged, expected: expected, before: before, decision: decision,
        },
        gen' = gen, mapGen' = mapGen, proposals' = proposals, job' = job, reads' = reads, cache' = cache,
        nextGen' = nextGen, lastAnswer' = NO_ANSWER,
      },
    },
  }

  // ── Answers ──────────────────────────────────────────────────────────────────────────────────────

  /**
   * An answer from Place `origin`: via its map, it needs answeringRevision. placeNetworkFor takes its cached input
   * when the key matches every Place's version and generation, and otherwise builds it again from
   * networkInputFromPlaces. Either way the answer reaches the origin's component over that input, and passes through
   * every link in it that touches a Place it reached. CACHE_KEYED false is the planted bug: a solution built once is
   * reused whatever changed.
   */
  action answer(origin: int, viaMap: bool): bool = all {
    gen.get(origin) > 0,
    not(viaMap) or answeringRevision(origin),
    val key = networkKey
    val reuse = cache.built and (not(CACHE_KEYED) or cache.key == key)
    val input = if (reuse) cache.input else networkInputFromPlaces
    val reached = component(origin, input)
    all {
      cache' = if (reuse) cache else { built: true, key: key, input: input },
      lastAnswer' = {
        origin: origin,
        viaMap: viaMap,
        originGen: if (viaMap) mapGen.get(origin) else gen.get(origin),
        used: input.filter(u => reached.contains(u.from) or reached.contains(u.to)),
        reached: reached,
        rebuilt: not(reuse),
        frameChanged: not(reuse) and cache.built and PLACES.exists(q => cache.key.get(q)._2 != gen.get(q)),
      },
      gen' = gen, mapGen' = mapGen, links' = links, version' = version, proposals' = proposals, job' = job,
      reads' = reads, retired' = retired, everAccepted' = everAccepted, nextGen' = nextGen,
      lastWrite' = NO_WRITE,
    },
  }

  /**
   * One step: something happens to the Places themselves (a new generation, the deletion, an activated map), or the
   * job, a reviewer or a reader acts. The first is one choice among the others, so that a walk is not spent mostly on
   * frames: it changes how often each happens, and nothing about what can.
   */
  action step = any {
    any {
      nondet p = oneOf(PLACES)
      newGeneration(p),
      nondet p = oneOf(PLACES)
      removePlace(p),
      nondet p = oneOf(PLACES)
      activateMap(p),
    },
    nondet fromPlace = oneOf(PLACES)
    nondet toPlace = oneOf(PLACES)
    startJob(fromPlace, toPlace),
    finishJob,
    nondet r = oneOf(REVIEWERS)
    nondet p = oneOf(PLACES)
    readPlace(r, p),
    nondet r = oneOf(REVIEWERS)
    // A write names a proposal the job made: an id no artifact has is not a link any card can send.
    nondet linkId = oneOf(proposals.keys())
    nondet decision = oneOf(DECISIONS)
    nondet owners = oneOf(Set(true, false))
    write(r, linkId, decision, owners),
    nondet origin = oneOf(PLACES)
    nondet viaMap = oneOf(Set(true, false))
    answer(origin, viaMap),
  }

  // ── Invariants ───────────────────────────────────────────────────────────────────────────────────

  /**
   * No answer passes through a superseded generation: both generations of every link it used are the ones their
   * Places hold, and so is the origin's when its map answered.
   */
  invariant noAnswerThroughASupersededGeneration =
    lastAnswer.used.forall(u => usedCurrentIn(gen, u))
      and (lastAnswer.viaMap implies lastAnswer.originGen == gen.get(lastAnswer.origin))

  /** Every link an answer used is stored accepted, and a person's write accepted it. */
  invariant onlyPersonAcceptedLinksAreUsed =
    lastAnswer.used.forall(u => links.get(u.link).status == Accepted and links.get(u.link).byPerson)

  /** markPlaceLinksStale: no stored proposed or accepted link names a generation its Place no longer holds. */
  invariant aNewGenerationStalesItsLinks =
    LINK_IDS.forall(id => isLive(links.get(id).status) implies currentIn(gen, links.get(id)))

  /** A link that went stale or was rejected stays so: no write, and no new generation, takes it back. */
  invariant aRetiredLinkNeverReturns =
    retired.forall(id => links.get(id).status == Stale or links.get(id).status == Rejected)

  /** A link is stored accepted only by a write that held an owner token of both Places. */
  invariant acceptedOnlyByOwnersOfBoth =
    LINK_IDS.forall(id => links.get(id).status == Accepted implies links.get(id).owners)

  /** The compare-and-swap: a stored write named the placeLinksVersion it found. */
  invariant aLinkWriteNeedsTheVersionItRead = lastWrite.stored implies lastWrite.expected == lastWrite.before

  // ── Witnesses ────────────────────────────────────────────────────────────────────────────────────

  pure def joins(u: Used, a: int, b: int): bool = (u.from == a and u.to == b) or (u.from == b and u.to == a)

  /** An answer reached a Place two links from its origin: a chain of three Places. */
  observation answeredThroughTwoLinks =
    lastAnswer.reached.exists(q => q != lastAnswer.origin
      and not(lastAnswer.used.exists(u => joins(u, lastAnswer.origin, q))))
  /** placeNetworkFor built its solution again because a Place holds another generation than the solution's key. */
  observation cacheRebuiltAfterANewGeneration = lastAnswer.rebuilt and lastAnswer.frameChanged
  /** A link that was accepted went stale. */
  observation acceptedLinkWentStale = everAccepted.exists(id => links.get(id).status == Stale)
  /** A proposal measured against a generation a Place no longer holds was refused. */
  observation proposalOfASupersededGenerationRefused = lastWrite.code == NotCurrent
  /** A write that named a version its Place had passed was refused. */
  observation staleReadRefused = lastWrite.code == VersionChanged
  /** An accept without the owner tokens of both Places was refused. */
  observation acceptRefusedWithoutBothOwners = lastWrite.code == NotOwners and lastWrite.decision == Accepted
  /** A link that was accepted was rejected afterwards. */
  observation acceptedThenWithdrawn = everAccepted.exists(id => links.get(id).status == Rejected)
  /** Two Places whose accepted link went stale were linked again: a new link, accepted, of their generations now. */
  observation relinkedAfterANewGeneration =
    LINK_IDS.exists(a => LINK_IDS.exists(b => all {
      everAccepted.contains(a),
      links.get(a).status == Stale,
      links.get(b).status == Accepted,
      currentIn(gen, links.get(b)),
      joins(usedOf(b, links.get(b)), links.get(a).from, links.get(a).to),
    }))
}

/** The code. */
module placeLinks {
  import placeLinkModel(CHECK_GENERATIONS = true, CHECK_VERSION = true, JOB_PROPOSES_ONLY = true, CACHE_KEYED = true).*
}

/** Planted bug: no stale marking, no effective status, no current-frame check. */
module placeLinksWithoutGenerationCheck {
  import placeLinkModel(CHECK_GENERATIONS = false, CHECK_VERSION = true, JOB_PROPOSES_ONLY = true, CACHE_KEYED = true).*
}

/** Planted bug: the write ignores expectedVersion, so a reviewer holding an old read writes over a newer record. */
module placeLinksWithoutVersionCheck {
  import placeLinkModel(CHECK_GENERATIONS = true, CHECK_VERSION = false, JOB_PROPOSES_ONLY = true, CACHE_KEYED = true).*
}

/** Planted bug: the job stores its link accepted, and nobody reviewed it. */
module placeLinksAppliedByTheJob {
  import placeLinkModel(CHECK_GENERATIONS = true, CHECK_VERSION = true, JOB_PROPOSES_ONLY = false, CACHE_KEYED = true).*
}

/** Planted bug: placeNetworkFor reuses a solution whatever changed. */
module placeLinksStaleCache {
  import placeLinkModel(CHECK_GENERATIONS = true, CHECK_VERSION = true, JOB_PROPOSES_ONLY = true, CACHE_KEYED = false).*
}
