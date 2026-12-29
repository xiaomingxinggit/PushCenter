import { useLayoutEffect, useRef, useState } from 'react'
import type { Draft } from './catalog.ts'
import { clean } from './common.ts'

type PictureDraft = Extract<Draft,{status:'ready'}>
const generating='正在生成图片…'

// 工作区与推送预览都复制导出管线生成的完整 PNG，不截取当前视口。
export function usePictureCopy(source:string,viewMode:boolean) {
  const job=useRef<symbol|null>(null)
  const [notice,setNotice]=useState('')

  useLayoutEffect(()=>{
    setNotice('')
    return ()=>{job.current=null}
  },[source,viewMode])

  useLayoutEffect(()=>{
    if (!notice || job.current) return
    const timer=setTimeout(()=>setNotice(''),3200)
    return ()=>clearTimeout(timer)
  },[notice])

  async function copyPicture(getDraft:()=>PictureDraft) {
    const render=window.desktopRuntime?.previewPicture
    if (!render || !source || job.current) return
    if (!navigator.clipboard?.write || typeof ClipboardItem==='undefined') {
      setNotice('当前环境不支持复制图片，请使用导出图片。')
      return
    }
    const current=job.current=Symbol()
    setNotice(generating)
    try {
      const {filename,html,images}=getDraft()
      if (images?.length!==1) throw new Error('请先选择单张报表。')
      const image=render({name:filename,bytes:new TextEncoder().encode(html),images}).then(png=>{
        if (job.current!==current) throw new Error('报表已切换。')
        return new Blob([new Uint8Array(png)],{type:'image/png'})
      })
      // 在右键或点击的用户手势内申请写入，生成长图期间保留剪贴板权限。
      await Promise.all([image,navigator.clipboard.write([new ClipboardItem({'image/png':image})])])
      if (job.current===current) setNotice('已复制图片')
    } catch (error) {
      if (job.current!==current) return
      const message=error instanceof Error ? error.message : ''
      setNotice(/[\u4e00-\u9fff]/.test(message) ? clean(message) : '复制图片失败，请检查剪贴板权限或使用导出图片。')
    } finally {
      if (job.current===current) job.current=null
    }
  }

  return {copyPicture,notice,copying:notice===generating}
}
