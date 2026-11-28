/**
 * 队长管理中枢（仅工作室现任队长可见）：
 * - 一级视图：平铺展开全部管理模块卡片与快捷后台入口；
 * - 二级视图：点击任一内置管理模块后，切换为「左侧纵向二级导航栏 + 右侧独立工作区」双栏布局，支持随时切模块或返回总览。
 */
import { useEffect, useState, type CSSProperties, type JSX, type ReactNode } from 'react';
import { Empty, Tag } from '@lec-space/liquidglass';
import { Bell, ExternalLink } from '@lec-space/icons';
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarClock,
  Gamepad2,
  KeyRound,
  Mail,
  Rocket,
  ShieldCheck,
  SlidersHorizontal,
  Wifi,
} from 'lucide-react';
import { getOrbitEndpoints } from '@shared/env';
import { hasStudioRole } from '@shared/studioRole';
import { getOrbitClient } from '@/services/orbitClient';
import { orbitServerApi, type OrbitMailServiceStatus } from '@/services/orbitServerApi';
import {
  useOrbitStore,
  type CaptainAdminSection,
  type OrbitNavTab,
} from '@/stores/useOrbitStore';
import { DutyScheduleCard } from '@/pages/settings/DutyScheduleCard';
import { WifiFingerprintCard } from '@/pages/settings/WifiFingerprintCard';
import { MailAdminPanel } from './MailAdminPanel';
import styles from './CaptainAdmin.module.css';

interface AdminModuleEntry {
  id: CaptainAdminSection;
  title: string;
  navLabel: string;
  subtitle: string;
  description: string;
  accent: string;
  icon: ReactNode;
  navIcon: ReactNode;
  badgeText?: string;
  badgeTone?: 'info' | 'success' | 'warning' | 'danger' | 'neutral';
  metaText: string;
  disabled?: boolean;
}

interface AdminShortcutItem {
  id: string;
  title: string;
  desc: string;
  icon: ReactNode;
  inAppTab?: OrbitNavTab;
  externalUrl?: string;
}

