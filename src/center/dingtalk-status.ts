export const dingTalkStages = {
  capture: '生成图片',
  launch: '准备钉钉窗口',
  search: '搜索收件人',
  ocr: '识别搜索卡片',
  verify: '核对会话',
  prepare: '核对图片和输入框',
  paste: '粘贴图片',
  submit: '确认发送结果',
  restore: '还原窗口',
} as const

export type DingTalkStage = keyof typeof dingTalkStages

export type DingTalkStatus = {
  id: string
  source: 'manual' | 'scheduled'
  state: 'running' | 'stopping' | 'stopped' | 'completed' | 'failed' | 'uncertain'
  stage: DingTalkStage
  current: number
  total: number
  submitted: number
  elapsedMs: number
  stageMs: number
  timings: Partial<Record<DingTalkStage, number>>
}
