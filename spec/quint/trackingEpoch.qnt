// Design model for the planned server-side tracking-epoch upload rule.
module trackingEpochModel {
  const ACK_REQUIRES_CURRENT_EPOCH: bool
  const DROP_REQUIRES_STALE_UPLOAD: bool

  var epoch: int
  var inflight: int
  var accepted: int
  var acceptedThisStep: bool
  var dropped: bool

  action init = all {
    epoch' = 0, inflight' = 0, accepted' = -1,
    acceptedThisStep' = false, dropped' = false
  }
  action advance = all {
    epoch < 3, epoch' = epoch + 1, inflight' = inflight, accepted' = accepted,
    acceptedThisStep' = false, dropped' = false
  }
  action startUpload = all {
    inflight' = epoch, epoch' = epoch, accepted' = accepted,
    acceptedThisStep' = false, dropped' = false
  }
  action ack = all {
    ACK_REQUIRES_CURRENT_EPOCH implies inflight == epoch,
    inflight' = inflight, epoch' = epoch, accepted' = inflight,
    acceptedThisStep' = true, dropped' = false
  }
  action dropStale = all {
    DROP_REQUIRES_STALE_UPLOAD implies inflight < epoch,
    inflight' = inflight, epoch' = epoch, accepted' = accepted,
    acceptedThisStep' = false, dropped' = true
  }

  action step = any { advance, startUpload, ack, dropStale }

  invariant acceptedMatchesEpoch = acceptedThisStep implies accepted == epoch
  invariant onlyStaleUploadsAreDropped = dropped implies inflight < epoch
}

module trackingEpoch {
  import trackingEpochModel(ACK_REQUIRES_CURRENT_EPOCH = true, DROP_REQUIRES_STALE_UPLOAD = true).*
}

// Planted mutants: each removes one guard, and check.mjs requires its matching invariant to fail.
module trackingEpochWithoutAckCheck {
  import trackingEpochModel(ACK_REQUIRES_CURRENT_EPOCH = false, DROP_REQUIRES_STALE_UPLOAD = true).*
}

module trackingEpochDroppingCurrentUpload {
  import trackingEpochModel(ACK_REQUIRES_CURRENT_EPOCH = true, DROP_REQUIRES_STALE_UPLOAD = false).*
}
