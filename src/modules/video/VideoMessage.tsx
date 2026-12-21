import { reportTitles } from '../../center/attachments.ts'
import type { Draft } from '../../center/catalog.ts'
import { clean, intervalLabel, titles, type Period } from '../../center/common.ts'
import { renderDocument } from '../../center/html.tsx'
import { money, timeStamp } from '../host-performance/display.ts'
import { EditionHeader } from '../operations/ShopMessage.tsx'
import hostCss from '../host-performance/daily.css?raw'
import editionCss from '../operations/shop.css?raw'
import { videoLimit, videoSource, type VideoAccount, type VideoBatch } from './model.ts'
import css from './video.css?raw'

export const videoSubtitle='千川视频素材消耗榜  按账户和推广目标分别排名'
const empty='本期无消耗'

function boards(account:VideoAccount) {
  return [
    {goal:'product',label:'推商品卡',items:account.materials},
    {goal:'live',label:'推直播间',items:account.liveMaterials},
  ]
}

function VideoBoard({name,board}:{name:string;board:ReturnType<typeof boards>[number]}) {
  const {goal,label,items}=board
  return <div className="video-board" data-goal={goal}>
    <h3>{label} <span>TOP{videoLimit}</span></h3>
    {items?.length ? <table aria-label={name+' '+label+' 视频素材消耗排名'}>
      <colgroup><col className="video-index"/><col/><col className="video-cost"/></colgroup>
      <thead><tr><th scope="col">排名</th><th scope="col">视频素材</th><th scope="col">消耗（元）</th></tr></thead>
      <tbody>{items.map(({title,materialId,spendFen},i)=>
        <tr key={materialId} data-material={materialId}>
          <td><span className="video-rank">{i+1}</span></td>
          <th scope="row"><span className="video-title">{clean(title)}</span><small>ID {materialId}</small></th>
          <td>{money(spendFen/100)}</td>
        </tr>)}</tbody>
    </table> : <p className="video-empty">{items ? empty : '尚未采集'}</p>}
  </div>
}

export function VideoTables({batch}:{batch:VideoBatch}) {
  return <div className="video-tables">
    {batch.accounts.map(account=>
      <section key={account.accountId} className="video-account" data-account={account.accountId}>
        <h2>{account.name}</h2>
        <div className="video-boards">
          {boards(account).map(board=><VideoBoard key={board.goal} name={account.name} board={board}/>)}
        </div>
      </section>)}
  </div>
}

export function videoDocument(batch:VideoBatch,period:Period):Extract<Draft,{status:'ready'}> {
  if (batch.source!==videoSource || batch.accounts.some(a=>!a.liveMaterials)) {
    throw new Error('缺少推直播间榜单，请重新采集。')
  }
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
          <p>同一素材可分别上榜，消耗按各自推广目标统计。</p>
          <div><span>PushCenter</span><span>千川 视频素材</span><span>采集于 {timeStamp(batch.collectedAt)}</span></div>
        </footer>
      </article>
    </main>)
  const blocks=batch.accounts.map(account=>[
    '【'+account.name+'】', ...boards(account).map(({label,items})=>[
      label+' TOP'+videoLimit,
      ...(items?.length ? items.map((m,i)=>
        (i+1)+'. '+clean(m.title)+'  ID '+m.materialId+'  消耗 '+money(m.spendFen/100)+' 元') : [empty]),
    ].join('\n')),
  ].join('\n'))
  const text=[title+'  '+span,videoSubtitle,...blocks].join('\n\n')
  return {status:'ready',html,text,filename:title+'_'+batch.start+'.html',images:[{kind:'video',html}],
    message:span+'，'+batch.accounts.length+' 个千川账户，推商品卡和推直播间各列消耗前五。'}
}
