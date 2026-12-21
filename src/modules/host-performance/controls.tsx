import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { clean, stores, todayShanghai, validDay, type Range, type Store } from './roi.ts'
import { shortStore, timeStamp } from './display.ts'
import type { Data } from './use-data.ts'
import { Icon } from '../../center/Icon.tsx'

export function Dialog({ title, close, children, wide }: {
  title: string; close: () => void; children: ReactNode; wide?: boolean
}) {
  const label = useId()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog aria-labelledby={label} ref={ref} className={wide ? 'wide' : ''}
    onCancel={event => { event.preventDefault(); close() }}>
    <header><h2 id={label}>{title}</h2><button className="plain square" aria-label="关闭" onClick={close}><Icon name="close" /></button></header>
    <div className="body">{children}</div>
  </dialog>
}

function FilePicker({ data, store }: { data: Data; store?: Store }) {
  const file = store ? data.files[store] : data.roster.manual ? data.roster : undefined
  const content = store ? data.archive.hours.filter(h => h.store === store).length : 0
  return <div className="source-row">
    <div>
      <b>{store ? shortStore(store) : '钉钉排班表'}</b>
      <small>{file?.name || (store ? content ? content + ' 条小时数据  ' + timeStamp(data.archive.byShop?.[store] || '') : '暂无明细' : data.roster.name || '尚未导入')}</small>
    </div>
    {file && <button className="plain" disabled={!!data.busy} onClick={() => data.resetFile(store)}>{data.api ? '还原' : '移除'}</button>}
    <label className="picker">
      <input type="file" disabled={!!data.busy || data.running || (!!store && data.pending)} aria-label={'导入' + (store || '排班表')}
        accept={store ? '.xlsx,.xls,.csv' : '.xlsx,.xls'}
        onChange={event => {
          const item = event.target.files?.[0]
          event.target.value = ''
          if (item) void data.openFile(item, store)
        }} />
      <Icon name="upload" />{file ? '替换' : '导入'}
    </label>
  </div>
}

function Settings({ data }: { data: Data }) {
  const connection = data.connection
  const [clear, setClear] = useState(false)
  return <details className="settings">
    <summary>Chrome 扩展连接 <span>{connection?.hasToken ? '已加密保存' : '手动配对'}</span></summary>
    <p>使用已登录抖店的 Chrome 配置。令牌只由当前 Windows 用户解密，留空可保留现有设置。</p>
    <form key={connection?.profile} onSubmit={event => {
      event.preventDefault()
      const form = event.currentTarget
      const values = new FormData(form)
      const token = String(values.get('token') || '').trim()
      void data.settings({ profile: String(values.get('profile') || '').trim(), ...(token ? { token } : {}) })
      const input = form.querySelector<HTMLInputElement>('input[type=password]')
      if (input) input.value = ''
    }}>
      <label>Chrome 配置名<input required name="profile" defaultValue={connection?.profile || 'Default'} placeholder="Default 或 Profile 1" /></label>
      <label>扩展令牌<input type="password" name="token" autoComplete="off" placeholder="可选" /></label>
      <div className="inline">
        <button className="primary" disabled={!!data.busy || data.running}>保存连接</button>
        {connection?.hasToken ?
          <button type="button" className="plain" disabled={!!data.busy || data.running} onClick={() => {
            if (clear) void data.settings({ clearToken: true })
            setClear(!clear)
          }}>{clear ? '确认清除令牌' : '清除令牌'}</button>
          : <button type="button" disabled={!!data.busy || data.running} onClick={() => data.settings()}>从本机 w-assistant 导入连接</button>}
      </div>
    </form>
  </details>
}

function ExtraExports({ data, range, close }: { data: Data; range: Range; close: () => void }) {
  const [dates, setDates] = useState(range)
  const [shop, setShop] = useState<Store>()
  const invalid = !validDay(dates.start) || !validDay(dates.end) || dates.end < dates.start
    || Date.parse(dates.end) - Date.parse(dates.start) > 30 * 86400000
  const disabled = !!data.busy || data.running || invalid
  return <details className="settings">
    <summary>{data.api ? '自选采集日期和分店导出' : '分店导出'}</summary>
    <div className="date-form">
      {(['start', 'end'] as const).map(key => <label key={key}>
        {key === 'start' ? '开始日期' : '结束日期'}
        <input type="date" value={dates[key]} onChange={e => setDates({ ...dates, [key]: e.target.value })} />
      </label>)}
    </div>
    {invalid && <p className="warn">请选择起止日期，单次最多 31 天。</p>}
    {data.api && <button disabled={disabled || data.pending || dates.end > todayShanghai() || !!Object.keys(data.files).length}
      onClick={() => { close(); void data.update(dates, false) }}>采集这段时间的三店数据</button>}
    <p>按以上日期导出，选择一家店铺可下载小时明细。</p>
    <div className="inline">
      <select aria-label="导出的店铺" value={shop || ''} onChange={e => setShop(stores.find(s => s === e.target.value))}>
        <option value="">全部店铺</option>{stores.map(s => <option key={s} value={s}>{shortStore(s)}</option>)}
      </select>
      <button disabled={disabled} onClick={() => data.exportFile(dates, shop, 'room')}>汇总 Excel</button>
      <button disabled={disabled || !shop} onClick={() => data.exportFile(dates, shop, 'csv')}>小时明细 CSV</button>
    </div>
  </details>
}

export function Sources({ data, range, close, future }: { data: Data; range: Range; close: () => void; future: boolean }) {
  const manual = Object.keys(data.files).length > 0
  return <Dialog title="数据来源" close={close}>
    {data.api && <div className="source-title">
      <h3>排班原件</h3>
      <button className="plain" disabled={!!data.busy} onClick={data.folder}><Icon name="folder" />打开排班文件夹</button>
    </div>}
    <FilePicker data={data} />
    {data.sheets.length > 1 && <label className="source-action">排班工作表
      <select aria-label="排班工作表" disabled={!!data.busy} value={data.sheet} onChange={e => data.setSheet(e.target.value)}>
        <option value="">自动按日期匹配</option>
        {data.sheets.map(s => <option key={s} value={s}>{clean(s)}</option>)}
      </select>
    </label>}
    {data.api && <div className="source-action">
      <span>{data.roster.manual ? '正在使用手动导入的排班' : '上次下载 ' + timeStamp(data.roster.at)}</span>
      <button disabled={!!data.busy || data.running} onClick={() => { close(); void data.update() }}>仅同步排班</button>
    </div>}
    <h3>千川小时明细</h3>
    {data.pending && <p>请先继续或停止已有任务，再手动导入明细。</p>}
    {stores.map(store => <FilePicker data={data} key={store} store={store} />)}
    <p>支持 Excel、CSV，需含日期、时段、消耗和 GMV。手动导入只在当前窗口使用{data.api ? '，临时替代对应店铺的归档' : ''}。</p>
    {data.api && <>
      <div className="source-action">
        <span>{manual ? '还原手动明细后可采集' : '上次采集 ' + timeStamp(data.archive.collectedAt)}</span>
        <button disabled={!!data.busy || data.pending || manual || future} onClick={() => { close(); void data.update(range, false) }}>仅采集千川</button>
      </div>
    </>}
    <ExtraExports data={data} range={range} close={close} />
    {data.api?.connection && <Settings data={data} />}
    <footer>
      <div role="status" className={data.error ? 'warn' : ''}>{clean(data.busy || data.error || data.message)}</div>
      <button className="primary" onClick={close}>完成</button>
    </footer>
  </Dialog>
}
