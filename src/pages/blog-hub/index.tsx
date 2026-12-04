import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type JSX } from 'react';
import { Avatar } from '@lec-space/ui/avatar';
import { Button } from '@lec-space/ui/plain-button';
import { OrbitAlertDialog } from '@/components/ui/OrbitAlertDialog';
import { Drawer, DrawerBackdrop, DrawerContent, DrawerHeader, DrawerTitle, DrawerClose } from '@lec-space/ui/drawer';
import { Empty } from '@lec-space/ui/empty';
import { Card } from '@lec-space/ui/plain-card';
import { Callout } from '@lec-space/ui/callout';
import { OrbitSearchField, OrbitPopover } from '@/components/ui';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Skeleton } from '@lec-space/ui/skeleton';
import { GlassToolbar, GlassToolbarSection, GlassToolbarButton } from '@lec-space/ui/toolbar';
import { ArrowLeft, ArrowRight, BookOpen, Copy, ExternalLink, House, Pencil, Plus, RefreshCw, RotateCcw, Trash2, Users } from '@lec-space/icons';
import { Rss } from 'lucide-react';
import { parseBlogUrl, resolveBlogWriteUrl } from '@shared/blogUrl';
import { BlogSiteLogo } from '@/components/BlogSiteLogo';
import { blogApi, hasBlogDevCaptain, hasBlogDevIdentity, type MemberBlogItem } from '@/services/blogApi';
import { getOrbitClient, isDesktopRuntime } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { BlogPostList } from './BlogPostList';
import { HiddenBlogsDialog } from './HiddenBlogsDialog';
import { MyBlogDialog } from './MyBlogDialog';
import { PopoverContent, PopoverTrigger } from '@lec-space/ui/plain-popover';
import { GlassButtonGroup } from '@lec-space/ui/button-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@lec-space/ui/tooltip';
import styles from './BlogHub.module.css';

