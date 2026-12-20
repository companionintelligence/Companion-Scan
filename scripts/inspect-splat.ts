/** Operator-selected offline inspection. No HTTP transport or Place access.
 * See docs/product/SPLAT_INSPECTION.md and tests/unit/server/splat_inspection.test.ts. */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { coordinateLimit, inspectCentres, resultLimit } from '../server/splat/inspect_centres.ts'
import { findReferences, topics } from '../server/splat/review_catalog.ts'

const annotations = { readOnlyHint:true, destructiveHint:false, idempotentHint:true, openWorldHint:false }
const coordinate = z.number().finite().min(-coordinateLimit).max(coordinateLimit)
// A homogeneous array schema works in clients that do not support tuples.
const vector = z.array(coordinate).length(3)
const box = z.strictObject({ min:vector, max:vector })
const count = z.number().int().nonnegative()
const topic = z.enum(topics)
const bounds = { count, bounds:box.nullable(), limitation:z.string() }
const match = z.strictObject({
  index:count, centre:vector, distanceAlongRay:z.number().nonnegative(), distanceToRay:z.number().nonnegative(),
})

// Use exactly the same validation and response shape for CLI and MCP calls.
function tool<S extends z.ZodObject>(
  name: string, description: string, inputSchema:S, outputSchema:z.ZodObject,
  run:(input:z.output<S>) => Record<string,unknown>,
) {
  return { name, config:{ description, inputSchema, outputSchema, annotations },
    call:(input:unknown) => outputSchema.parse(run(inputSchema.parse(input))) }
}

async function tools(path?: string) {
  const research = tool('splat_research',
    'Find curated papers and software. All search words and all selected tags must match. No network requests.',
    z.strictObject({
      query:z.string().trim().max(120).optional(), tags:z.array(topic).max(topics.length).optional(),
      limit:z.number().int().min(1).max(20).optional(),
    }),
    z.strictObject({ topics:z.array(topic), count, note:z.string(), results:z.array(z.strictObject({
      id:z.string(), name:z.string(), kind:z.enum(['project','paper']), tags:z.array(topic), url:z.string(), experiment:z.string(),
    })) }),
    ({query,tags,limit}) => findReferences(query,tags,limit))
  if (path === undefined) return [research]
  const scene = await inspectCentres(path)
  return [
    research,
    tool('splat_summary', 'Count all Gaussian centres and report their bounds and SH degree in the selected PLY.',
      z.strictObject({}), z.strictObject({ ...bounds, format:z.enum(['ascii','binary_little_endian']), shDegreeInFile:count }),
      scene.summary),
    tool('splat_crop', 'Count centres in inclusive XYZ bounds. The result gives bounds of matching centres in file units. No file changes.',
      box, z.strictObject(bounds), scene.crop),
    tool('splat_ray', 'Find centres in a forward cylinder, nearest along its axis first. File coordinates only. No surface or visibility test.',
      z.strictObject({
        origin:vector, direction:vector, radius:coordinate.positive(), maxDistance:coordinate.positive(),
        limit:z.number().int().min(1).max(resultLimit).optional(),
      }), z.strictObject({ count, matches:z.array(match), truncated:z.boolean(), limitation:z.string() }), scene.ray),
  ]
}

const usage = 'node scripts/inspect-splat.ts [--ply FILE.ply] [TOOL [JSON]]'
async function main(args:string[]) {
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage + '\nOmit TOOL for stdio MCP. Available tools: splat_research, splat_summary, splat_crop, splat_ray.')
    return
  }
  let path: string | undefined
  if (args[0] === '--ply') {
    args.shift()
    path = args.shift()
    if (!path) throw new Error('Missing file.')
  }
  const available = await tools(path)
  if (args.length) {
    const selected = available.find(t => t.name === args[0])
    if (!selected || args.length > 2 || (args[1]?.length ?? 0) > 16_384) throw new Error('Invalid command.')
    console.log(JSON.stringify(selected.call(JSON.parse(args[1] ?? '{}')),null,2))
    return
  }
  const server = new McpServer({ name:'companion-scan-inspection', version:'1.0.0' })
  for (const {name, config, call} of available) {
    server.registerTool(name,config,input => {
      const structuredContent = call(input)
      return { content:[{ type:'text', text:JSON.stringify(structuredContent) }], structuredContent }
    })
  }
  await server.connect(new StdioServerTransport(process.stdin,process.stdout,{maxBufferSize:65_536}))
}

if (import.meta.main) main(process.argv.slice(2)).catch(() => {
  // Startup errors can include the operator's path. Keep that off both streams.
  console.error('Check the command, arguments and local Gaussian PLY. Usage: ' + usage)
  process.exitCode = 1
})
