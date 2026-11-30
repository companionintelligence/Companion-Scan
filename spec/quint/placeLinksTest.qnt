// -*- mode: Bluespec; -*-
/**
 * Tests for placeLinks.qnt: scenarios for the link write, the staleness a new generation brings and the answers
 * placeNetworkFor gives, and the progress test that stands for "staleness is never a dead end".
 *
 * `quint run` passes a trace that stops because nothing is enabled, so it cannot show that a stale link's Places can be
 * linked again. relinkAfterANewGenerationTest does: link, stale, re-measure, accept, answer again, each step of which
 * must be enabled.
 */
module placeLinksTest {
  import placeLinkModel(CHECK_GENERATIONS = true, CHECK_VERSION = true, JOB_PROPOSES_ONLY = true, CACHE_KEYED = true).* from "./placeLinks"

  /** Link 1, from Place 1 to Place 2, measured on generations 1 and 2, as the network takes it in. */
  pure val LINK_1: Used = { link: 1, from: 1, to: 2, fromGen: 1, toGen: 2 }
  /** Link 2, from Place 2 to Place 3, measured on generations 2 and 3. */
  pure val LINK_2: Used = { link: 2, from: 2, to: 3, fromGen: 2, toGen: 3 }

  /** The job proposes link 1 and reviewer 1, holding both owner tokens, accepts it: Place 1's version is then 1. */
  action linkOneToTwo = init.then(startJob(1, 2)).then(finishJob).then(write(1, 1, Accepted, true))

  /** A proposal is not a link, nor is a link stored proposed: only an accepted one is used, and a person accepted it. */
  run aLinkIsUsedOnlyOnceAcceptedTest =
    init
      .then(startJob(1, 2))
      .then(finishJob)
      .expect(proposals.get(1) == LINK_1 and links.get(1).status == Absent and version.get(1) == 0)
      .then(answer(1, false))
      .expect(lastAnswer.used == Set() and lastAnswer.reached == Set(1))
      .then(write(1, 1, Proposed, true))
      .expect(lastWrite.stored and links.get(1).status == Proposed and version.get(1) == 1)
      .then(answer(2, false))
      .expect(lastAnswer.rebuilt and lastAnswer.used == Set() and lastAnswer.reached == Set(2))
      .then(readPlace(1, 1))
      .then(write(1, 1, Accepted, true))
      .expect(lastWrite.stored and links.get(1).status == Accepted and links.get(1).byPerson and version.get(1) == 2)
      .then(answer(2, false))
      .expect(lastAnswer.rebuilt and lastAnswer.used == Set(LINK_1) and lastAnswer.reached == Set(1, 2))

  /**
   * A new generation of either Place stales the link in the same step, raises the holder's version, and no answer
   * passes through it again; the stale link takes no write. A Place that leaves stales its links the same way.
   */
  run aNewGenerationStalesTheLinkTest =
    linkOneToTwo
      .then(newGeneration(2))
      .expect(gen.get(2) == 4 and links.get(1).status == Stale and version.get(1) == 2 and version.get(2) == 0)
      .expect(acceptedLinkWentStale and retired == Set(1))
      .then(answer(1, false))
      .expect(lastAnswer.used == Set() and lastAnswer.reached == Set(1))
      .then(readPlace(1, 1))
      .then(write(1, 1, Accepted, true))
      .expect(lastWrite.code == NotAllowed and links.get(1).status == Stale)
      .then(startJob(2, 3))
      .then(finishJob)
      .then(write(2, 2, Accepted, true))
      .expect(links.get(2).status == Accepted and version.get(2) == 1)
      .then(removePlace(3))
      .expect(gen.get(3) == 0 and links.get(2).status == Stale and version.get(2) == 2 and retired == Set(1, 2))
      .then(answer(2, false))
      .expect(lastAnswer.used == Set() and lastAnswer.reached == Set(2))

  /**
   * Two reviewers read Place 1; one accepts. The other's write names the version it read and is refused, unless it is
   * the record already held, which answers unchanged whatever version it names. Read again, it withdraws the link.
   */
  run aWriteFromAnOldReadIsRefusedTest =
    init
      .then(startJob(1, 2))
      .then(finishJob)
      .then(readPlace(1, 1))
      .then(readPlace(2, 1))
      .then(write(1, 1, Accepted, true))
      .expect(lastWrite.stored and version.get(1) == 1)
      .then(write(2, 1, Rejected, true))
      .expect(staleReadRefused and lastWrite.expected == 0 and lastWrite.before == 1 and links.get(1).status == Accepted)
      .then(write(2, 1, Accepted, true))
      .expect(lastWrite.unchanged and not(lastWrite.stored) and lastWrite.code == NoCode and version.get(1) == 1)
      .then(readPlace(2, 1))
      .then(write(2, 1, Rejected, true))
      .expect(lastWrite.stored and links.get(1).status == Rejected and acceptedThenWithdrawn and version.get(1) == 2)