/** 博客浏览操作共用上方提示，以免提示浮到原生阅读视口下面。 */
function BrowserAction({ label, children, disabled, onClick }: {
  /** 同时用于按钮读屏名称和悬停提示。 */
  label: string;
  children: ReactNode;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={<GlassToolbarButton iconOnly aria-label={label} disabled={disabled} onClick={onClick} />}>
        {children}
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

function memberName(member: MemberBlogItem): string {
  return member.displayName || member.username || member.blogTitle || member.userId;
}

function viewError(error: unknown): void {
  notifyToast({ tone: 'error', title: '无法操作博客视图', description: error instanceof Error ? error.message : undefined });
}

export function BlogHubPage(): JSX.Element {
  const auth = useOrbitStore((state) => state.auth);
  const memberBlogs = useOrbitStore((state) => state.memberBlogs);
  const myBlog = useOrbitStore((state) => state.myBlog);
  const blogPublicConfig = useOrbitStore((state) => state.blogPublicConfig);
  const blogState = useOrbitStore((state) => state.blogState);
  const blogsLoading = useOrbitStore((state) => state.blogsLoading);
  const blogsError = useOrbitStore((state) => state.blogsError);
  const selectedBlogUserId = useOrbitStore((state) => state.selectedBlogUserId);
  const pendingBlogUrl = useOrbitStore((state) => state.pendingBlogUrl);
  const refreshMemberBlogs = useOrbitStore((state) => state.refreshMemberBlogs);
  const refreshBlogPublicConfig = useOrbitStore((state) => state.refreshBlogPublicConfig);
  const setBlogState = useOrbitStore((state) => state.setBlogState);
  const setMyBlog = useOrbitStore((state) => state.setMyBlog);
  const openBlogTarget = useOrbitStore((state) => state.openBlogTarget);
  const consumeBlogUrl = useOrbitStore((state) => state.consumeBlogUrl);
  const clearBlogTarget = useOrbitStore((state) => state.clearBlogTarget);
  const setLoginModalOpen = useOrbitStore((state) => state.setLoginModalOpen);
  const setActiveTab = useOrbitStore((state) => state.setActiveTab);

  const [mode, setMode] = useState<'browse' | 'recent'>('browse');
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const [tagFilterOpen, setTagFilterOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [hiddenManageOpen, setHiddenManageOpen] = useState(false);
  const [postsAuthor, setPostsAuthor] = useState<MemberBlogItem | null>(null);
  const [hideTarget, setHideTarget] = useState<MemberBlogItem | null>(null);
  const [hideError, setHideError] = useState<string | null>(null);

  const hostRef = useRef<HTMLDivElement>(null);
  const desktop = isDesktopRuntime();
  const canAccess = auth.authenticated || hasBlogDevIdentity();
  const canHide = auth.isAdmin || (!auth.authenticated && hasBlogDevCaptain());
  const canEmbed = desktop && canAccess && mode === 'browse' && selectedBlogUserId !== null;
  const orbit = getOrbitClient();


  useEffect(() => {
    if (!canAccess) return;
    void refreshMemberBlogs();
    void refreshBlogPublicConfig();
  }, [canAccess, auth.profile?.subject, refreshMemberBlogs, refreshBlogPublicConfig]);

  useEffect(() => {
    if (pendingBlogUrl) setMode('browse');
  }, [pendingBlogUrl]);

  // 进入博客页且尚未选中成员时，默认打开第一位已绑定博客的成员，避免大片空白占位
  useEffect(() => {
    if (canAccess && mode === 'browse' && !selectedBlogUserId && !pendingBlogUrl && memberBlogs.length > 0) {
      const first = memberBlogs[0]!;
      openBlogTarget(first.userId, first.blogUrl);
    }
  }, [canAccess, mode, selectedBlogUserId, pendingBlogUrl, memberBlogs, openBlogTarget]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!canEmbed || !host) return;

    const measure = () => {
      const rect = host.getBoundingClientRect();
      return {
        x: Math.max(0, Math.round(rect.left)),
        y: Math.max(0, Math.round(rect.top)),
        width: Math.max(0, Math.round(rect.width)),
        height: Math.max(0, Math.round(rect.height)),
      };
    };
    const savedTarget = consumeBlogUrl();
    void orbit.blog.activate(measure(), savedTarget ?? undefined).catch(viewError);
    const syncBounds = () => { void orbit.blog.setBounds(measure()).catch(viewError); };
    const observer = new ResizeObserver(syncBounds);
    observer.observe(host);
    window.addEventListener('resize', syncBounds);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', syncBounds);
      void orbit.blog.deactivate().catch(viewError);
    };
  }, [canEmbed, consumeBlogUrl, orbit]);

  useLayoutEffect(() => {
    if (!canAccess || mode !== 'browse' || !pendingBlogUrl) return;
    const target = consumeBlogUrl();
    if (!target) return;
    if (canEmbed) {
      void orbit.blog.navigate(target).catch(viewError);
    } else if (!desktop) {
      setBlogState({ ...useOrbitStore.getState().blogState, url: target });
    }
  }, [canAccess, canEmbed, consumeBlogUrl, desktop, mode, orbit, pendingBlogUrl, setBlogState]);

  const selected = memberBlogs.find((member) => member.userId === selectedBlogUserId);
  const current = parseBlogUrl(pendingBlogUrl || blogState.url || selected?.blogUrl);
  const tags = Array.from(new Set(memberBlogs.flatMap((member) => member.tags))).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const term = query.trim().toLocaleLowerCase();
  const visibleMembers = memberBlogs.filter((member) =>
    (!tag || member.tags.includes(tag)) &&
    (!term || [member.displayName, member.username, member.blogTitle, member.bio].some((value) => value.toLocaleLowerCase().includes(term))),
  );
  const ownBlogPresent = Boolean(myBlog || memberBlogs.some((member) => member.userId === auth.profile?.subject));
  const ownHosted = myBlog?.blogMode === 'HOSTED' && myBlog.status !== 'HIDDEN';
  const writeUrl = ownHosted ? resolveBlogWriteUrl(blogPublicConfig?.publicUrl, myBlog.blogUrl) : null;

  function readPost(userId: string, url: string): void {
    setPostsAuthor(null);
    setMode('browse');
    openBlogTarget(userId, url);
  }

  async function copyUrl(): Promise<void> {
    if (!current) return;
    try {
      await orbit.system.copyText(current.href);
      notifyToast({ tone: 'success', title: '已复制博客链接' });
    } catch (error) {
      viewError(error);
    }
  }

  function openExternal(): void {
    if (!current) return;
    const action = desktop ? orbit.blog.openExternal() : orbit.system.openExternal(current.href);
    void action.catch(viewError);
  }

  async function hideBlog(): Promise<void> {
    if (!hideTarget) return;
    setHideError(null);
    try {
      await blogApi.adminHideBlog(hideTarget.userId);
      clearBlogTarget(hideTarget.userId);
      if (myBlog?.userId === hideTarget.userId) setMyBlog({ ...myBlog, status: 'HIDDEN' });
      notifyToast({ tone: 'success', title: '博客已下架' });
      setHideTarget(null);
      void refreshMemberBlogs();
    } catch (error) {
      setHideError(error instanceof Error ? error.message : '下架博客失败');
      throw error;
    }
  }

  return (
    <section className={styles.page} aria-labelledby="blog-hub-title">
      {orbit.platform === 'darwin' && <div className={`${styles.dragStrip} orbit-drag`} aria-hidden="true" />}
      <header className={`${styles.header} orbit-no-drag`}>
        <div className={styles.headerLeft}>
          <h1 id="blog-hub-title">工作室动态</h1>
          <SegmentedControl
            value="blogs"
            onValueChange={(value) => {
              if (value === 'studio') setActiveTab('punch-studio');
            }}
            options={[
              { value: 'studio', label: '动态与名录' },
              {
                value: 'blogs',
                label: memberBlogs.length > 0 ? `成员博客 (${memberBlogs.length})` : '成员博客',
              },
            ]}
          />
        </div>
        {canAccess && (
          <div className={styles.headerControls}>
            {canHide && (
              <Button variant="secondary" size="sm" icon={<RotateCcw size={14} />}
                onClick={() => setHiddenManageOpen(true)}>
                下架管理
              </Button>
            )}
            {writeUrl && (
              <Button variant="secondary" size="sm" icon={<ExternalLink size={14} />}
                onClick={() => void orbit.system.openExternal(writeUrl.href).catch(viewError)}>
                写文章
              </Button>
            )}
            <Button variant="primary" size="sm" icon={ownBlogPresent ? <Pencil size={15} /> : <Plus size={15} />}
              onClick={() => setConfigOpen(true)}>
              {ownBlogPresent ? '编辑我的博客' : '开通 / 绑定博客'}
            </Button>
          </div>
        )}
      </header>

      {!canAccess ? (
        <Card className={styles.centered}>
          <Empty icon={<Users size={30} />} title="登录后查看成员博客">
            <Button variant="primary" size="sm" onClick={() => setLoginModalOpen(true)}>使用 LecSSO 登录</Button>
          </Empty>
        </Card>
      ) : (
        <>
          {blogsError && (
            <div className={styles.inlineStatus}>
              <Callout tone="warning">{blogsError}</Callout>
              <Button variant="secondary" size="sm" onClick={() => void refreshMemberBlogs()}>重试</Button>
            </div>
          )}

          <div className={styles.splitWorkspace}>
            {/* 左侧紧凑成员与动态导览栏 */}
            <aside className={`${styles.sidebarPane} orbit-no-drag`} aria-label="成员博客导览">
              <OrbitSearchField
                aria-label="搜索成员或博客"
                value={query}
                onValueChange={setQuery}
                placeholder="搜成员 / 博客标题…"
                className={styles.sidebarSearch}
              />

              <button
                type="button"
                className={`${styles.sidebarNavBtn} ${mode === 'recent' ? styles.sidebarNavBtnActive : ''}`}
                onClick={() => setMode('recent')}
              >
                <Rss size={14} />
                <span>最新文章动态</span>
              </button>

              {tags.length > 0 && (
                <div className={styles.sidebarTagRow}>
                  <OrbitPopover avoidNativeView open={tagFilterOpen} onOpenChange={setTagFilterOpen}>
                    <PopoverTrigger render={<Button size="sm" className={styles.filterButton} />}
                      aria-label={tag ? `按技术标签筛选，当前标签 ${tag}` : '按技术标签筛选'}>
                      {tag ?? '全部标签'}
                    </PopoverTrigger>
                    <PopoverContent align="start" aria-label="技术标签">
                      <div className={styles.filterOptions}>
                        {[null, ...tags].map((value) => (
                          <Button key={value ?? ''} variant={tag === value ? 'primary' : 'secondary'} size="sm"
                            onClick={() => { setTag(value); setTagFilterOpen(false); }}>{value ?? '全部标签'}</Button>
                        ))}
                      </div>
                    </PopoverContent>
                  </OrbitPopover>
                </div>
              )}

              <div className={styles.sidebarSectionLabel}>
                <span>已开通成员</span>
                <span>{visibleMembers.length}</span>
              </div>

              <div className={styles.sidebarList} aria-busy={blogsLoading}>
                {blogsLoading && memberBlogs.length === 0 ? (
                  [0, 1, 2].map((item) => (
                    <div key={item} className={styles.sidebarRowSkeleton} aria-hidden="true">
                      <Skeleton shape="circle" width={30} height={30} />
                      <Skeleton width={110} />
                    </div>
                  ))
                ) : visibleMembers.length > 0 ? (
                  visibleMembers.map((member) => {
                    const isSelected = mode === 'browse' && member.userId === selectedBlogUserId;
                    const hostText = parseBlogUrl(member.blogUrl)?.host ?? member.blogUrl;
                    return (
                      <button
                        key={member.userId}
                        type="button"
                        className={`${styles.sidebarMemberRow} ${isSelected ? styles.sidebarMemberRowActive : ''}`}
                        aria-pressed={isSelected}
                        title={member.blogTitle || member.blogUrl}
                        onClick={() => readPost(member.userId, member.blogUrl)}
                      >
                        <span className={styles.avatarFrameSm} data-recent={member.hasRecentPost || undefined}>
                          <Avatar src={member.avatarUrl || undefined} alt={memberName(member)} fallback={(memberName(member)).slice(0, 1)} size="sm" shape="circle" />
                        </span>
                        <span className={styles.sidebarMemberMeta}>
                          <span className={styles.sidebarMemberName}>{memberName(member)}</span>
                          <span className={styles.sidebarMemberSub}>
                            {member.blogTitle || hostText}
                          </span>
                        </span>
                        <span className={styles.sidebarSiteLogo} aria-hidden="true">
                          <BlogSiteLogo blogUrl={member.blogUrl} size={14} />
                        </span>
                      </button>
                    );
                  })
                ) : (
                  <p className={styles.noMatches}>没有符合条件的成员</p>
                )}
              </div>
            </aside>

            {/* 右侧阅读视口 / 最新动态流 */}
            {mode === 'recent' ? (
              <div className={styles.recentPane}>
                <BlogPostList onRead={readPost} />
              </div>
            ) : (
              <div className={styles.browserPane}>
                {selectedBlogUserId && (
                  <div className={`${styles.toolbar} orbit-no-drag`} role="toolbar" aria-label="博客浏览工具栏">
                    <GlassButtonGroup size="sm" aria-label="页面导航">
                      <BrowserAction label="后退" disabled={!desktop || !blogState.canGoBack}
                        onClick={() => void orbit.blog.goBack().catch(viewError)}><ArrowLeft size={16} /></BrowserAction>
                      <BrowserAction label="前进" disabled={!desktop || !blogState.canGoForward}
                        onClick={() => void orbit.blog.goForward().catch(viewError)}><ArrowRight size={16} /></BrowserAction>
                      <BrowserAction label="刷新博客" disabled={!desktop || !current || blogState.loading}
                        onClick={() => void orbit.blog.reload().catch(viewError)}><RefreshCw size={16} /></BrowserAction>
                      <BrowserAction label="回到博客首页" disabled={!selected}
                        onClick={() => selected && readPost(selected.userId, selected.blogUrl)}><House size={16} /></BrowserAction>
                    </GlassButtonGroup>
                    <div className={styles.siteMeta}>
                      {selected && <BlogSiteLogo blogUrl={selected.blogUrl} size={16} />}
                      <div className={styles.siteLabels}>
                        <strong title={selected?.blogTitle || blogState.title}>
                          {selected?.blogTitle || (selected ? memberName(selected) : blogState.title || current?.hostname)}
                        </strong>
                        <span title={current?.href}>
                          {selected && selected.blogTitle ? `${memberName(selected)} · ` : ''}{current?.host}
                        </span>
                      </div>
                    </div>

                    <GlassToolbar size="sm" aria-label="分享链接">
                      <GlassToolbarSection>
                        <BrowserAction label="复制当前链接" disabled={!current} onClick={() => void copyUrl()}><Copy size={16} /></BrowserAction>
                        <BrowserAction label="在系统浏览器打开" disabled={!current} onClick={openExternal}><ExternalLink size={16} /></BrowserAction>
                      </GlassToolbarSection>
                    </GlassToolbar>
                    {selected && (selected.rssUrl || selected.latestPostAt || selected.blogMode === 'HOSTED') && (
                      <Button variant="secondary" size="sm" icon={<BookOpen size={15} />} onClick={() => setPostsAuthor(selected)}>Ta 的文章</Button>
                    )}
                    {canHide && selected && (
                      <BrowserAction label="下架该博客" onClick={() => { setHideError(null); setHideTarget(selected); }}><Trash2 size={16} /></BrowserAction>
                    )}
                  </div>
                )}
                <div ref={hostRef} className={styles.viewport} aria-label="博客阅读视口">
                  {!selectedBlogUserId && blogsLoading ? (
                    <Skeleton width="70%" aria-label="正在读取成员博客" />
                  ) : !selectedBlogUserId ? (
                    <Empty icon={<BookOpen size={30} />}
                      title={memberBlogs.length ? '选择一位成员开始浏览' : '还没有成员绑定博客'}
                      description={memberBlogs.length ? '点击左侧成员列表即可阅读博客。' : '点击右上角「开通 / 绑定博客」添加你的个人站点'} />
                  ) : blogState.overlayHidden && desktop ? (
                    <Empty title="浏览已暂停" description="关闭弹层即可回到原来的页面。" />
                  ) : !desktop ? (
                    <Empty icon={<ExternalLink size={25} />} title="在浏览器中阅读博客">
                      <Button size="sm" variant="secondary" icon={<ExternalLink size={15} />} disabled={!current}
                        onClick={openExternal}>打开博客</Button>
                    </Empty>
                  ) : blogState.loadError ? (
                    <Empty icon={<BookOpen size={26} />} title={blogState.loadError}>
                      <div className={styles.emptyActions}>
                        <Button size="sm" variant="secondary" icon={<RefreshCw size={15} />}
                          onClick={() => void orbit.blog.reload().catch(viewError)}>重试</Button>
                        <Button size="sm" variant="secondary" icon={<ExternalLink size={15} />}
                          disabled={!current} onClick={openExternal}>在浏览器打开</Button>
                      </div>
                    </Empty>
                  ) : !blogState.mounted && (
                    <Skeleton width="70%" aria-label="正在打开博客" />
                  )}
                </div>
              </div>
            )}
          </div>
        </>
      )}

      <MyBlogDialog open={configOpen && canAccess} onOpenChange={setConfigOpen} />
      <HiddenBlogsDialog open={hiddenManageOpen && canHide} onOpenChange={setHiddenManageOpen} />
      <Drawer open={Boolean(postsAuthor)} onOpenChange={(next) => { if (!next) setPostsAuthor(null); }} side="right">
        <DrawerBackdrop />
        <DrawerContent className={styles.postsDrawer}>
          <DrawerHeader>
            <DrawerTitle>{postsAuthor ? `${memberName(postsAuthor)}的文章` : '成员文章'}</DrawerTitle>
            <DrawerClose variant="icon" aria-label="关闭文章抽屉" />
          </DrawerHeader>
          {postsAuthor && <BlogPostList key={postsAuthor.userId} authorId={postsAuthor.userId} onRead={readPost} />}
        </DrawerContent>
      </Drawer>
      <OrbitAlertDialog open={Boolean(hideTarget)} onOpenChange={(next) => { if (!next) setHideTarget(null); }}
        title="下架成员博客" description={`下架后，${hideTarget?.blogTitle || (hideTarget && memberName(hideTarget)) || '该成员'}的博客和文章将从成员列表及最新动态中隐藏。`}
        confirmLabel="确认下架" error={hideError} onConfirm={hideBlog} />
    </section>
  );
}
