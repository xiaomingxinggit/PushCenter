import { useState } from 'react'
import { Icon } from '../center/Icon.tsx'
import type { CollectionProps } from '../center/catalog.ts'
import { clean, douyinRange, intervalLabel, rangeFor, todayShanghai } from '../center/common.ts'
import { manualRangeError } from '../center/manual.ts'
import { useHostData } from './host-performance/session.tsx'
import { useOperations } from './operations/session.tsx'
import { sameCollection } from './operations/runtime.ts'
import { useVideo } from './video/session.tsx'
import { sameVideo } from './video/runtime.ts'
import { usePdd } from './pdd/session.tsx'
import { samePdd } from './pdd/runtime.ts'

const hints = {
  studio: '刷新钉钉排班并采集三店千川数据',
  shop: '使用三家店各自的登录信息采集抖店数据',
  douyin: '与运营汇总共享三店自然日数据',
  video: '按千川账户分别采集推商品卡和推直播间视频素材消耗 TOP5',
  pdd: '交易按周期统计，售后取期末快照',
}

export function CollectionActions(props: CollectionProps) {
  const { scope, manualRange } = props
  const { date, period } = manualRange ? { date:manualRange.start, period:'day' as const } : props
  const host = useHostData()
  const ops = useOperations()
  const video = useVideo()
  const pdd = usePdd()
  const [starting, setStarting] = useState(false)
  const studio = scope === 'studio'
  const shop = scope==='shop' || scope==='douyin'
  const materials = scope==='video'
  const overview = scope==='pdd'
  const unavailable = (studio && !host.api) || (shop && !ops.desktop) || (materials && !video.desktop) || (overview && !pdd.desktop)
  if (unavailable && !manualRange) return null

  const range = manualRange ?? (studio && period === 'day' && date === todayShanghai()
    ? { start: date, end: date } : scope === 'douyin' ? douyinRange(date, period) : rangeFor(date, period))
  const imported = studio && ((!manualRange && host.roster.manual) || Object.keys(host.files).length > 0)
  const conflict = (studio && (host.pending || !!host.busy || (!manualRange && ops.busy) || video.busy)) ||
    (shop && (ops.busy || ops.loading || !!host.state?.syncing || !!host.busy)) ||
    (materials && (video.busy || video.loading || host.running || host.syncing)) ||
    (overview && (pdd.busy || pdd.loading))
  const active = (studio && host.pending) || (shop && ops.busy) || (materials && video.busy) || (overview && pdd.busy)
  const status = host.state
  const job = ops.job
  const selected = studio ? status : (shop ? job : materials ? video.job : pdd.job)?.manualRange
  const matches = manualRange && selected && selected.start===manualRange.start && selected.end===manualRange.end
  const sameRange = manualRange ? matches : shop && range && job && sameCollection(job,range,scope)
  const currentVideo = manualRange ? matches : materials && range && sameVideo(video.job,range)
  const currentPdd = manualRange ? matches : overview && range && samePdd(pdd.job,range)
  const reason = imported ? '请在主播业绩的数据来源中还原手动导入的文件。'
    : studio && video.busy ? '视频组正在使用千川，请稍后再采集。'
    : materials && (host.running || host.syncing) ? '主播业绩正在使用千川，请稍后再采集。'
    : manualRange ? manualRangeError(manualRange, todayShanghai(), studio) ||
      (unavailable ? '请使用桌面版或本机 Web 服务启动采集。' : '')
    : !range ? '该周期还没有完整的业务日，请选择已结束的日期。' : ''
  async function start() {
    if (starting || conflict || reason || !range) return
    setStarting(true)
    try {
      const request = manualRange ? {date,period,endDate:manualRange.end} : {date,period}
      if (studio) await host.update(manualRange ? {...range,boundary:'calendar'} : range, !manualRange)
      else if (materials) await video.control(request)
      else if (overview) await pdd.control(request)
      else await ops.control({...request,source:scope})
    } finally { setStarting(false) }
  }
  return <section className="collect-actions" aria-label="数据采集">
    {!active && <button className={manualRange ? 'primary' : 'collect-start'} onClick={start} disabled={starting || conflict || !!reason}
      aria-describedby="collect-info"><Icon name="refresh" />{starting ? '正在启动' : manualRange ? '开始采集' : scope==='douyin' && period!=='day' ? '补采缺失日期' : '启动采集'}</button>}
    <div id="collect-info" role="status">
      {reason ? <span className="collect-reason">{reason}</span> : (!manualRange && !active && range && <span>{period !== 'day' && intervalLabel(range) + '  '}
        {overview && period==='day'?'退款率按当天退款金额占成交金额的比例计算':hints[scope]}</span>)}
      {studio && (host.error || host.busy || host.pending || ((!manualRange || matches) && (status?.state === 'completed' || status?.state === 'stopped'))) &&
        <span>{manualRange && host.pending && status && !matches && intervalLabel(status)+'  '}
          {host.pending && status ? (status.syncing ? '排班  ' : '千川 ' + status.completed + '/3  ') : ''}
          {clean(host.busy || host.error || status?.message || '')}</span>}
      {shop && (ops.error || ops.busy || sameRange) && <span>
        {ops.busy && job?.range && !sameRange && intervalLabel(job.range) + '  '}
        {ops.busy && job ? '抖店 ' + job.completed + '/3  ' : ''}
        {clean(ops.error || job?.message || '')}</span>}
      {materials && (video.error || video.busy || currentVideo) && <span>
        {video.busy && video.job?.range && !currentVideo && intervalLabel(video.job.range)+'  '}
        {video.busy && video.job ? '千川 '+video.job.completed+'/'+video.job.total+'  ' : ''}
        {clean(video.error || video.job?.message || '')}</span>}
      {overview && (pdd.error || pdd.busy || currentPdd) && <span>
        {pdd.busy && pdd.job?.range && !currentPdd && intervalLabel(pdd.job.range)+'  '}
        {pdd.busy && pdd.job?.range ? '拼多多 '+pdd.job.completed+'/'+pdd.job.total+'  ' : ''}
        {clean(pdd.error || pdd.job?.message || '')}</span>}
    </div>
    {studio && host.pending && <>
      {status?.state === 'paused' && <button disabled={!!host.busy} onClick={() => host.control('resume')}>继续采集千川</button>}
      <button disabled={!!host.busy || !!status?.syncing || status?.state === 'stopping'} onClick={() => host.control('stop')}>停止千川采集</button>
    </>}
    {shop && ops.busy && <button disabled={job?.state !== 'running'} onClick={() => ops.control()}>停止抖店采集</button>}
    {materials && video.busy && <button disabled={video.job?.state!=='running'} onClick={()=>video.control()}>停止素材采集</button>}
    {overview && pdd.busy && <button disabled={pdd.job?.state!=='running'} onClick={()=>pdd.control()}>{pdd.job?.range?'停止拼多多采集':'关闭后台'}</button>}
  </section>
}
