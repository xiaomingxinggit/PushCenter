export type AgentContext = {
  signal:AbortSignal
  message:string
  progress:(message:string)=>void
  checkpoint:()=>Promise<void>
  confirm:(title:string,detail:string)=>Promise<void>
}
export type AgentProperty = {type:'string'|'integer'|'boolean'|'number';description?:string;enum?:string[];minimum?:number;maximum?:number;maxLength?:number;minLength?:number}
export type AgentTool = {
  name:string;description:string;properties:Record<string,AgentProperty>;required:string[]
  run:(args:Record<string,unknown>,ctx:AgentContext)=>Promise<unknown>
}
