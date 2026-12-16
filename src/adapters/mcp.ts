/**
 * MCP adapter: registers every registry tool on an MCP server. It only
 * translates between MCP and runTool; the tools hold all the logic.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

import { toToolError } from '../errors.js'
import { isFileResult, type ToolDefinition } from '../tools/define.js'
import { TOOLS, runTool, type ToolDeps, type ToolOutcome } from '../tools/registry.js'

export function toCallToolResult(outcome: ToolOutcome): CallToolResult {
  if (!outcome.ok) {
    return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: outcome.error }) }] }
  }
  const result = outcome.result
  if (isFileResult(result)) {
    const { file, ...rest } = result
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            ...rest,
            file: { name: file.name, mimeType: file.mimeType, sizeBytes: file.sizeBytes },
            env: outcome.env,
          }),
        },
        {
          type: 'resource',
          resource: {
            uri: `steve-document:///${encodeURIComponent(file.name)}`,
            mimeType: file.mimeType,
            blob: file.base64,
          },
        },
      ],
    }
  }
  return { content: [{ type: 'text', text: JSON.stringify({ ...(result as Record<string, unknown>), env: outcome.env }) }] }
}

/** `getDeps` resolves the tenant for the current session on each call. */
export function registerTools(
  server: McpServer,
  getDeps: () => Promise<ToolDeps>,
  tools: readonly ToolDefinition[] = TOOLS,
): void {
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: { title: tool.title, ...tool.annotations },
      },
      async (args) => {
        let deps: ToolDeps
        try {
          deps = await getDeps()
        } catch (err) {
          return toCallToolResult({ ok: false, error: toToolError(err).toBody() })
        }
        return toCallToolResult(await runTool(tool.name, args, deps, tools))
      },
    )
  }
}
