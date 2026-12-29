// The native shells do not carry web model workers, the worklet or their
// WASM. Runtime checks also suppress both optional controls in these builds.
function unavailable(): never {
  throw new Error('Only installed voice engines are available in this app')
}
export { unavailable as recognition, unavailable as synthesis, unavailable as capturePhrase }
