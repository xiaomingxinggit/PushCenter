import { constants } from 'node:fs'
import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { exportProfile, loadProfile, runtimePaths } from '../electron/main/profile.ts'

const dir=join(runtimePaths().appData,'PushCenter')
const file=join(dir,'profile.local.json')
const [command,argument]=process.argv.slice(2)

async function run() {
  if (command==='init') {
    await mkdir(dir,{recursive:true})
    await copyFile(join(import.meta.dirname,'../electron/collector/shops.example.json'),file,constants.COPYFILE_EXCL)
    console.log('请填入真实三店配置后运行 npm run profile:check。',file)
    return
  }
  if (command==='export') {
    const target=join(await mkdtemp(join(dir,'transfer-')),'profile.local.json')
    const count=await exportProfile(dir,target)
    console.log('已导出三店配置和选中的 '+count+' 位联系人。迁移文件包含私人资料，请勿上传或公开。',target)
    return
  }
  if (command==='import') {
    if (!argument || basename(argument)!=='profile.local.json') throw new Error('请选择导出的 profile.local.json 文件。')
    const profile=await loadProfile(dirname(resolve(argument)))
    if (!profile) throw new Error('未找到迁移配置。')
    await mkdir(dir,{recursive:true})
    await writeFile(file,JSON.stringify(profile,null,2)+'\n',{mode:0o600,flag:'wx'})
    console.log('已导入三店配置，首次启动会录入 '+profile.contacts.length+' 位联系人。新设备默认暂停定时发送。')
    return
  }
  if (command!=='check') throw new Error('请选择 init、check、import 或 export。')
  const profile=await loadProfile(dir)
  if (!profile) throw new Error('尚未创建三店配置。请使用 npm run profile:init 或 npm run profile:import。')
  console.log('配置校验通过，三家店铺，预置联系人 '+profile.contacts.length+' 位。',file)
}

run().catch(error=>{
  console.error(error.code==='EEXIST' ? '本机已有配置，未覆盖。请核对 '+file : error.message)
  process.exitCode=1
})
