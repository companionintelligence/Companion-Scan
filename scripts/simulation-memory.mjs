// A transport-level gate on every Scan release, including runners without a Memory checkout.
// No credentials are inherited. Assertions are made against the GLB/Compass projection.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'

export async function publicationFixture() {
  const snapshots = new Map()
  const ids = new Map()
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/api/spaces/publish' || req.headers['x-api-key'] !== 'fixture-only')
      return res.writeHead(403).end()
    let raw = ''
    for await (const chunk of req) raw += chunk
    try {
      const { source, expected, snapshot } = JSON.parse(raw)
      const id = ids.get(source) ?? randomUUID()
      const previous = snapshots.get(id)
      if (previous) {
        assert.equal(expected, 1)
        assert.deepEqual(previous, snapshot)
      } else {
        assert.equal(expected, 0)
        ids.set(source, id)
        snapshots.set(id, snapshot)
      }
      res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id, revision: 1 }))
    } catch {
      res.writeHead(400).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    port: server.address().port,
    close: () => server.close(),
    verify({ id }, projection, env) {
      const snapshot = snapshots.get(id)
      assert.equal(snapshot.simulated, true)
      assert.equal(snapshot.version, projection.version, env.name)
      assert.equal(snapshot.objects.length, projection.features.length)
      assert.deepEqual(snapshot.sightings, [])
      for (const item of snapshot.objects) {
        const feature = projection.features.find((f) => f.id === item.id)
        assert.ok(feature, env.name + ' missing reviewed identity')
        assert.equal(item.label, feature.properties.name)
        assert.deepEqual(
          [item.geo.lon, item.geo.lat, ...(item.geo.height === null ? [] : [item.geo.height])],
          feature.geometry.coordinates,
        )
        assert.ok(
          item.observations.length > 0 && item.observations.every((o) => o.scanId && o.objectId && o.observedLabel),
        )
      }
      assert.doesNotMatch(
        JSON.stringify(snapshot),
        /"(?:token|secret|url|file|filename|members|annotations|editPatches)"\s*:/i,
      )
    },
  }
}
