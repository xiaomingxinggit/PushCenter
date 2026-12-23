import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createServer } from 'vite'
import { periodRange, periods, titles } from '../src/center/common.ts'
import { parsePddBatch } from '../src/modules/pdd/model.ts'
import { buildPddPromotionMetrics } from '../electron/main/pdd-insights.ts'

async function loadReport(t:TestContext) {
  const dir=await mkdtemp(join(tmpdir(),'pc-pdd-daily-'))
  const server=await createServer({configFile:false,cacheDir:dir,server:{middlewareMode:true,watch:null,hmr:false,ws:false},
    optimizeDeps:{noDiscovery:true}})
  t.after(async()=>{await server.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  const {pddDocument}=await server.ssrLoadModule('/src/modules/pdd/PddMessage.tsx')
  return pddDocument
}

test('拼多多旧日报保留原六项，按当日金额算退款率，逐店匹配前日补全变化',async t=>{
  const pddDocument=await loadReport(t)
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
  assert.doesNotMatch(html+text,/成功退款率|成功退款金额|51\.25%|成交买家数|商品推广|商品\s*TOP\s*5|NaN|Infinity/)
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

test('拼多多日报逐店展示五项商品推广及前日变化，商品按成交金额降序取前五，周月报不变',async t=>{
  const pddDocument=await loadReport(t)
  const shop=(shop:string,spend:number)=>({
    shop,trade:[{label:'成交金额',value:'16000'},{label:'退款金额',value:'80'}],
    afterSale:[{label:'成功退款率',value:'1%'}],
    promotion:{metrics:buildPddPromotionMetrics({
      spend:{value:spend,unit:'YUAN'},netGmv:{value:spend*8,unit:'YUAN'},netOrderNum:18,
      orderSpendNetRoi:8,gmv:{value:spend*9,unit:'YUAN'},orderSpendRoiUnified:9,ctr:7,
    })},
  })
  const goods=(...items:[string,string|undefined,number][])=>({total:items.length,rows:items.map(([name,amount,orders],i)=>({
    goodsId:String(100-i),name,metrics:[{label:'成交订单数',value:String(orders)},
      ...(amount===undefined?[]:[{label:'成交金额',value:amount}])],
  }))})
  const source={source:'pdd-overview-v1',collectedAt:'2026-05-02T01:00:00Z'}
  const batch=parsePddBatch({...source,...periodRange('2026-05-01','day'),shops:[
    {...shop('甲店',120),goods:goods(['蓝杯','900',31],['红杯','300',21],['灰杯','--',99],
      ['黄杯','1,200.50',41],['白杯','1200.50',42],['黑杯','300',90],['绿杯','12,000',51],['小杯','50',61])},
    {...shop('乙店',180),goods:goods(['蓝盘','80',22],['灰盘','--',97],['白盘','2,100',32],['黑盘',undefined,98])},
  ]})
  // 两店的首件商品编号相同，前日名称不同，必须同时按店铺和商品编号匹配。
  const previous=parsePddBatch({...source,...periodRange('2026-04-30','day'),shops:[
    {...shop('乙店',240),goods:goods(['旧盘','200',22])},{...shop('甲店',100),goods:goods(['旧杯','600',31])},
  ]})
  const {html,text}=pddDocument(batch,'day',previous) as {html:string;text:string}
  const htmlShops=html.split(/class="(?:[^"]*\s)?pdd-shop(?:\s[^"]*)?"/).slice(1)
  const textShops=text.split(/甲店|乙店/).slice(1)
  assert.equal(htmlShops.length,2)
  assert.equal(textShops.length,2)
  const section=(body:string,name:string)=>body.split(new RegExp('class="(?:[^"]*\\s)?pdd-'+name+'(?:\\s[^"]*)?"'))[1]
    ?.split(/class="(?:[^"]*\s)?pdd-(?:daily|promotion|goods)(?:\s[^"]*)?"/)[0]??''
  const labels=(body:string)=>[...body.matchAll(/data-metric="([^"]+)"/g)].map(m=>m[1].replace(/[（(]元[）)]/g,''))
  const plain=(body:string)=>body.replace(/<[^>]+>/g,' ').replace(/,(?=\d{3}\b)/g,'')
  const expected=[
    {spend:120,change:/↑\s*20(?:\.0+)?\s*%/,top:[['绿杯',12000,51],['黄杯',1200.5,41],['白杯',1200.5,42],['蓝杯',900,31],['红杯',300,21]]},
    {spend:180,change:/↓\s*25(?:\.0+)?\s*%/,top:[['白盘',2100,32],['蓝盘',80,22]]},
  ] as const
  for (const [index,{spend,change,top}] of expected.entries()) {
    const block=htmlShops[index]
    const promotion=section(block,'promotion')
    const products=section(block,'goods')
    assert.deepEqual(labels(section(block,'daily')),['成交金额','成交订单数','客单价','退款金额','退款单数','退款率'])
    assert.deepEqual(labels(promotion),['花费','净交易额','净实际投产比','净成交笔数','实际投产比'])
    const rows=products.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/)?.[1].match(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)??[]
    assert.equal(rows.length,top.length)
    for (const content of [plain(block),plain(textShops[index])]) {
      assert.match(content,/商品推广/)
      assert.match(content,/商品\s*TOP\s*5/i)
      assert.doesNotMatch(content,/灰杯|黑杯|小杯|灰盘|黑盘|旧杯|旧盘|点击率|NaN|undefined|Infinity/)
      assert.doesNotMatch(content,index===0?/白盘|蓝盘/:/绿杯|黄杯|白杯|蓝杯|红杯/)
      let last=-1
      for (const [name] of top) {
        const at=content.indexOf(name)
        assert.ok(at>last,name+' 的排名不符')
        last=at
      }
    }
    for (const content of [plain(promotion),plain(textShops[index])]) {
      assert.match(content,change)
      for (const [label,value] of [['花费',spend],['净交易额',spend*8],['净实际投产比',8],['净成交笔数',18],['实际投产比',9]]) {
        assert.match(content,new RegExp('(?<!净)'+label+'[^\\d]*'+value+'(?:\\.0+)?(?![\\d.])'))
      }
    }
    assert.match(plain(promotion),/花费[^%]*?元/)
    assert.match(plain(promotion),/净交易额[^%]*?元/)
    for (const [i,[name,amount,orders]] of top.entries()) {
      const detail=plain(textShops[index]).split(name)[1].split(top[i+1]?.[0]??'\n\n')[0]
      assert.ok(rows[i].includes(name))
      for (const line of [plain(rows[i]),detail]) {
        const values=line.match(/\d+(?:\.\d+)?/g)?.map(Number)??[]
        assert.ok(values.includes(amount) && values.includes(orders),name+' 的成交金额或成交订单数不符')
        if (name==='蓝杯') assert.match(line,/↑\s*50(?:\.0+)?\s*%/)
        if (name==='蓝盘') assert.match(line,/↓\s*60(?:\.0+)?\s*%/)
      }
    }
  }
  for (const prior of [undefined,batch]) {
    const daily=pddDocument(batch,'day',prior)
    assert.doesNotMatch(daily.html+daily.text,/[↑↓]\s*(?:20|25)(?:\.0+)?\s*%/)
  }
  for (const period of ['week','month'] as const) {
    const periodBatch={...batch,...periodRange('2026-05-31',period),collectedAt:'2026-06-01T01:00:00Z'}
    const legacy={...periodBatch,shops:batch.shops.map(({shop,trade,afterSale})=>({shop,trade,afterSale}))}
    const current=pddDocument(periodBatch,period,previous)
    const original=pddDocument(legacy,period)
    assert.equal(current.html,original.html)
    assert.equal(current.text,original.text)
  }
})

test('拼多多日周月报逐店列出交易与售后原值，保留零值、空值标记及变化',async t=>{
  const pddDocument=await loadReport(t)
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
