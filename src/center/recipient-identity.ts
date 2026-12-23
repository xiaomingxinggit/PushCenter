import type { Contact, StudioGroup } from '../runtime.ts'

// 任务按原身份引用收件人。更新部门、人数或群类型后，旧任务仍要手动解绑。
export const targetId=(p:Contact|StudioGroup)=>'nickname' in p ? [p.nickname,p.realName,p.role].join('|')
  : [p.name,p.organization].join('|').replaceAll('（','(').replaceAll('）',')')

// 选择和删除还要核对当前资料，避免对已变更的记录操作。
export const fingerprint=(p:Contact|StudioGroup)=>'nickname' in p ? [targetId(p),p.department].join('|')
  : [targetId(p),p.name,p.organization,p.members,p.confidential??true].join('|')
