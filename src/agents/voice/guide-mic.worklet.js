// Adapted from Companion Avatar. See LICENSE for terms and the required LifeScope notice.
// Capture only input channel 0. Never copy it into the speaker output.
class GuideMicrophone extends AudioWorkletProcessor {
  process(inputs) {
    const samples = inputs[0]?.[0]
    if (samples?.length) this.port.postMessage(samples)
    return true
  }
}

registerProcessor('guide-microphone', GuideMicrophone)
