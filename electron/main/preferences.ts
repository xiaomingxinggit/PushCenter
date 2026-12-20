import {randomUUID} from 'node:crypto'
import {lstat, mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {defaultPreferences, type Preferences} from '../../src/center/preferences.ts'

// 从旧文件中逐项恢复。页面提交的修改则须整批合法，禁止把密钥或其他资料写入此文件。
function parse(input:unknown, strict:boolean):Partial<Preferences> {
  const patch:Partial<Preferences>={}
  const invalid=new Error('请检查设置项和取值。')
  if (input && typeof input==='object' && !Array.isArray(input)) {
    for (const [key,value] of Object.entries(input)) {
      if ((key==='followAutomation' || key==='maximizeOnAutomation' || key==='autoCheckUpdates') && typeof value==='boolean') {
        patch[key]=value
      } else if (key==='assistantModel' && (value==='deepseek-flash' || value==='deepseek-v4-pro')) {
        patch.assistantModel=value
      } else if (strict) throw invalid
    }
  }
  if (strict && !Object.keys(patch).length) throw invalid
  return patch
}

export async function openPreferences(directory:string) {
  const file=join(directory,'preferences.json')
  let current={...defaultPreferences}
  try {
    const info=await lstat(file)
    if (info.isFile() && info.size<=16384) {
      const saved=JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''))
      current={...current,...parse(saved,false)}
    }
  } catch {
    // 文件缺失或损坏时使用默认设置，只有用户主动保存才替换磁盘文件。
  }

  let pending=Promise.resolve()
  return {
    get value() {return {...current}},
    async save(input:unknown):Promise<Preferences> {
      const patch=parse(input,true)
      // 合并时使用上一次成功写入的值。写入失败不会阻塞后续修改。
      const saving=pending.then(async()=>{
        const next={...current,...patch}
        const temporary=join(directory,'.preferences-'+randomUUID()+'.tmp')
        try {
          await mkdir(directory,{recursive:true})
          await writeFile(temporary,JSON.stringify(next,null,2)+'\n',{flag:'wx',mode:0o600,flush:true})
          await rename(temporary,file)
        } catch {
          await rm(temporary,{force:true}).catch(()=>undefined)
          throw new Error('无法保存设置，请检查本机目录权限和磁盘空间。')
        }
        current=next
        return {...next}
      })
      pending=saving.then(()=>undefined,()=>undefined)
      return saving
    },
  }
}
