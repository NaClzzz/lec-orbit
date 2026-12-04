import type { AuthState, DocRecentItem, ThemePreference } from '@shared/ipc';
import { getOrbitClient } from '@/services/orbitClient';
import { useOrbitStore, type OrbitNavTab } from '@/stores/useOrbitStore';

interface OrbitCommand {
  /** 稳定的命令标识与供搜索、读屏展示的名称。 */
  id: string;
  label: string;
  keywords?: string[];
  run: () => void | Promise<void>;
}

const pages: readonly [OrbitNavTab, string, 'public' | 'member' | 'captain'][] = [
  ['punch-today', '今日专注', 'public'], ['schedule', '日程课表', 'public'],
  ['punch-growth', '成长记录', 'member'], ['punch-cards', '卡牌工坊', 'member'],
  ['punch-studio', '工作室', 'member'], ['blogs', '成员博客', 'member'],
  ['doc', '团队文档', 'member'], ['hub', '工坊', 'public'], ['inbox', '通知中心', 'public'],
  ['products', '应用导航', 'public'], ['settings', '设置', 'public'], ['captain-admin', '队长管理', 'captain'],
];

const themes: readonly [ThemePreference, string][] = [
  ['light', '切换为浅色'], ['dark', '切换为深色'], ['system', '主题跟随系统'],
];

/** 同一次渲染使用当前身份筛选导航和访问记录；执行时沿用工作台已有的 IPC 与配置入口。 */
export function getOrbitCommands(auth: AuthState, recents: DocRecentItem[], collapsed: boolean, toggleSidebar: () => void):
    { label: string; items: OrbitCommand[] }[] {
  const state = useOrbitStore.getState();
  return [
    { label: '页面导航', items: pages
      .filter(([, , access]) => access === 'public' || (auth.authenticated && (access === 'member' || auth.isAdmin)))
      .map(([tab, label]) => ({ id: tab, label, run: () => state.setActiveTab(tab) })) },
    { label: '最近文档', items: auth.authenticated ? recents.map(({ url, title }) => ({
      id: `recent:${url}`, label: title || url, keywords: [url],
      run: () => {
        state.setActiveTab('doc');
        return getOrbitClient().doc.navigate(url);
      },
    })) : [] },
    { label: '快捷动作', items: [
      ...themes.map(([theme, label]) => ({ id: `theme:${theme}`, label, run: () => state.updateConfig({ theme }) })),
      { id: 'sidebar', label: collapsed ? '展开侧边栏' : '收起侧边栏', run: toggleSidebar },
      { id: 'open-settings', label: '打开设置', run: () => state.setActiveTab('settings') },
      ...(!auth.authenticated ? [{ id: 'login', label: '登录 LecSSO', run: () => state.setLoginModalOpen(true) }] : []),
    ] },
  ];
}
