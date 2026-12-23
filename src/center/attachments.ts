export const pictureTitles = { studio: '直播间', shop: '抖店', douyin:'抖音数据', video:'视频组', pdd:'拼多多' } as const
export const reportTitles = { studio:'主播业绩', shop:'抖店运营', douyin:'抖音数据', video:'视频组', pdd:'拼多多' } as const
export type Picture = keyof typeof pictureTitles
export type Scope = Picture
export type Format = 'html' | Picture
export type PictureSource = { kind: Picture; html: string }
export type PictureLayout = 'phone' | 'desktop'

// 定时任务和其他模板保持 440 像素的手机长图，电脑宽图只用于手动选择的抖音报告。
export function pictureSize(layout: PictureLayout = 'phone') {
  return layout==='desktop' ? {width:1480,scale:2} : {width:440,scale:3}
}

export function attachmentName(htmlName: string, format: Format) {
  if (format === 'html') return htmlName
  const period = htmlName.match(/(日|周|月)报/)?.[0]
  if (!period) throw new Error('无法识别报告名称。')
  return pictureTitles[format] + '-' + period + '.png'
}
