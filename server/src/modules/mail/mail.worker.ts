import {
  Inject,
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { MailService } from './mail.service.js';

/**
 * 邮件发件箱后台轮询 Worker：
 * 按 MAIL_WORKER_INTERVAL_MS 定期扫描并限速投递 mail_messages 队列，支持优雅停机。
 */
@Injectable()
export class MailWorkerService implements OnModuleInit, BeforeApplicationShutdown {
  private readonly logger = new Logger(MailWorkerService.name);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly mailService: MailService,
  ) {}

  onModuleInit(): void {
    if (!this.cfg.mail.workerEnabled) {
      this.logger.log('邮件后台投递 Worker 已关闭（MAIL_WORKER_ENABLED=false）');
      return;
    }

    const intervalMs = this.cfg.mail.workerIntervalMs;
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref?.();

    this.logger.log(
      `邮件后台投递 Worker 已启动 | provider=${this.cfg.mail.provider} | interval=${intervalMs}ms | rateLimit=${this.cfg.mail.rateLimitPerMinute}/min`,
    );
  }

  /** 使用 BeforeApplicationShutdown 确保先于 TypeORM 连接池销毁前完成在途发信写库。 */
  async beforeApplicationShutdown(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.mailService.beginShutdown();
  }

  async tick(): Promise<void> {
    try {
      const report = await this.mailService.processQueueBatch();
      if (report.claimed > 0 || report.recoveredStale > 0) {
        this.logger.log(
          `邮件队列巡检完成 claimed=${report.claimed} sent=${report.sent} failed=${report.failed} dead=${report.dead} recovered=${report.recoveredStale}`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `邮件后台投递轮询异常: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
