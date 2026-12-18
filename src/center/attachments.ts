export const pictureTitles = { studio: '直播间', shop: '抖店' } as const
export type Picture = keyof typeof pictureTitles
export type Scope = Picture | 'bundle'
export type Format = 'html' | Picture
export type PictureSource = { kind: Picture; html: string }

export function attachmentName(htmlName: string, format: Format) {
  if (format === 'html') return htmlName
  const period = htmlName.match(/(日|周|月)报/)?.[0]
  if (!period) throw new Error('无法识别报告名称。')
  return pictureTitles[format] + '-' + period + '.png'
}
