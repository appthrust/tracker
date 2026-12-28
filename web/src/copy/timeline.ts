// `/projects/timeline` wording: the list/timeline switch, the scale and period
// controls, what a row says about its dates, and the legend.
import { defineDashboardMessages } from '@appthrust/platform-dashboard-i18n'

export const timelineMessages = defineDashboardMessages({
  'tracker.timeline.views': { defaultMessage: 'Project layouts', translations: { ja: 'プロジェクトの表示方法' } },
  'tracker.timeline.scale': { defaultMessage: 'Timeline scale', translations: { ja: 'タイムラインの単位' } },
  'tracker.timeline.week': { defaultMessage: 'Weeks', translations: { ja: '週' } },
  'tracker.timeline.month': { defaultMessage: 'Months', translations: { ja: '月' } },
  'tracker.timeline.quarter': { defaultMessage: 'Quarters', translations: { ja: '四半期' } },
  'tracker.timeline.quarterLabel': { defaultMessage: 'Q{quarter}', translations: { ja: 'Q{quarter}' } },
  'tracker.timeline.previous': { defaultMessage: 'Earlier dates', translations: { ja: '前の期間' } },
  'tracker.timeline.next': { defaultMessage: 'Later dates', translations: { ja: '次の期間' } },
  'tracker.timeline.startOnly': { defaultMessage: 'Starts {date}, no target date', translations: { ja: '{date} 開始・目標日は未設定' } },
  'tracker.timeline.targetOnly': { defaultMessage: 'Target {date}, no start date', translations: { ja: '目標 {date}・開始日は未設定' } },
  'tracker.timeline.undated': { defaultMessage: 'No start or target date', translations: { ja: '開始日・目標日は未設定' } },
  'tracker.timeline.targetPassed': { defaultMessage: 'Target passed', translations: { ja: '目標日を過ぎています' } },
  'tracker.timeline.jump': { defaultMessage: 'Go to {date} for {name}', translations: { ja: '{name} の {date} へ移動' } },
  'tracker.timeline.milestone': { defaultMessage: 'Milestone {name}, {date}', translations: { ja: 'マイルストーン {name}、{date}' } },
  'tracker.timeline.markersFailed': {
    defaultMessage: 'Couldn’t refresh the milestones. Some may be missing or out of date.',
    translations: { ja: 'マイルストーンを更新できませんでした。表示されていないか、古い可能性があります。' },
  },
  'tracker.timeline.unscheduled': { defaultMessage: 'Not scheduled ({count})', translations: { ja: '日程が未設定（{count}）' } },
  'tracker.timeline.unscheduledLead': {
    defaultMessage: 'Give a project a start date, a target date or a dated milestone to place it on the timeline.',
    translations: { ja: '開始日、目標日、日付のあるマイルストーンのどれかを設定すると、タイムラインに表示されます。' },
  },
  'tracker.timeline.legendRange': { defaultMessage: 'Start to target', translations: { ja: '開始日から目標日まで' } },
  'tracker.timeline.legendPoint': { defaultMessage: 'Only one date set', translations: { ja: '片方の日付だけ設定' } },
  'tracker.timeline.legendToday': { defaultMessage: 'Today, {date}', translations: { ja: '今日（{date}）' } },
})
