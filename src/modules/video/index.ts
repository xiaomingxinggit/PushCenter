import { reportTitles } from '../../center/attachments.ts'
import type { Draft, PushModule } from '../../center/catalog.ts'
import { periods, titles } from '../../center/common.ts'
import { useVideoReport, VideoProvider } from './session.tsx'
import { videoDocument } from './VideoMessage.tsx'
import { VideoWorkspace } from './Workspace.tsx'

export const video: PushModule = {
  id:'video',
  name:'视频组',
  Provider:VideoProvider,
  Workspace:VideoWorkspace,
  templates:periods.map(period=>({
    id:'video-'+period, name:reportTitles.video+titles[period], dateLabel:'报告日期', scope:'video' as const, period,
    useDraft(date:string):Draft {
      const {report}=useVideoReport(date,period)
      return report.status==='ready' ? videoDocument(report.batch,period) : report
    },
  })),
}
