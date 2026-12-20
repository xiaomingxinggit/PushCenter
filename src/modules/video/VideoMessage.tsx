import { reportTitles } from '../../center/attachments.ts'
import type { Draft } from '../../center/catalog.ts'
import { clean, intervalLabel, titles, type Period } from '../../center/common.ts'
import { renderDocument } from '../../center/html.tsx'
import { money, timeStamp } from '../host-performance/display.ts'
import { EditionHeader } from '../operations/ShopMessage.tsx'
import hostCss from '../host-performance/daily.css?raw'
import editionCss from '../operations/shop.css?raw'
import { videoLimit, videoSource, type VideoBatch } from './model.ts'
import css from './video.css?raw'

export const videoSubtitle='千川推商品卡  视频素材消耗 TOP'+videoLimit
const empty='本期无消耗'

export function VideoTables({batch}:{batch:VideoBatch}) {
  return <div className="video-tables">
    {batch.accounts.map(({accountId,name,materials})=>
      <section key={accountId} className="video-account" data-account={accountId} data-count={materials.length}>
        <h2>{name}</h2>
        {materials.length ? <table aria-label={name+' 视频素材消耗排名'}>
          <colgroup><col className="video-index"/><col/><col className="video-cost"/></colgroup>
          <thead><tr><th scope="col">排名</th><th scope="col">视频素材</th><th scope="col">消耗（元）</th></tr></thead>
          <tbody>{materials.map(({title,materialId,spendFen},i)=>
            <tr key={materialId} data-material={materialId}>
              <td><span className="video-rank">{i+1}</span></td>
              <th scope="row"><span className="video-title">{clean(title)}</span><small>ID {materialId}</small></th>
              <td>{money(spendFen/100)}</td>
            </tr>)}</tbody>
        </table> : <p className="video-empty">{empty}</p>}
      </section>)}
  </div>
}

export function videoDocument(batch:VideoBatch,period:Period):Extract<Draft,{status:'ready'}> {
  const title=reportTitles.video+titles[period]
  const span=intervalLabel(batch)
  const html=renderDocument(title+' '+span,[hostCss,editionCss,css].join('\n'),
    <main className="pc-edition">
      <EditionHeader title={title} report={batch} day={period==='day'}/>
      <article id="video-page" data-source={videoSource} data-accounts={batch.accounts.length} className="pc-report">
        <div className="video-report">
          <p className="video-subtitle">{videoSubtitle}</p>
          <VideoTables batch={batch}/>
        </div>
        <footer className="pc-footer">
          <p>按千川账户分别排名，仅列出本期有消耗的视频素材。</p>
          <div><span>PushCenter</span><span>千川 视频素材</span><span>采集于 {timeStamp(batch.collectedAt)}</span></div>
        </footer>
      </article>
    </main>)
  const blocks=batch.accounts.map(({name,materials})=>[
    '【'+name+'】', ...(!materials.length ? [empty] : materials.map((m,i)=>
      (i+1)+'. '+clean(m.title)+'  ID '+m.materialId+'  消耗 '+money(m.spendFen/100)+' 元')),
  ].join('\n'))
  const text=[title+'  '+span,videoSubtitle,...blocks].join('\n\n')
  return {status:'ready',html,text,filename:title+'_'+batch.start+'.html',images:[{kind:'video',html}],
    message:span+'，'+batch.accounts.length+' 个千川账户，分别展示推商品卡素材消耗 TOP'+videoLimit+'。'}
}
