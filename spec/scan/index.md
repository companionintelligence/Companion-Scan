# BLE Link State

## Story: Measured telemetry liveness

> As a scan operator, the BLE link reports streaming only when subscribed and recent notifications arrived within the staleness window, while keeping emergency motor stops enabled whenever a GATT link handle is present.

### Streaming requires both subscription and fresh notifications

Stale or unsubscribed links fall back to linked or disconnected, and streaming always implies write-linked readiness.

```quint
type LinkState = {
  connected: bool,
  subscribed: bool,
  freshNotify: bool,
  streaming: bool,
  linked: bool,
}

pure val initial: LinkState = {
  connected: false,
  subscribed: false,
  freshNotify: false,
  streaming: false,
  linked: false,
}

pure def canStream(l: LinkState): bool =
  l.connected and l.subscribed and l.freshNotify

pure def connectAndSubscribe(l: LinkState): LinkState =
  { ...l, connected: true, subscribed: true, linked: true }

pure def receiveNotify(l: LinkState): LinkState =
  { ...l, freshNotify: true, streaming: l.connected and l.subscribed }

pure def alwaysStreamingMeansLinked(l: LinkState): bool =
  not(l.streaming) or (l.linked and l.subscribed and l.freshNotify)

pure def sometimesStreaming(l: LinkState): bool =
  l.streaming
```
