export const pictureTitles = { studio: '直播间', shop: '抖店', douyin:'抖音数据', video:'视频组' } as const
export const reportTitles = { studio:'主播业绩', shop:'抖店运营', douyin:'抖音数据', video:'视频组' } as const
export type Picture = keyof typeof pictureTitles
export type Scope = Picture
export type Format = 'html' | Picture
export type PictureSource = { kind: Picture; html: string }

export function attachmentName(htmlName: string, format: Format) {
  if (format === 'html') return htmlName
  const period = htmlName.match(/(日|周|月)报/)?.[0]
  if (!period) throw new Error('无法识别报告名称。')
  return pictureTitles[format] + '-' + period + '.png'
}
