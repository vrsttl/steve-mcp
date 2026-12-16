/**
 * OpenAPI 3.1 description of the REST adapter, generated from the registry's
 * zod schemas (JSON Schema 2020-12, which OpenAPI 3.1 uses natively).
 */

import { z } from 'zod'

import { TOOL_ERROR_STATUS } from '../errors.js'
import type { ToolDefinition } from '../tools/define.js'
import { SERVER_NAME, SERVER_VERSION } from '../version.js'

function requestSchema(tool: ToolDefinition): Record<string, unknown> {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(tool.inputSchema, { io: 'input', target: 'draft-2020-12' })
  return schema
}

const ERROR_RESPONSE = {
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: { type: 'string', enum: Object.keys(TOOL_ERROR_STATUS) },
        message: { type: 'string', description: 'Plain-language explanation for the person using the tool.' },
        retryAfterSeconds: { type: 'integer', description: 'Wait this long before trying again.' },
        details: { type: 'object' },
      },
    },
  },
}

export function buildOpenApi(tools: readonly ToolDefinition[], serverUrl?: string): Record<string, unknown> {
  const paths: Record<string, unknown> = {}
  for (const tool of tools) {
    paths[`/api/tools/${tool.name}`] = {
      post: {
        operationId: tool.name,
        summary: tool.title,
        description: tool.description,
        tags: [tool.annotations.readOnlyHint ? 'read' : 'write'],
        'x-mcp-annotations': tool.annotations,
        requestBody: { required: false, content: { 'application/json': { schema: requestSchema(tool) } } },
        responses: {
          '200': {
            description: 'The tool answer.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['env', 'result'],
                  properties: {
                    env: { type: 'string', enum: ['sandbox', 'prod'], description: 'The Steve environment that answered.' },
                    result: {},
                  },
                },
              },
            },
          },
          default: {
            description: 'The tool failed; the HTTP status follows the error code.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
        },
      },
    }
  }
  const doc: Record<string, unknown> = {
    openapi: '3.1.0',
    info: {
      title: `${SERVER_NAME} tools`,
      version: SERVER_VERSION,
      description:
        'Unofficial. Not affiliated with niceshops or Steve. Read tools for the Steve Fulfillment API; the same tools are available over MCP at /mcp.',
    },
    security: [{ bearerAuth: [] }],
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
      schemas: { ErrorResponse: ERROR_RESPONSE },
    },
  }
  if (serverUrl !== undefined) doc.servers = [{ url: serverUrl }]
  return doc
}
