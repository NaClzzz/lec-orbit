import { MailVariableKind } from '../../../common/business-enums.js';
import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/** 支持内置 5 套主题名，或自定义纯色 `#RRGGBB`、双色渐变 `#RRGGBB,#RRGGBB`。 */
export type MailBannerTheme =
  | 'ocean'
  | 'cobalt'
  | 'emerald'
  | 'slate'
  | 'amber'
  | (string & {});

export interface MailTemplateVariableDef {
  /** 变量键名（英文标识，如 candidateName、track、reportTime），对应正文里的 {{key}}。 */
  key: string;
  /** 表单展示中文名称（如「录取方向」「报到时间」）。 */
  label: string;
  /** 输入框占位提示。 */
  placeholder?: string;
  /** 实时预览时的示例值（未填写时自动展示，保证开箱即预览）。 */
  sample: string;
  /** 是否必填（正式发信时校验，缺失则拒绝入队）。 */
  required?: boolean;
  /** 控件类型：单行文本 / 多行文本 / 链接 / 布尔开关 / 下拉枚举。 */
  kind?: `${MailVariableKind}`;
  /** 当 kind 为 select 时的候选选项列表。 */
  options?: string[];
  /** 是否收纳到发信页「更多选填项」折叠区，保持主表单极简。 */
  advanced?: boolean;
  /** 批量名单粘贴时的列映射（extra1=第3列，extra2=第4列）。 */
  batchColumn?: 'extra1' | 'extra2';
}

export interface MailTemplateInfoRowDef {
  /** 关键信息行标签（如「报到时间」「报到地点」），渲染为【标签】值。 */
  label: string;
  /** 支持 {{varKey}} 插值的内容表达式；若插值后为空则自动隐藏该行。 */
  value: string;
}

/**
 * 邮件模板配置表：
 * - 支持队长在独立「模板管理」工作台新建/编辑/删除自定义模板；
 * - 也支持对内置系统模板（recruit-offer / recruit-interview / recruit-result / studio-notice）做定制覆盖，删除覆盖行即可一键恢复官方默认。
 */
@Entity({ name: 'mail_templates' })
@Index('idx_mail_templates_code', ['code'], { unique: true })
export class MailTemplateEntity {
  @PrimaryColumn({ name: 'id', type: 'uuid' })
  id!: string;

  /** 模板唯一编码（slug，如 recruit-offer 或 2026-fall-offer），发信接口通过该值引用模板。 */
  @Column({ name: 'code', type: 'varchar', length: 64 })
  code!: string;

  @Column({ name: 'name', type: 'varchar', length: 80 })
  name!: string;

  @Column({ name: 'description', type: 'varchar', length: 240, default: '' })
  description!: string;

  @Column({ name: 'default_tag', type: 'varchar', length: 64, default: 'lec-orbit-recruit' })
  defaultTag!: string;

  @Column({ name: 'banner_theme', type: 'varchar', length: 256, default: 'ocean' })
  bannerTheme!: MailBannerTheme;

  @Column({ name: 'banner_subtitle', type: 'varchar', length: 80, default: 'LEC STUDIO' })
  bannerSubtitle!: string;

  @Column({ name: 'banner_slogan', type: 'varchar', length: 120, default: '' })
  bannerSlogan!: string;

  @Column({ name: 'subject_template', type: 'varchar', length: 200 })
  subjectTemplate!: string;

  /** 正文模板：按空行分段，支持 {{varKey}} 插值与 [链接文字]({{urlKey}}) 轻量链接语法。 */
  @Column({ name: 'body_template', type: 'text' })
  bodyTemplate!: string;

  @Column({ name: 'info_rows', type: 'jsonb', default: () => "'[]'::jsonb" })
  infoRows!: MailTemplateInfoRowDef[];

  @Column({ name: 'signature', type: 'varchar', length: 80, default: '乐程软件工作室' })
  signature!: string;

  @Column({ name: 'disclaimer', type: 'text', default: '' })
  disclaimer!: string;

  @Column({ name: 'variables', type: 'jsonb', default: () => "'[]'::jsonb" })
  variables!: MailTemplateVariableDef[];

  @Column({ name: 'is_system', type: 'boolean', default: false })
  isSystem!: boolean;

  @Column({ name: 'updated_by', type: 'varchar', length: 128, default: '' })
  updatedBy!: string;

  @Column({ name: 'updated_by_name', type: 'varchar', length: 64, default: '' })
  updatedByName!: string;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'NOW()' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'NOW()' })
  updatedAt!: Date;
}
