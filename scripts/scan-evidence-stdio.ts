/** Spawn locally from a trusted assistant with one private export. No HTTP port or Scan credentials. */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { loadEvidence } from '../server/agent_mcp/scan_evidence.ts'

const file = process.env['SCAN_BRIDGE_EVIDENCE_FILE']
if (!file) throw Error('Set SCAN_BRIDGE_EVIDENCE_FILE to a private review package.')
const evidence = await loadEvidence(file)
const server = new McpServer({ name: 'companion-scan-evidence', version: '1.0.0' })
for (const [name, { title, description, inputSchema, annotations }, call] of evidence.tools) {
  server.registerTool(name, { title, description, inputSchema, annotations }, call)
}
await server.connect(new StdioServerTransport())
