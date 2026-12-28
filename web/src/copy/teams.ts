// Team wording: the directory (`/teams`), a team's page and its dialogs. The
// words the issue controls share (`tracker.team.*`) live in ./common.
import { defineDashboardMessages } from '@appthrust/platform-dashboard-i18n'

export const teamMessages = defineDashboardMessages({
  'tracker.teams.lead': {
    defaultMessage: 'Take on work together, across projects. Anyone here can create or join a team; who can see issues stays the same.',
    translations: { ja: 'プロジェクトをまたいで、仕事をチームで受け持ちます。誰でも作成・参加でき、課題を見られる人は変わりません。' },
  },
  'tracker.teams.search': { defaultMessage: 'Search teams', translations: { ja: 'チームを検索' } },
  'tracker.teams.searchPlaceholder': { defaultMessage: 'Search by team name or description…', translations: { ja: 'チームの名前や説明で検索…' } },
  'tracker.teams.matches': { defaultMessage: 'Matching teams: {count}', translations: { ja: '該当するチーム {count} 件' } },
  'tracker.teams.noMatch': { defaultMessage: 'No team matches “{query}”.', translations: { ja: '「{query}」に該当するチームはありません。' } },
  'tracker.teams.active': { defaultMessage: 'Active teams', translations: { ja: '活動中のチーム' } },
  'tracker.teams.noActive': { defaultMessage: 'Every team is archived. Create a new one, or open an archived team to restore it.', translations: { ja: 'すべてのチームがアーカイブ済みです。新しく作成するか、アーカイブ済みのチームを開いて元に戻せます。' } },
  'tracker.teams.archived': { defaultMessage: 'Archived teams', translations: { ja: 'アーカイブ済みのチーム' } },
  'tracker.teams.archivedLead': { defaultMessage: 'They keep their members and issues, but take no new ones.', translations: { ja: 'メンバーと課題は残りますが、新しく増やすことはできません。' } },
  'tracker.teams.emptyTitle': { defaultMessage: 'No teams yet', translations: { ja: 'チームはまだありません' } },
  'tracker.teams.emptyBody': {
    defaultMessage: 'With a team, work has an owner even before one person picks it up.',
    translations: { ja: 'チームがあれば、担当者が決まる前の仕事も受け持てます。' },
  },
  'tracker.teams.memberCount': { defaultMessage: 'Members: {count}', translations: { ja: 'メンバー {count} 人' } },

  'tracker.teams.new': { defaultMessage: 'New team', translations: { ja: '新しいチーム' } },
  'tracker.teams.createLead': { defaultMessage: 'You join the team when you create it.', translations: { ja: '作成すると、あなたもメンバーになります。' } },
  'tracker.teams.createSubmit': { defaultMessage: 'Create team', translations: { ja: '作成' } },
  'tracker.teams.created': { defaultMessage: 'Created team “{name}”', translations: { ja: 'チーム「{name}」を作成しました' } },
  'tracker.teams.descriptionHint': { defaultMessage: 'What this team takes care of.', translations: { ja: 'このチームが受け持つこと。' } },
  'tracker.teams.nameTaken': { defaultMessage: 'Another team already has this name.', translations: { ja: '同じ名前のチームがすでにあります。' } },
  'tracker.teams.edit': { defaultMessage: 'Edit team', translations: { ja: 'チームを編集' } },

  'tracker.teams.joined': { defaultMessage: 'Joined', translations: { ja: '参加中' } },
  'tracker.teams.join': { defaultMessage: 'Join', translations: { ja: '参加' } },
  'tracker.teams.joinLabel': { defaultMessage: 'Join {name}', translations: { ja: '{name} に参加' } },
  'tracker.teams.joinedToast': { defaultMessage: 'You joined {name}', translations: { ja: '{name} に参加しました' } },
  'tracker.teams.leave': { defaultMessage: 'Leave', translations: { ja: '退出' } },
  'tracker.teams.leaveLabel': { defaultMessage: 'Leave {name}', translations: { ja: '{name} から退出' } },
  'tracker.teams.leftToast': { defaultMessage: 'You left {name}', translations: { ja: '{name} から退出しました' } },
  'tracker.teams.leaveArchivedTitle': { defaultMessage: 'Leave the archived team {name}?', translations: { ja: 'アーカイブ済みの {name} から退出しますか？' } },
  'tracker.teams.leaveArchivedBody': { defaultMessage: 'You can’t join again unless the team is restored.', translations: { ja: 'チームが元に戻されるまで、もう一度参加することはできません。' } },

  'tracker.teams.archive': { defaultMessage: 'Archive team', translations: { ja: 'アーカイブ' } },
  'tracker.teams.archiveTitle': { defaultMessage: 'Archive team “{name}”?', translations: { ja: 'チーム「{name}」をアーカイブしますか？' } },
  'tracker.teams.archiveBody': {
    defaultMessage: 'Its issues and members stay. No one can join it or give it new issues until it is restored.',
    translations: { ja: '課題とメンバーはそのまま残ります。元に戻すまで、参加や新しい課題の割り当てはできません。' },
  },
  'tracker.teams.archivedToast': { defaultMessage: 'Archived team “{name}”', translations: { ja: 'チーム「{name}」をアーカイブしました' } },
  'tracker.teams.restore': { defaultMessage: 'Restore team', translations: { ja: '元に戻す' } },
  'tracker.teams.restoredToast': { defaultMessage: 'Restored team “{name}”', translations: { ja: 'チーム「{name}」を元に戻しました' } },
  'tracker.teams.archivedTitle': { defaultMessage: 'This team is archived', translations: { ja: 'このチームはアーカイブ済みです' } },
  'tracker.teams.archivedBody': {
    defaultMessage: 'Its issues and members are kept, but it takes no new ones. The person who created it or an admin can restore it.',
    translations: { ja: '課題とメンバーは残っていますが、新しく増やすことはできません。作成者か管理者が元に戻せます。' },
  },

  'tracker.teams.missingTitle': { defaultMessage: 'Team not found', translations: { ja: 'チームが見つかりません' } },
  'tracker.teams.missingBody': { defaultMessage: 'Check the link, or find the team in the list.', translations: { ja: 'リンクを確かめるか、一覧からチームを探してください。' } },
  'tracker.teams.backToList': { defaultMessage: 'See all teams', translations: { ja: 'チーム一覧を見る' } },

  'tracker.teams.members': { defaultMessage: 'Members', translations: { ja: 'メンバー' } },
  'tracker.teams.membersEmpty': { defaultMessage: 'No one is in this team right now.', translations: { ja: '今、このチームには誰もいません。' } },
  'tracker.teams.creator': { defaultMessage: 'Team creator', translations: { ja: '作成者' } },
  'tracker.teams.showAllMembers': { defaultMessage: 'Show all {count} members', translations: { ja: '全 {count} 人を表示' } },
  'tracker.teams.showFewerMembers': { defaultMessage: 'Show fewer members', translations: { ja: '一部だけ表示' } },
  'tracker.teams.share': { defaultMessage: 'Share this team', translations: { ja: 'このチームを共有' } },
  'tracker.teams.shareBody': {
    defaultMessage: 'People who already use this workspace can open the link and join. The link gives no access by itself.',
    translations: { ja: 'このワークスペースを使っている人は、リンクを開いて参加できます。リンクだけで利用権限が増えることはありません。' },
  },

  'tracker.teams.browse': { defaultMessage: 'Browse this team’s issues', translations: { ja: 'このチームの課題を見る' } },
  'tracker.teams.unassigned': { defaultMessage: 'Not assigned yet', translations: { ja: '担当者が未定' } },
  'tracker.teams.unassignedLead': { defaultMessage: 'Open issues waiting for someone to take them, highest priority first.', translations: { ja: '引き受ける人を待っている課題を、優先度の高い順に表示します。' } },
  'tracker.teams.unassignedEmpty': { defaultMessage: 'Every open issue has an assignee.', translations: { ja: '未完了の課題には、すべて担当者がいます。' } },
  'tracker.teams.decisionsLead': { defaultMessage: 'This team’s issues with an open request.', translations: { ja: '未回答の依頼がある、このチームの課題です。' } },
  'tracker.teams.workEmptyTitle': { defaultMessage: 'This team has no open issues', translations: { ja: 'このチームに未完了の課題はありません' } },
  'tracker.teams.workEmptyBody': { defaultMessage: 'Create one here, or choose this team on an existing issue.', translations: { ja: 'ここで作成するか、既存の課題でこのチームを選んでください。' } },
})
