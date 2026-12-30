export const pictureTitles = { studio: '直播间', shop: '抖店', douyin:'抖音数据', video:'视频组', pdd:'拼多多' } as const
export const reportTitles = { studio:'主播业绩', shop:'抖店运营', douyin:'抖音数据', video:'视频组', pdd:'拼多多' } as const
export type Picture = keyof typeof pictureTitles
export type Scope = Picture
export type Format = 'html' | Picture
export type PictureSource = { kind: Picture; html: string }
export type PictureLayout = 'phone' | 'desktop'
export type DouyinLayout = 'day' | 'week' | 'split' | 'month'
export const douyinPictureScales = [2,3,4] as const
export type DouyinPictureScale = typeof douyinPictureScales[number]
export const defaultDouyinPictureScale:DouyinPictureScale = 3

export function parseDouyinPictureScale(value:unknown):DouyinPictureScale {
  const scale=douyinPictureScales.find(option=>option===value)
  if (scale===undefined) throw new Error('抖音图片清晰度请选择 2 倍、3 倍或 4 倍。')
  return scale
}

// 与原生助手 ReportPictureWidth 同步。横排月报每多一天增加 132 像素。
export function douyinWidth(layout:DouyinLayout,days:number) {
  if (layout==='day') return 1870
  return layout==='month' ? Math.max(1970,370+132*days) : 1970
}

export function douyinPage(html:string) {
  const match=html.match(/<article id="douyin-page" data-source="[^"]+" data-period="(day|week|month)" data-layout="(day|week|split|month)" data-days="([1-9]|[12]\d|3[01])"/)
  if (match) return {period:match[1],layout:match[2] as DouyinLayout,days:Number(match[3])}
}

// 抖音包括定时生成的报表都按文档宽度截图，预览缩放和旧手机选项不改变图片。
export function pictureSize(layout: PictureLayout = 'phone',html='',pictureScale:DouyinPictureScale=defaultDouyinPictureScale) {
  const page=douyinPage(html)
  if (page) return {width:douyinWidth(page.layout,page.days),scale:parseDouyinPictureScale(pictureScale),maxHeight:6200}
  if (layout==='desktop') throw new Error('请重新生成抖音宽图。')
  return {width:440,scale:3,maxHeight:5200}
}

export function attachmentName(htmlName: string, format: Format) {
  if (format === 'html') return htmlName
  const period = htmlName.match(/(日|周|月)报/)?.[0]
  if (!period) throw new Error('无法识别报告名称。')
  return pictureTitles[format] + '-' + period + '.png'
}
