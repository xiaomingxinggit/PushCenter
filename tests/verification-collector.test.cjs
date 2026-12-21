const {test}=require('node:test')
const assert=require('node:assert/strict')
const {openShops,configureShops}=require('../electron/collector/shop.cjs')
const {visibleChallenge}=require('../electron/collector/verification.cjs')

test('千川视频采集识别桌面滑块，等用户完成后才读取账户并恢复',async()=>{
  configureShops(['甲','乙','丙'].map(name=>({name,liveName:name})))
  let visible=true,checked=0
  const prompts=[]
  const page={
    url:()=> 'https://qianchuan.jinritemai.com/home?aavid=10',
    isClosed:()=>false,
    evaluate:async()=>{
      assert.equal(visible,false)
      checked++
      return {name:'甲',account:'10'}
    },
  }
  const session={isVerifying:target=>target===page&&visible}
  const switcher=await openShops(page,'video',AbortSignal.timeout(3000),(_text,waiting)=>{
    if (waiting!==undefined) prompts.push(waiting)
    if (waiting) visible=false
  },'甲',{session})
  assert.deepEqual(prompts,[true,false])
  assert.ok(checked>0)
  assert.equal(switcher.current,'甲')
  assert.match(visibleChallenge,/verify_center/)
})
