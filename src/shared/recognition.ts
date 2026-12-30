type CompetingLabel = { label: string; logit: number; margin: number }

/** Provenance of a simulation classifier decision. Crop logits are not detector probabilities. */
export type RecognitionEvidence = {
  initialLabel: string
  initialScore: number
} & ({
  labelSource: 'android-onnx'
  labelViews: number[]
  labelMaskSha256: string
  boxIoU: number
} | {
  labelSource: 'grounding-dino' | 'siglip2'
  cropTop: string
  cropLogit: number
  peerConfidence: number
  support: number
  inputObjectId: string
  anchor?: 'visible-facade' | 'compact' | 'open-frame' | 'shared-surface'
  originalMaskSha256?: string
  contextLogit?: number
  alternative?: CompetingLabel | null
  contextAlternative?: CompetingLabel | null
})
