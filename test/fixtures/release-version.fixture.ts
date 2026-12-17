/** Release guard inputs: the tag, the three version sources and npm's published versions. */

export const ROOT = '/repo'

export const VERSION_SOURCE = "export const SERVER_NAME = 'steve-mcp'\nexport const SERVER_VERSION = '1.2.3'\n"

/** Every version source at 1.2.3, keyed by the absolute path main() reads. */
export const matchingFiles: Record<string, string> = {
  '/repo/package.json': JSON.stringify({ name: 'steve-mcp', version: '1.2.3' }),
  '/repo/mcpb/manifest.json': JSON.stringify({ name: 'steve-mcp', version: '1.2.3' }),
  '/repo/src/version.ts': VERSION_SOURCE,
}

/** package.json bumped, the manifest and SERVER_VERSION forgotten. */
export const driftedFiles: Record<string, string> = {
  ...matchingFiles,
  '/repo/mcpb/manifest.json': JSON.stringify({ name: 'steve-mcp', version: '1.2.2' }),
  '/repo/src/version.ts': VERSION_SOURCE.replace('1.2.3', '1.2.2'),
}

/** `npm view steve-mcp versions --json` before and after 1.2.3 went out. */
export const npmVersionsWithout = JSON.stringify(['0.0.0-stage', '0.1.0', '1.2.2'])
export const npmVersionsWith = JSON.stringify(['0.1.0', '1.2.2', '1.2.3'])
