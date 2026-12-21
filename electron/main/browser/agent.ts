import {randomUUID} from 'node:crypto'
import type {AssistantControl,AssistantReply,AssistantTask} from '../../../src/center/assistant.ts'
import {clean} from '../../../src/center/common.ts'
import type {AgentContext,AgentTool} from './agent-types.ts'

type Call={id:string;type:'function';function:{name:string;arguments:string}}
type Message={role:'assistant';content:string|null;tool_calls:Call[]}|{role:'tool';tool_call_id:string;content:string}
type Reply={content?:string;tool_calls?:Call[]}
type Request=(history:Message[])=>Promise<unknown>
const maxSteps=24

export function describeTools(tools:AgentTool[]) {
  return tools.map(({name,description,properties,required})=>({type:'function',
    function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}}}))
}

// 验证模型的请求，不把任意选择器、脚本、方法名转发给 Electron。
function validate(tool:AgentTool,raw:string):Record<string,unknown> {
  const invalid=new Error('AI 工具参数无效，已停止。')
  if (typeof raw!=='string'||raw.length>8000) throw invalid
  let args:Record<string,unknown>
  try {args=JSON.parse(raw)} catch {throw invalid}
  if (!args || typeof args!=='object'||Array.isArray(args)||tool.required.some(k=>!Object.hasOwn(args,k))) throw invalid
  for (const [key,value] of Object.entries(args)) {
    if (!Object.hasOwn(tool.properties,key)) throw invalid
    const rule=tool.properties[key]
    if (rule.type==='integer'?!Number.isSafeInteger(value):typeof value!==rule.type) throw invalid
    if (typeof value==='string' && (value.length<(rule.minLength??0) || value.length>(rule.maxLength??2000) ||
      (rule.enum&&!rule.enum.includes(value)) || value.includes('\0'))) throw invalid
    if (typeof value==='number' && (!Number.isFinite(value)||value<(rule.minimum??-Number.MAX_SAFE_INTEGER) ||
      value>(rule.maximum??Number.MAX_SAFE_INTEGER))) throw invalid
  }
  return args
}

export class AgentTask {
  private status:AssistantTask
  private controller:AbortController
  private release?:()=>void

  constructor(id:string,controller:AbortController) {
    this.controller=controller
    this.status={id,state:'running',step:0,message:'正在理解任务',log:[]}
  }

  view() {return structuredClone(this.status)}

  control(input:AssistantControl) {
    const s=this.status
    if (!input || input.id!==s.id || !['running','paused','confirming'].includes(s.state)) return false
    const {action}=input
    if (action==='pause' && s.state==='running') {
      s.state='paused'
      return true
    }
    if (action==='cancel' || (action==='reject' && s.confirmation && s.confirmation.id===input.confirmationId)) {
      this.cancel()
      return true
    }
    if (action==='resume' && s.state==='paused' ||
      action==='approve' && s.state==='confirming' && s.confirmation && input.confirmationId===s.confirmation.id) {
      delete s.confirmation
      s.state='running'
      this.release?.()
      return true
    }
    return false
  }

  private cancel() {
    this.status.state='stopping'
    delete this.status.confirmation
    this.controller.abort(new Error('已取消助手任务。'))
  }

  private async wait(signal:AbortSignal) {
    signal.throwIfAborted()
    if (this.status.state!=='paused' && this.status.state!=='confirming') return
    await new Promise<void>(resolve=>{
      const wake=()=>{
        signal.removeEventListener('abort',wake)
        this.release=undefined
        resolve()
      }
      this.release=wake
      signal.addEventListener('abort',wake,{once:true})
    })
    signal.throwIfAborted()
    if (this.status.state==='paused') await this.wait(signal)
  }

  async execute(message:string,tools:AgentTool[],request:Request,signal:AbortSignal):Promise<AssistantReply> {
    const state=this.status
    const progress=(value:string)=>{
      state.message=clean(value).slice(0,180)
      if (state.message!==state.log.at(-1)) state.log=[...state.log.slice(-23),state.message]
    }
    const context:AgentContext={
      message,signal,progress,
      checkpoint:()=>this.wait(signal),
      confirm:async(title,detail)=>{
        await this.wait(signal)
        signal.throwIfAborted()
        state.confirmation={id:randomUUID(),title:clean(title).slice(0,100),detail:clean(detail).slice(0,2400)}
        state.state='confirming'
        await this.wait(signal)
      },
    }
    const ids=new Set<string>()
    const history:Message[]=[]
    let size=0
    try {
      for (;;) {
        await context.checkpoint()
        const reply=await request(history) as Reply
        await context.checkpoint()
        const calls=reply?.tool_calls
        if (calls!==undefined&&calls!==null&&!Array.isArray(calls)) throw new Error('AI 工具指令异常，已停止。')
        if (!calls?.length) {
          if (typeof reply?.content!=='string' || !reply.content.trim()) throw new Error('助手没有返回有效结果，请核对已执行的步骤。')
          state.state='completed'
          progress('任务结束')
          return {text:reply.content.replace(/\u00b7/g,' ').trim().slice(0,12000)}
        }
        if (calls.length>6 || state.step+calls.length>maxSteps) throw new Error('已达助手操作上限，请核对现有结果。')
        const batch=calls.map(call=>{
          const tool=tools.find(t=>t.name===call?.function?.name)
          if (!tool || call.type!=='function' || typeof call.id!=='string' || !/^[\w.-]{1,128}$/.test(call.id))
            throw new Error('AI 返回了不支持的工具指令。')
          if (ids.has(call.id)) throw new Error('检测到重复的助手指令，已停止。')
          ids.add(call.id)
          return {tool,call,args:validate(tool,call.function.arguments)}
        })
        history.push({role:'assistant',content:null,tool_calls:batch.map(({tool,call})=>({
          type:'function',id:call.id,function:{name:tool.name,arguments:call.function.arguments},
        }))})
        for (const {tool,call,args} of batch) {
          await context.checkpoint()
          state.step++
          progress(tool.description.split('。')[0])
          const value=await tool.run(args,context)
          await context.checkpoint()
          const result=JSON.stringify(value??null)
          const content=result.length<=16000?result:JSON.stringify({truncated:true,excerpt:result.slice(0,14500)})
          size+=content.length+call.function.arguments.length
          if (size>96000) throw new Error('任务数据量达到上限，请缩小查询范围。')
          history.push({role:'tool',tool_call_id:call.id,content})
        }
        progress('正在分析执行结果')
      }
    } catch (error) {
      state.state=signal.aborted?'cancelled':'failed'
      progress(signal.aborted?'任务已停止':'任务未完成')
      throw error
    } finally {delete state.confirmation}
  }
}