export function CaptainAdminPage(): JSX.Element {
  const auth = useOrbitStore((s) => s.auth);
  const section = useOrbitStore((s) => s.captainAdminSection);
  const setSection = useOrbitStore((s) => s.setCaptainAdminSection);
  const setActiveTab = useOrbitStore((s) => s.setActiveTab);

  const [mailStatus, setMailStatus] = useState<OrbitMailServiceStatus | null>(null);
  const [mailImmersive, setMailImmersive] = useState(false);

  // 离开邮件工作区时自动退出沉浸态
  useEffect(() => {
    if (section !== 'mail') {
      setMailImmersive(false);
    }
  }, [section]);

  const endpoints = getOrbitEndpoints();
  const canManageDuty = Boolean(
    auth.authenticated &&
      auth.isStudioMember &&
      auth.profile &&
      hasStudioRole(auth.profile.organizationRoles, endpoints.ssoOrganizationId, [
        'captain',
        'lec-captain',
      ]),
  );

  useEffect(() => {
    if (!auth.authenticated || !auth.isAdmin) return;
    let active = true;
    orbitServerApi
      .getMailStatus()
      .then((data) => {
        if (active) setMailStatus(data);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [auth.authenticated, auth.isAdmin, section]);

  if (!auth.authenticated || !auth.isAdmin) {
    return (
      <div className={styles.page}>
        <Empty
          title="仅工作室现任队长可访问"
          description="「队长管理」聚合了招新发信、考勤环境指纹与值日排班等高权限行政入口，普通成员与往届队长角色不包含该权限。"
        />
      </div>
    );
  }

  const modules: AdminModuleEntry[] = [
    {
      id: 'mail',
      title: '招新发信与邮件中心',
      navLabel: '招新发信',
      subtitle: '阿里云 DirectMail · 模板预览 · 批量队列',
      description:
        '向新生发送正式 Offer 函、笔面试通知与阶段结果；支持表格粘贴批量入队、幂等防重发、实时预览与死信重投。',
      accent: '#2563eb',
      icon: <Mail size={20} />,
      navIcon: <Mail size={16} />,
      badgeText: mailStatus
        ? mailStatus.provider === 'dry-run'
          ? '预演模式'
          : '已连通'
        : '新上线',
      badgeTone: mailStatus
        ? mailStatus.provider === 'dry-run'
          ? 'warning'
          : 'success'
        : 'info',
      metaText: mailStatus
        ? `24h 已发 ${mailStatus.sentLast24Hours} 封 · 排队 ${mailStatus.counts.pending} · 死信 ${mailStatus.counts.dead}`
        : '支持 Offer / 面试 / 结果 / 通知 4 套官方模板',
    },
    {
      id: 'wifi',
      title: '工作室环境指纹',
      navLabel: '环境指纹',
      subtitle: 'Wi-Fi BSSID 锚点 · 上下卡现场校验',
      description:
        '在工作室多点采集周边固定 AP 信号锚点，配置最少命中数量与 RSSI 信号门限，确保成员打卡在岗真实性。',
      accent: '#0891b2',
      icon: <Wifi size={20} />,
      navIcon: <Wifi size={16} />,
      badgeText: '考勤风控',
      badgeTone: 'info',
      metaText: '多点采样合并 · 自动过滤手机热点',
    },
    {
      id: 'duty',
      title: '值日排班管理',
      navLabel: '值日排班',
      subtitle: '每周轮换小组 · 乐观锁防冲突',
      description:
        '配置工作室每周值日生分组与轮换顺序，自动按周一循环生效并同步到全员桌面工作台。',
      accent: '#7c3aed',
      icon: <CalendarClock size={20} />,
      navIcon: <CalendarClock size={16} />,
      badgeText: canManageDuty ? '可编辑' : '仅 captain 角色',
      badgeTone: canManageDuty ? 'success' : 'neutral',
      metaText: '按行分组 · 支持多设备并发版本核对',
    },
  ];

  const shortcuts: AdminShortcutItem[] = [
    {
      id: 'announcements',
      title: '团队公告发布与回执',
      desc: '前往通知中心发布置顶公告、查看未读成员与一键提醒',
      icon: <Bell size={16} />,
      inAppTab: 'inbox',
    },
    {
      id: 'hub-review',
      title: '工坊应用审核队列',
      desc: '审核成员提交的小程序与小游戏构建包及云函数源码',
      icon: <Gamepad2 size={16} />,
      inAppTab: 'hub',
    },
    {
      id: 'punch-admin',
      title: 'LecPunch 考勤管理后台',
      desc: '在浏览器打开考勤考核明细与历史记录管理页',
      icon: <SlidersHorizontal size={16} />,
      externalUrl: `${endpoints.punchWebUrl}/admin`,
    },
    {
      id: 'sso-admin',
      title: 'LecSSO 身份控制台',
      desc: '管理工作室成员、招新转正与角色分配',
      icon: <KeyRound size={16} />,
      externalUrl: 'https://sso-admin.lecspace.top',
    },
    {
      id: 'devtron',
      title: 'Devtron 发布平台',
      desc: '查看校园 K3s 构建流水线、健康检查与版本回滚',
      icon: <Rocket size={16} />,
      externalUrl: 'https://devtron.lecspace.top/dashboard/',
    },
  ];

  // ── 二级导航工作区：左侧纵向二级侧栏 + 右侧主内容区（模板画板编辑态自动进入全宽沉浸模式） ──
  if (section !== null) {
    const activeMeta = modules.find((m) => m.id === section);
    const hideChromeForImmersive = section === 'mail' && mailImmersive;
    return (
      <div
        className={`${styles.splitShell} ${hideChromeForImmersive ? styles.splitShellImmersive : ''}`}
      >
        {!hideChromeForImmersive && (
          <aside className={styles.subSidebar} aria-label="队长管理二级导航">
            <button
              type="button"
              className={styles.subBackBtn}
              onClick={() => setSection(null)}
            >
              <ArrowLeft size={14} />
              <span>全部管理</span>
            </button>

            <div className={styles.subGroup}>
              <div className={styles.subGroupTitle}>管理工作区</div>
              {modules.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`${styles.subNavItem} ${section === item.id ? styles.subNavItemActive : ''}`}
                  onClick={() => setSection(item.id)}
                >
                  <span className={styles.subNavItemIcon}>{item.navIcon}</span>
                  <span className={styles.subNavItemLabel}>{item.navLabel}</span>
                </button>
              ))}
            </div>

            <div className={styles.subNavDividerLine} />

            <div className={styles.subGroup}>
              <div className={styles.subGroupTitle}>快捷入口</div>
              {shortcuts.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={styles.subNavItem}
                  onClick={() => {
                    if (item.inAppTab) {
                      setActiveTab(item.inAppTab);
                    } else if (item.externalUrl) {
                      void getOrbitClient().system.openExternal(item.externalUrl);
                    }
                  }}
                >
                  <span className={styles.subNavItemIcon}>{item.icon}</span>
                  <span className={styles.subNavItemLabel}>{item.title}</span>
                  {item.externalUrl && <ExternalLink size={12} className={styles.hubArrow} />}
                </button>
              ))}
            </div>
          </aside>
        )}

        <div
          className={`${styles.subContent} ${hideChromeForImmersive ? styles.subContentImmersive : ''}`}
        >
          {/* 邮件中心自管理单行紧凑顶栏，避免多层标题套娃浪费垂直空间 */}
          {activeMeta && section !== 'mail' && (
            <header className={styles.subContentHeader}>
              <div>
                <h1 className={styles.subContentTitle}>{activeMeta.title}</h1>
                <p className={styles.subContentDesc}>{activeMeta.description}</p>
              </div>
              <Tag tone="warning" icon={<ShieldCheck size={13} />}>
                队长管理
              </Tag>
            </header>
          )}

          {section === 'mail' && <MailAdminPanel onImmersiveChange={setMailImmersive} />}
          {section === 'wifi' && <WifiFingerprintCard />}
          {section === 'duty' &&
            (canManageDuty && auth.profile ? (
              <DutyScheduleCard key={auth.profile.subject} />
            ) : (
              <Empty
                title="当前账号未授予 captain 排班角色"
                description="值日排班接口要求组织角色为 captain 或 lec-captain。"
              />
            ))}
        </div>
      </div>
    );
  }

  // ── 一级平铺入口总览 ──
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <div className={styles.headingRow}>
            <h1 className={styles.heading}>队长管理</h1>
            <Tag tone="warning" icon={<ShieldCheck size={13} />}>
              现任队长专属
            </Tag>
          </div>
          <p className={styles.subheading}>
            聚合工作室招新发信、考勤现场风控、值日排班与常用管理入口，点击卡片进入对应二级工作区
          </p>
        </div>
      </header>

      <section className={styles.section} aria-label="核心管理模块">
        <div className={styles.sectionHead}>
          <h2 className={styles.sectionTitle}>内置管理工作区</h2>
          <span className={styles.sectionCaption}>点击卡片展开对应二级导航</span>
        </div>

        <div className={styles.hubGrid}>
          {modules.map((item) => (
            <div
              key={item.id}
              role="button"
              tabIndex={0}
              className={styles.hubCard}
              style={{ '--card-accent': item.accent } as CSSProperties}
              onClick={() => setSection(item.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSection(item.id);
                }
              }}
            >
              <div className={styles.hubCardTop}>
                <span className={styles.iconTile}>{item.icon}</span>
                <div className={styles.hubCardTitleWrap}>
                  <div className={styles.hubCardTitleRow}>
                    <h3 className={styles.hubCardTitle}>{item.title}</h3>
                    {item.badgeText && (
                      <Tag tone={item.badgeTone ?? 'info'}>{item.badgeText}</Tag>
                    )}
                  </div>
                  <span className={styles.hubCardSub}>{item.subtitle}</span>
                </div>
                <ArrowUpRight size={16} className={styles.hubArrow} aria-hidden="true" />
              </div>

              <p className={styles.hubCardDesc}>{item.description}</p>

              <div className={styles.hubCardMeta}>
                <span>{item.metaText}</span>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className={styles.section} aria-label="其他管理入口">
        <div className={styles.sectionHead}>
          <h2 className={styles.sectionTitle}>其他管理快捷入口</h2>
          <span className={styles.sectionCaption}>快速跳转应用内模块或外部控制台</span>
        </div>

        <div className={styles.shortcutGrid}>
          {shortcuts.map((item) => (
            <button
              key={item.id}
              type="button"
              className={styles.shortcutCard}
              onClick={() => {
                if (item.inAppTab) {
                  setActiveTab(item.inAppTab);
                } else if (item.externalUrl) {
                  void getOrbitClient().system.openExternal(item.externalUrl);
                }
              }}
            >
              <span className={styles.shortcutIcon}>{item.icon}</span>
              <div className={styles.shortcutInfo}>
                <span className={styles.shortcutTitle}>{item.title}</span>
                <span className={styles.shortcutDesc}>{item.desc}</span>
              </div>
              {item.externalUrl ? (
                <ExternalLink size={14} className={styles.hubArrow} />
              ) : (
                <ArrowUpRight size={14} className={styles.hubArrow} />
              )}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
