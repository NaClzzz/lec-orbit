import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { MailMessageEntity } from './entities/mail-message.entity.js';
import { MailTemplateEntity } from './entities/mail-template.entity.js';
import { InternalMailController } from './internal-mail.controller.js';
import { MailController } from './mail.controller.js';
import { MailService } from './mail.service.js';
import { MailWorkerService } from './mail.worker.js';
import { AliyunDmMailProvider } from './providers/aliyun-dm-mail.provider.js';
import { DryRunMailProvider } from './providers/dry-run-mail.provider.js';
import { MAIL_PROVIDER, type MailProvider } from './providers/mail-provider.interface.js';
import { SmtpMailProvider } from './providers/smtp-mail.provider.js';

export function createMailProvider(cfg: AppConfig): MailProvider {
  switch (cfg.mail.provider) {
    case 'smtp':
      return new SmtpMailProvider({
        host: cfg.mail.smtpHost,
        port: cfg.mail.smtpPort,
        secure: cfg.mail.smtpSecure,
        user: cfg.mail.smtpUser,
        pass: cfg.mail.smtpPass,
      });
    case 'aliyun-dm':
      return new AliyunDmMailProvider({
        accessKeyId: cfg.mail.aliyunAccessKeyId,
        accessKeySecret: cfg.mail.aliyunAccessKeySecret,
        region: cfg.mail.aliyunRegion,
        endpoint: cfg.mail.aliyunEndpoint || undefined,
      });
    case 'dry-run':
    default:
      return new DryRunMailProvider();
  }
}

@Module({
  imports: [TypeOrmModule.forFeature([MailMessageEntity, MailTemplateEntity])],
  controllers: [MailController, InternalMailController],
  providers: [
    {
      provide: MAIL_PROVIDER,
      inject: [APP_CONFIG],
      useFactory: (cfg: AppConfig) => createMailProvider(cfg),
    },
    MailService,
    MailWorkerService,
  ],
  exports: [MailService],
})
export class MailModule {}