  /**
   * The job measured generations 1 and 2, and Place 2 took a new one while it ran: its proposal is refused, nothing is
   * stored, and a proposal measured again is accepted.
   */
  run aProposalOfASupersededGenerationIsRefusedTest =
    init
      .then(startJob(1, 2))
      .then(newGeneration(2))
      .then(finishJob)
      .expect(proposals.get(1) == LINK_1 and gen.get(2) == 4)
      .then(write(1, 1, Accepted, true))
      .expect(proposalOfASupersededGenerationRefused and links.get(1).status == Absent and version.get(1) == 0)
      .then(startJob(1, 2))
      .then(finishJob)
      .then(write(1, 2, Accepted, true))
      .expect(lastWrite.stored and links.get(2).status == Accepted and links.get(2).toGen == 4)

  /**
   * placeNetworkFor answers from its solution while every Place's version and generation are the ones it was built
   * under, and builds it again after a frame change, of a Place a link names as well as of one none does. An answer
   * through a chain of two links loses the far Place once the second link is stale.
   */
  run theCacheIsRebuiltAfterAFrameChangeTest =
    linkOneToTwo
      .then(startJob(2, 3))
      .then(finishJob)
      .then(write(1, 2, Accepted, true))
      .then(answer(1, false))
      .expect(lastAnswer.rebuilt and not(lastAnswer.frameChanged) and answeredThroughTwoLinks)
      .expect(lastAnswer.reached == PLACES and lastAnswer.used == Set(LINK_1, LINK_2))
      .then(answer(3, false))
      .expect(not(lastAnswer.rebuilt) and lastAnswer.reached == PLACES and answeredThroughTwoLinks)
      .then(newGeneration(3))
      .expect(links.get(2).status == Stale and version == Map(1 -> 1, 2 -> 2, 3 -> 0))
      .then(answer(1, false))
      .expect(cacheRebuiltAfterANewGeneration and lastAnswer.used == Set(LINK_1) and lastAnswer.reached == Set(1, 2))
      .then(newGeneration(3))
      .expect(version == Map(1 -> 1, 2 -> 2, 3 -> 0))
      .then(answer(2, false))
      .expect(cacheRebuiltAfterANewGeneration and lastAnswer.used == Set(LINK_1))
      .then(answer(1, false))
      .expect(not(lastAnswer.rebuilt))
      .then(newGeneration(1))
      .then(answer(2, false))
      .expect(cacheRebuiltAfterANewGeneration and lastAnswer.used == Set() and lastAnswer.reached == Set(2))

  /**
   * Without an owner token of both Places a write is refused, before anything else is judged, the record already held
   * included; with both, the link is stored and says so.
   */
  run acceptingNeedsBothOwnersTest =
    init
      .then(startJob(2, 3))
      .then(finishJob)
      .then(write(1, 1, Accepted, false))
      .expect(acceptRefusedWithoutBothOwners and links.get(1).status == Absent and version.get(2) == 0)
      .then(write(1, 1, Accepted, true))
      .expect(lastWrite.stored and links.get(1).status == Accepted and links.get(1).owners)
      .then(write(1, 1, Accepted, false))
      .expect(lastWrite.code == NotOwners and not(lastWrite.unchanged))
      .then(readPlace(2, 2))
      .then(write(2, 1, Rejected, false))
      .expect(lastWrite.code == NotOwners and links.get(1).status == Accepted and acceptedOnlyByOwnersOfBoth)

  /**
   * Progress: staleness is never a dead end. A link, an answer through it, a new generation that stales it, a
   * proposal measured again, its accept, and an answer through the new link.
   */
  run relinkAfterANewGenerationTest =
    linkOneToTwo
      .then(answer(1, false))
      .expect(lastAnswer.used == Set(LINK_1) and lastAnswer.reached == Set(1, 2))
      .then(newGeneration(1))
      .expect(links.get(1).status == Stale)
      .then(answer(1, false))
      .expect(lastAnswer.used == Set() and lastAnswer.reached == Set(1))
      .then(startJob(1, 2))
      .then(finishJob)
      .then(readPlace(1, 1))
      .then(write(1, 2, Accepted, true))
      .then(answer(1, false))
      .expect(relinkedAfterANewGeneration and lastAnswer.reached == Set(1, 2))
      .expect(lastAnswer.used == Set({ link: 2, from: 1, to: 2, fromGen: 4, toGen: 2 }))
}
