import { useMemo, useState, type ReactNode } from 'react'
import { clean, stores, type Range, type Store, type Person } from './roi.ts'
import { partTimeReport, storeHeaders, storeRows } from './reports.ts'
import { duration, money, ratio, clock, shortStore } from './display.ts'
import { Dialog } from './controls.tsx'
import { Icon } from '../../center/Icon.tsx'
import type { Data } from './use-data.ts'

type Selection = { data: Data; range: Range; store?: Store }

export function Table({ labels, children, name }: { labels: string[]; children: ReactNode; name: string }) {
  return <div className="scroll" role="region" aria-label={name} tabIndex={0}>
    <table><thead><tr>{labels.map((label, i) => <th scope="col" key={i}>{label}</th>)}</tr></thead>
      <tbody>{children}</tbody></table>
  </div>
}

function Coverage({ row }: { row: { minutes: number; matched: number; cost: number } }) {
  const state = !row.matched ? '待匹配' : row.matched < row.minutes ? '部分匹配' : row.cost === 0 ? '零消耗' : '已匹配'
  return <span className={'badge' + (!row.matched ? ' dim' : row.matched < row.minutes ? ' partial' : '')}>{state}</span>
}

export function HostTable({ people }: { people: Person[] }) {
  const [person, setPerson] = useState('')
  const current = people.find(p => p.person === person)
  const top = Math.max(1, ...people.map(row => row.roi || 0))
  return <>
    <Table name="各主播业绩" labels={['主播', 'ROI', '班次', '排班时长', '匹配时长', '成交金额 (元)', '消耗金额 (元)', '数据状态', '明细']}>
      {people.map((row, i) =>
        <tr key={row.person}>
          <td><span className={'avatar shade' + i % 4}>{Array.from(row.person)[0]}</span>
            <button className="person" aria-label={'查看' + row.person + '的班次'} onClick={() => setPerson(row.person)}>{row.person}</button></td>
          <td><div className="ratio"><span><i style={{width: Math.max(0, (row.roi || 0) / top * 100) + '%'}} /></span>
            <strong>{ratio(row.roi)}</strong></div></td>
          <td>{row.details.length}</td>
          <td>{duration(row.minutes)}</td>
          <td>{duration(row.matched)}</td>
          <td>{money(row.matched ? row.gmv : null)}</td>
          <td>{money(row.matched ? row.cost : null)}</td>
          <td><Coverage row={row} /></td>
          <td><button className="plain square" aria-label={row.person + '明细'} onClick={() => setPerson(row.person)}><Icon name="right" /></button></td>
        </tr>)}
    </Table>
    {current && <Dialog wide title={current.person + ' 的班次明细'} close={() => setPerson('')}>
      <p>{current.details.length} 个班次，已匹配 {duration(current.matched)}，合计 ROI {ratio(current.roi)}。</p>
      <Table name="个人班次" labels={['日期', '店铺', '排班时段', '已匹配', '成交 (元)', '消耗 (元)', 'ROI', '数据状态']}>
        {current.details.map((r, i) => <tr key={i}>
          <td>{r.date}</td><td>{shortStore(r.store)}</td><td>{clock(r.startMinute)} – {clock(r.endMinute)}</td>
          <td>{duration(r.matched)}</td><td>{money(r.matched ? r.gmv : null)}</td><td>{money(r.matched ? r.cost : null)}</td>
          <td>{ratio(r.roi)}</td><td>{r.conflict ? '重叠 ' + r.conflict + ' 分钟' : <Coverage row={r} />}</td>
        </tr>)}
      </Table>
    </Dialog>}
  </>
}

export function StoreTable({ data: { roster, hours }, range, store }: Selection) {
  const rows = useMemo(() => (store ? [store] : stores).flatMap(s => storeRows(roster.slots, hours, range, s)),
    [roster, hours, range, store])
  const indices = [0, 8, 2, 1, 3, 4, 5, 6, 7, 10, 9, 11, 12]
  return <Table name="直播间双岗汇总" labels={indices.map(i => storeHeaders[i])}>
    {rows.map((row, i) => <tr key={i} className={row[0] === '总和' ? 'subtotal' : ''}>
      {indices.map(index => {
        const value = row[index]
        return <td key={index}>{typeof value === 'number' ? money(value) : value ? shortStore(clean(value)) : '—'}</td>
      })}
    </tr>)}
  </Table>
}

export function PartTable({ data: { roster, hours, colors, colorWarning }, range, store }: Selection) {
  const result = useMemo(() => partTimeReport(roster.slots, hours, range, colors, store), [roster, hours, range, colors, store])
  return <>
    <div className="explain">
      <b>{result.people.length} 人，兼职 {duration(result.prefixMinutes + result.colorMinutes)}</b>
      <span>前缀识别 {duration(result.prefixMinutes)}，颜色识别 {duration(result.colorMinutes)}</span>
      <span>另有 {result.unmatched.length} 班未找到同表常规班，未计入。</span>
      {colorWarning && <span className="warn">{colorWarning}</span>}
    </div>
    {!!result.people.length && <Table name="兼职时长" labels={['人员', '班次', '主播时长', '中控时长', '总时长']}>
      {result.people.map(r => <tr key={r.person}><td>{r.person}</td><td>{r.shifts}</td>
        <td>{duration(r.anchor)}</td><td>{duration(r.control)}</td><td>{duration(r.minutes)}</td></tr>)}
    </Table>}
    <Table name="兼职来源" labels={['日期', '店铺', '人员', '岗位', '时段', '时长', '识别方式', '时段成交 (元)', '分店表成交 (元)', '原表位置', '计入状态']}>
      {[...result.rows, ...result.unmatched].map((row, i) => <tr key={i}>
        <td>{row.date}</td><td>{shortStore(row.store)}</td><td>{row.person}</td><td>{row.role}</td><td>{row.time}</td>
        <td>{duration(row.minutes)}</td><td>{row.method}</td><td>{money(row.baseline ? row.amount : null)}</td>
        <td title={row.summaryRef}>{money(row.baseline ? row.summaryAmount : null)}</td>
        <td>{clean(row.sheet)}!{row.cell}</td>
        <td>{!row.baseline ? '无常规班' : row.partial ? '部分匹配' : row.matched ? '已匹配' : '缺少业绩'}</td>
      </tr>)}
    </Table>
  </>
}
