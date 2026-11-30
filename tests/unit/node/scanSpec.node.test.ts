// spec/scan/index.md, "Streaming requires both subscription and fresh notifications"

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LINK,
  deriveLinkState,
  isLinked,
  isStreaming,
} from '../../../subsystems/osmo-ble/protocol/link_state.mjs';

test('deriveLinkState requires subscription and fresh notification for streaming', () => {
  const unsubscribed = deriveLinkState({
    peripheralState: 'connected',
    subscribedChars: [],
    lastNotifyAt: 1000,
    now: 1100,
  });
  assert.equal(unsubscribed, LINK.LINKED);
  assert.equal(isLinked(unsubscribed), true);
  assert.equal(isStreaming(unsubscribed), false);

  const streaming = deriveLinkState({
    peripheralState: 'connected',
    subscribedChars: ['fff4'],
    lastNotifyAt: 1000,
    now: 1500,
  });
  assert.equal(streaming, LINK.STREAMING);
  assert.equal(isLinked(streaming), true);
  assert.equal(isStreaming(streaming), true);
});
