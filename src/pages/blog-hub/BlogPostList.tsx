import { useEffect, useState, type JSX } from 'react';
import { Avatar } from '@lec-space/ui/avatar';
import { Button } from '@lec-space/ui/plain-button';
import { Card } from '@lec-space/ui/plain-card';
import { Empty } from '@lec-space/ui/empty';
import { Callout } from '@lec-space/ui/callout';
import { Pagination } from '@lec-space/ui/pagination';
import { Skeleton } from '@lec-space/ui/skeleton';
import { Tag } from '@lec-space/ui/tag';
import { ArrowRight, BookOpen, RefreshCw } from '@lec-space/icons';
import { parseBlogUrl } from '@shared/blogUrl';
import { blogApi, type BlogPageResult, type BlogPostItem } from '@/services/blogApi';
import styles from './BlogHub.module.css';

const PAGE_SIZE = 10;

/** 传入作者时分页读取其文章，省略时展示全员最近动态。 */
interface BlogPostListProps {
  authorId?: string;
  onRead: (userId: string, url: string) => void;
}

export function BlogPostList({ authorId, onRead }: BlogPostListProps): JSX.Element {
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<BlogPageResult<BlogPostItem> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const request = authorId
      ? blogApi.listAuthorPosts(authorId, page, PAGE_SIZE, controller.signal)
      : blogApi.listRecentPosts(page, PAGE_SIZE, controller.signal);

    void request
      .then((data) => {
        if (!controller.signal.aborted) setResult(data);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setError(error instanceof Error ? error.message : '无法读取博客文章');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [authorId, page, retry]);

  const resolveBlogPostList = () => {
    if (loading) {
      return <Card className={styles.postSkeleton} aria-label="正在加载文章">
        <Skeleton width="45%" />
        <Skeleton width="70%" />
        <Skeleton width="55%" />
      </Card>;
    }
    if (error) {
      return <div className={styles.inlineStatus}>
        <Callout tone="danger">{error}</Callout>
        <Button variant="secondary" size="sm" onClick={() => setRetry((count) => count + 1)}>重试</Button>
      </div>;
    }
    if (!result?.items.length) {
      return <Empty
        icon={<BookOpen size={26} />}
        title={authorId ? '这位成员暂无文章' : '暂无博客动态'}
        description="工作室托管博客发布的文章和通过 RSS / Atom 同步的外部博客文章都会显示在这里。"
      />;
    }
    return result.items.map((item) => {
      const author = item.displayName || item.username || item.blogTitle || item.userId;
      const url = parseBlogUrl(item.postUrl);
      return (
        <Card key={item.id} padding="sm" className={styles.postCard}>
          {!authorId && (
            <div className={styles.postMeta}>
              <Avatar src={item.avatarUrl || undefined} alt={author} fallback={author.slice(0, 1)} size="sm" />
              <span className={styles.authorName} title={item.blogTitle || author}>{author}{item.blogTitle && item.blogTitle !== author ? ` · ${item.blogTitle}` : ''}</span>
            </div>
          )}
          <h3>{item.title}</h3>
          {item.summary && <p className={styles.postSummary}>{item.summary}</p>}
          <div className={styles.postActions}>
            <Tag tone="neutral">{item.sourceType === 'NATIVE' ? '站内' : 'RSS / Atom'}</Tag>
            <time dateTime={item.publishedAt}>{new Date(item.publishedAt).toLocaleDateString('zh-CN')}</time>
            <Button
              size="sm"
              variant="secondary"
              icon={<ArrowRight size={14} />}
              aria-label={`阅读原文《${item.title}》`}
              disabled={!url}
              onClick={() => url && onRead(item.userId, url.href)}
            >
              阅读原文
            </Button>
          </div>
        </Card>
      );
    });
  };
  return (
    <div className={styles.postList} aria-busy={loading}>
      {!authorId && (
        <div className={styles.feedHeader}>
          <span aria-live="polite">{result ? `共 ${result.total} 篇文章` : '最新动态'}</span>
          <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} disabled={loading}
            onClick={() => { setPage(1); setRetry((count) => count + 1); }}>
            刷新
          </Button>
        </div>
      )}
      {resolveBlogPostList()}
      {result && result.total > PAGE_SIZE && (
        <div className={styles.pagination}>
          <Pagination
            aria-label="博客文章分页"
            size={authorId ? 'sm' : 'md'}
            total={result.total}
            page={page}
            pageSize={PAGE_SIZE}
            onPageChange={setPage}
            disabled={loading}
          />
        </div>
      )}
    </div>
  );
}
