declare module 'opentype.js' {
  export interface OpenTypeGlyph {
    name?: string
    unicode?: number
    path?: {commands?: Array<{x?: number; y?: number}>}
    points?: Array<{x?: number; y?: number}>
  }
  export interface OpenTypeFont {glyphs: {glyphs: Record<string, OpenTypeGlyph>}}
  const opentype: {parse(buffer: ArrayBuffer | Uint8Array): OpenTypeFont}
  export default opentype
}
