import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createServer } from 'vite'
import { periodRange, periods, titles } from '../src/center/common.ts'

test('拼多多日报只展示六项，按当日金额算退款率，逐店匹配前日补全变化',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-pdd-daily-'))
  const server=await createServer({configFile:false,cacheDir:dir,server:{middlewareMode:true,watch:null,hmr:false,ws:false},
    optimizeDeps:{noDiscovery:true}})
  t.after(async()=>{await server.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  const {pddDocument}=await server.ssrLoadModule('/src/modules/pdd/PddMessage.tsx')
  const shop=(name:string,sales:string,refund:string,orders='10')=>({shop:name,trade:[
    {label:'成交金额',value:sales,change:'↑ 12.50%'},{label:'成交订单数',value:orders},
    {label:'成交买家数',value:'9'},{label:'客单价',value:'111.11',change:'↓ 8.14%'},
    {label:'退款金额',value:refund},{label:'退款单数',value:'2',change:'--'},
  ],afterSale:[{label:'成功退款率',value:'51.25%'},{label:'成功退款金额',value:'435.20'}]})
  const batch={source:'pdd-overview-v1',start:'2026-05-01',end:'2026-05-01',collectedAt:'2026-05-02T01:05:00Z',
    shops:[shop('甲店','1,000.00','100.00'),shop('乙店','100','0')]}
  const previous={...batch,start:'2026-04-30',end:'2026-04-30',shops:[shop('乙店','200','50'),shop('甲店','￥1,000.00','50元','20')]}
  const {html,text}=pddDocument(batch,'day',previous)
  const labels=['成交金额','成交订单数','客单价','退款金额','退款单数','退款率']
  assert.deepEqual(Array.from((html as string).matchAll(/data-metric="([^"]+)"/g),m=>m[1]),[...labels,...labels])
  assert.doesNotMatch(html+text,/成功退款率|成功退款金额|51\.25%|成交买家数|NaN|Infinity/)
  assert.ok(html.includes('退款金额 ÷ 成交金额'))
  const [a,b]=text.split('【乙店】')
  for (const delta of ['↑ 12.50%','↓ 50.00%','↓ 8.14%','↑ 100.00%','0.00%','↑ 5.00 个百分点']) {
    assert.ok(a.includes(delta) && html.includes(delta),delta)
  }
  assert.match(a,/退款率 10\.00%/)
  assert.match(b,/退款率 0\.00%.*↓ 25\.00 个百分点/)
  for (const prior of [undefined,batch,{...previous,shops:[shop('其他店','100','30')]}]) {
    const single=pddDocument(batch,'day',prior)
    assert.doesNotMatch(single.text,/个百分点|↓ 50\.00%|--/)
    assert.match(single.text,/↑ 12\.50%/)
  }
  for (const [sales,refund,expected] of [['0','0','—'],['--','7','—'],['100','--','—'],['1,2','3','—'],['80','90','112.50%']]) {
    const report=pddDocument({...batch,shops:[shop('甲店',sales,refund)]},'day')
    assert.ok(report.text.includes('退款率 '+expected))
    assert.doesNotMatch(report.html+report.text,/NaN|Infinity/)
  }
  for (const period of ['week','month'] as const) {
    const report=pddDocument({...batch,...periodRange(batch.start,period)},period,previous)
    assert.match(report.text,/成功退款率 51\.25%/)
    assert.doesNotMatch(report.text,/个百分点|退款金额 ÷ 成交金额/)
  }
})

test('拼多多日周月报逐店列出交易与售后原值，保留零值、空值标记及变化',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-pdd-preview-'))
  const server=await createServer({configFile:false,cacheDir:dir,server:{middlewareMode:true,watch:null,hmr:false,ws:false},
    optimizeDeps:{noDiscovery:true}})
  t.after(async()=>{await server.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  const {pddDocument}=await server.ssrLoadModule('/src/modules/pdd/PddMessage.tsx')
  for (const period of periods) {
    const range=periodRange('2026-05-31',period)
    const shops=[
      {shop:'甲店',trade:[{label:'支付金额（元）',value:'1,234.00',change:'+3.50%'},{label:'支付人数',value:'0'}],
        afterSale:[{label:'退款金额（元）',value:'--'}]},
      {shop:'乙店',trade:[{label:'支付人数',value:'9'}],afterSale:[{label:'退款率',value:'2.50%',change:'下降 0.5%'}]},
    ]
    const batch={...range,source:'pdd-overview-v1',collectedAt:'2026-06-02T01:05:00Z',shops}
    const {filename,images,html,text}=pddDocument(batch,period)
    assert.equal(filename,'拼多多'+titles[period]+'_'+range.start+'.html')
    assert.deepEqual(images,[{kind:'pdd',html}])
    assert.match(html,/<article id="pdd-page" data-source="pdd-overview-v1" data-shops="2"/)
    assert.equal(html.match(/<th scope="row">/g)?.length,5)
    assert.equal(html.match(/<th scope="col">变化/g)?.length,2)
    for (const {shop,trade,afterSale} of shops) {
      const block=text.split('【'+shop+'】')[1].split('【')[0]
      const [sales,refunds]=block.split('售后数据')
      assert.match(sales,/交易数据/)
      for (const [label,items,section] of [['交易数据',trade,sales],['售后数据',afterSale,refunds]] as const) {
        assert.ok(html.includes('aria-label="'+shop+' '+label+'"'))
        for (const item of items) assert.ok(section.includes(item.label+' '+item.value))
      }
    }
    assert.match(text,/\+3\.50%/)
    assert.match(text,/下降 0\.5%/)
    assert.ok(html.includes('截至 '+range.end) && text.includes('截至 '+range.end))
    if (period!=='day') assert.ok(html.includes('期末快照') && text.includes('期末快照'))
    const snapshot=pddDocument({...batch,shops:[{...shops[0],afterSale:[
      {label:'平均退款时长',value:'8时15分',change:'领先 60.79% 同行同层'},
      {label:'纠纷退款数',value:'8',change:'免罚8笔'},
    ]}]},period)
    assert.ok(snapshot.text.includes('说明 免罚8笔'))
    assert.ok(snapshot.html.includes('领先 60.79% 同行同层'))
    assert.doesNotMatch(snapshot.text,/变化 (免罚|领先)/)
    assert.doesNotMatch(html+text,/抖店运营|罗盘|主播|NaN|undefined/)
    shops[0].shop='示例\u00b7店 <甲>'
    const escaped=pddDocument(batch,period)
    assert.match(escaped.html,/示例 店 &lt;甲&gt;/)
    assert.match(escaped.text,/示例 店 <甲>/)
  }
})
