import { useState } from 'react'
import { Icon } from '../center/Icon.tsx'
import type { CollectionProps } from '../center/catalog.ts'
import { clean, intervalLabel, rangeFor, todayShanghai } from '../center/common.ts'
import { useHostData } from './host-performance/session.tsx'
import { useOperations } from './operations/session.tsx'

const hints = {
  studio: '刷新钉钉排班并采集三店千川数据',
  shop: '使用三家店各自的 Chrome 资料采集抖店数据',
  bundle: '刷新钉钉排班，采集三店千川和抖店数据',
}

export function CollectionActions({ scope, date, period }: CollectionProps) {
  const host = useHostData()
  const ops = useOperations()
  const [starting, setStarting] = useState(false)
  const studio = scope !== 'shop'
  const shop = scope !== 'studio'
  if ((studio && !host.api) || (shop && !ops.desktop)) return null

  const range = scope === 'studio' && period === 'day' && date === todayShanghai()
    ? { start: date, end: date } : rangeFor(date, period)
  const manual = studio && (host.roster.manual || Object.keys(host.files).length > 0)
  const conflict = (studio && (host.pending || !!host.busy || ops.busy)) || (shop && (ops.busy || ops.loading || !!host.state?.syncing || !!host.busy))
  const active = (studio && host.pending) || (shop && ops.busy)
  const status = host.state
  const job = ops.job
  const sameRange = range && job?.range?.start === range.start && job.range.end === range.end
  const reason = manual ? '请在主播业绩的数据来源中还原手动导入的文件。'
    : !range ? '该周期还没有完整的业务日，请选择已结束的日期。' : ''
  async function start() {
    if (starting || conflict || manual || !range) return
    setStarting(true)
    try {
      const request = { date, period }
      if (studio) {
        const ok = await host.update(range, true, shop ? request : undefined)
        // 本机服务负责在排班同步后启动关联采集。旧运行时仅支持分开启动。
        if (shop && host.api?.syncAndCollect) { ops.refresh(); return }
        if (!ok) return
      }
      if (shop) await ops.control(request)
    } finally { setStarting(false) }
  }
  return <section className="collect-actions" aria-label="数据采集">
    {!active && <button className="collect-start" onClick={start} disabled={starting || conflict || !!reason}
      aria-describedby="collect-info"><Icon name="refresh" />{starting ? '正在启动' : '启动采集'}</button>}
    <div id="collect-info" role="status">
      {reason || (!active && range && <span>{period !== 'day' && intervalLabel(range) + '  '}{hints[scope]}</span>)}
      {studio && (host.error || host.busy || host.pending || status?.state === 'completed' || status?.state === 'stopped') &&
        <span>{host.pending && status ? (status.syncing ? '排班  ' : '千川 ' + status.completed + '/3  ') : ''}
          {clean(host.busy || host.error || status?.message || '')}</span>}
      {shop && (ops.error || ops.busy || sameRange) && !(status?.syncing && job?.state === 'preparing') && <span>
        {ops.busy && job?.range && !sameRange && intervalLabel(job.range) + '  '}
        {ops.busy && job ? '抖店 ' + job.completed + '/3  ' : ''}
        {clean(ops.error || job?.message || '')}</span>}
    </div>
    {studio && host.pending && <>
      {status?.state === 'paused' && <button disabled={!!host.busy} onClick={() => host.control('resume')}>继续采集千川</button>}
      <button disabled={!!host.busy || !!status?.syncing || status?.state === 'stopping'} onClick={() => host.control('stop')}>停止千川采集</button>
    </>}
    {shop && ops.busy && <button disabled={job?.state !== 'running'} onClick={() => ops.control()}>停止抖店采集</button>}
  </section>
}
