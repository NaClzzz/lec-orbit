import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { InternalTokenGuard } from '../../common/guards/internal-token.guard.js';
import { MailVarsSchema } from './mail.controller.js';
import { MailService } from './mail.service.js';

const UuidSchema = z.string().uuid('无效的邮件 ID');

const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('请填写有效的邮箱地址'));

const OptionalEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .optional()
  .refine(
    (v) => !v || z.email().safeParse(v).success,
    { message: '回信邮箱格式无效' },
  )
  .transform((v) => (v && v.length > 0 ? v : undefined));

const TemplateIdSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9_-]{1,63}$/, '模板编码仅支持小写字母、数字、短横线与下划线');

const InternalSendMailSchema = z.object({
  idempotencyKey: z.string().trim().min(1, '必须提供幂等键 idempotencyKey').max(200),
  sourceApp: z.string().trim().min(1).max(64).optional(),
  templateId: TemplateIdSchema,
  toEmail: EmailSchema,
  toName: z.string().trim().max(64).optional(),
  subjectOverride: z.string().trim().max(200).optional(),
  replyTo: OptionalEmailSchema,
  tagName: z.string().trim().max(64).optional(),
  vars: MailVarsSchema,
});

/**
 * 内部服务总线发信接口（/internal/v1/mail/*）：
 * 供集群内其他工作室服务通过 X-Orbit-Internal-Token 复用统一发件箱与模板能力。
 */
@Controller('internal/v1/mail')
@UseGuards(InternalTokenGuard)
export class InternalMailController {
  constructor(private readonly mailService: MailService) {}

  @Post('send')
  @HttpCode(HttpStatus.ACCEPTED)
  send(@Body() rawBody: unknown) {
    const input = InternalSendMailSchema.parse(rawBody);
    return this.mailService.enqueue(
      {
        idempotencyKey: input.idempotencyKey,
        templateId: input.templateId,
        toEmail: input.toEmail,
        toName: input.toName,
        subjectOverride: input.subjectOverride,
        replyTo: input.replyTo,
        tagName: input.tagName,
        vars: input.vars,
      },
      {
        userId: 'internal',
        displayName: input.sourceApp ?? 'internal-bus',
        source: input.sourceApp ?? 'internal-bus',
      },
    );
  }

  @Get('messages/:id')
  getMessage(@Param('id') id: string) {
    return this.mailService.getMessage(UuidSchema.parse(id));
  }
}
