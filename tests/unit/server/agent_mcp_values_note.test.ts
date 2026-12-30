/**
 * Why an agent's inventory has no values (server/agent_mcp/mcp_server.ts, inventoryValuesNote): a scoped key's scope, or
 * AGENT_MCP_VALUES. With AGENT_MCP_PRIVATE=1 a scoped key never gets values, so its note must not send the operator to turn
 * on a setting that is already on.
 *
 *   node --test tests/unit/server/agent_mcp_values_note.test.ts
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { inventoryValuesNote } from '../../../server/agent_mcp/mcp_server.ts'

test('a scoped key\'s inventory says values are outside its scope, not that AGENT_MCP_VALUES is off', () => {
  const scope = 'Monetary values are outside this connection’s scope.'
  // A spatial key, AGENT_MCP_PRIVATE=1 with AGENT_MCP_VALUES=1: no values, because of the key.
  assert.equal(inventoryValuesNote(false, false, true), scope)
  assert.equal(inventoryValuesNote(false, true, true), scope)
  // A legacy key on a server with AGENT_MCP_VALUES off: the setting is the reason.
  assert.match(inventoryValuesNote(false, false, false), /AGENT_MCP_VALUES is off/)
  assert.match(inventoryValuesNote(true, false, false), /not an appraisal/)
})

test('main.ts tells the inventory when the key is scoped', async () => {
  const main = await readFile(new URL('../../../server/main.ts', import.meta.url), 'utf8')
  assert(main.includes('values: !restrictions.get(source)?.scoped && AGENT_MCP_VALUES,'), 'a scoped key gets no values')
  assert(main.includes('scoped: restrictions.get(source)?.scoped === true,'), 'and the inventory knows why')
})
