/**
 * LecDoc 内部桥接服务（等价迁移原 Go internal/docbridge/client.go）。
 */
import { BadGatewayException, Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';

export interface DocPageMeta {
  pageId: string;
  slugId: string;
  title: string;
  classification: string;
  creatorSsoSub: string;
  creatorName: string;
  requesterCanEdit: boolean;
  pageUrl: string;
}

import { z } from 'zod';

export interface EnsureMeetingDocInput {
  idempotencyKey: string;
  actorSsoSub: string;
  spaceKind?: 'internal' | 'external';
  folderPath: string[];
  title: string;
  summary?: { scheduledDate: string; timeRange?: string; location?: string; description?: string };
  members: Array<{ ssoSub: string; name: string; handle?: string }>;
  sectionPrompts?: string[];
}

const meetingDocSchema = z.object({
  pageId: z.string().min(1), slugId: z.string().min(1), spaceSlug: z.string().min(1),
  title: z.string(), pageUrl: z.string().min(1), created: z.boolean(), grantedCount: z.number().int(),
});
const updatedTitleSchema = meetingDocSchema.pick({ pageId: true, slugId: true, title: true })
  .extend({ updated: z.boolean() });

@Injectable()
export class DocBridgeService {
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  isConfigured(): boolean {
    return Boolean(this.cfg.lecDocInternalUrl && this.cfg.lecDocInternalToken);
  }

  private async postMeeting<T>(route: string, input: object, schema: z.ZodType<T>): Promise<T> {
    if (!this.isConfigured()) throw new BadGatewayException('LecDoc 内部桥接未配置');
    try {
      const response = await fetch(`${this.cfg.lecDocInternalUrl}/api/lec/pages/internal/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Orbit-Internal-Token': this.cfg.lecDocInternalToken },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      return schema.parse(result && typeof result === 'object' && 'data' in result ? result.data : result);
    } catch (error) {
      throw new BadGatewayException(`会议文档同步失败（${error instanceof Error ? error.message : '响应无效'}）`);
    }
  }

  ensureMeetingDoc(input: EnsureMeetingDocInput) {
    return this.postMeeting('orbit-ensure-meeting-doc', input, meetingDocSchema);
  }

  updateMeetingDocTitle(input: { pageId: string; title: string; actorSsoSub: string }) {
    return this.postMeeting('orbit-update-doc-title', input, updatedTitleSchema);
  }

  async resolvePageMeta(slugOrId: string, requesterSsoSub: string): Promise<DocPageMeta> {
    if (!this.isConfigured()) {
      throw new BadGatewayException('LecDoc 内部桥接未配置');
    }
    const resp = await fetch(`${this.cfg.lecDocInternalUrl}/api/lec/pages/internal/orbit-page-meta`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Orbit-Internal-Token': this.cfg.lecDocInternalToken,
      },
      body: JSON.stringify({
        pageKey: slugOrId.trim(),
        requesterSsoSub,
      }),
      signal: AbortSignal.timeout(10_000),
    }).catch((err: unknown) => {
      throw new BadGatewayException(
        `查询云文档信息失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    });

    const text = (await resp.text().catch(() => '')).slice(0, 4096);
    if (!resp.ok) {
      throw new BadGatewayException(`查询云文档信息失败（HTTP ${resp.status}）: ${text.trim()}`);
    }

    const parsed = JSON.parse(text) as { data?: DocPageMeta } & Partial<DocPageMeta>;
    const meta = parsed.data?.pageId ? parsed.data : (parsed as DocPageMeta);
    return meta;
  }

  async grantEditorAccess(
    pageId: string,
    requesterSsoSub: string,
    authorSsoSub: string,
  ): Promise<void> {
    if (!this.isConfigured()) {
      throw new BadGatewayException('LecDoc 内部桥接未配置');
    }
    const resp = await fetch(
      `${this.cfg.lecDocInternalUrl}/api/lec/pages/internal/orbit-grant-editor`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Orbit-Internal-Token': this.cfg.lecDocInternalToken,
        },
        body: JSON.stringify({ pageId, requesterSsoSub, authorSsoSub }),
        signal: AbortSignal.timeout(10_000),
      },
    ).catch((err: unknown) => {
      throw new BadGatewayException(
        `云文档授予编辑权失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    });

    if (!resp.ok) {
      const text = (await resp.text().catch(() => '')).slice(0, 1024).trim();
      throw new BadGatewayException(`云文档授予编辑权失败（HTTP ${resp.status}）: ${text}`);
    }
  }
}
