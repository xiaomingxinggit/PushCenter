import { reportTitles } from '../../center/attachments.ts'
import type { Draft, PushModule } from '../../center/catalog.ts'
import { periods, titles } from '../../center/common.ts'
import { PddProvider, usePddReport } from './session.tsx'
import { pddDocument } from './PddMessage.tsx'
import { PddWorkspace } from './Workspace.tsx'

export const pdd:PushModule={
  id:'pdd',
  name:'拼多多',
  Provider:PddProvider,
  Workspace:PddWorkspace,
  templates:periods.map(period=>({
    id:'pdd-'+period,name:reportTitles.pdd+titles[period],dateLabel:'报告日期',scope:'pdd' as const,period,
    useDraft(date:string):Draft {
      const {report,previous}=usePddReport(date,period)
      return report.status==='ready' ? pddDocument(report.batch,period,previous) : report
    },
  })),
}
