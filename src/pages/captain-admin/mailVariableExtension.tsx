/**
 * TipTap 自定义原子行内变量芯片节点（Atomic Inline Variable Node）：
 * - 类似 Maily.to / Resend / Loops / lec-doc：变量在编辑态始终是不可拆碎的彩色胶囊芯片，绝不露出 {{key}} 源码；
 * - 按一次 Backspace 干脆删除整颗芯片，点击芯片回调打开轻量变量配置弹窗；
 * - 序列化为 `<span data-mail-var="key">{{key}}</span>`，与前后端渲染引擎 100% 互通。
 */
import { mergeAttributes, Node } from '@tiptap/core';
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from '@tiptap/react';
import { useSyncExternalStore, type MutableRefObject } from 'react';
import type { MailTemplateVariableDef } from '@shared/mailTemplates';
import styles from './CaptainAdmin.module.css';

export interface MailVariableBridge {
  variablesRef: MutableRefObject<MailTemplateVariableDef[]>;
  onClickVariableRef: MutableRefObject<(varKey: string) => void>;
  /** 可选：变量元数据变更订阅器，确保变量改名或改示例值时芯片视图实时刷新。 */
  subscribe?: (listener: () => void) => () => void;
  getVersion?: () => number;
}

const NOOP_SUBSCRIBE = () => () => {};
const NOOP_VERSION = () => 0;

function createVariableNodeView(bridge: MailVariableBridge) {
  return function MailVariableChipView({ node, selected }: NodeViewProps) {
    // 订阅外部变量表版本号，变量改名后芯片文案立即同步更新
    useSyncExternalStore(
      bridge.subscribe ?? NOOP_SUBSCRIBE,
      bridge.getVersion ?? NOOP_VERSION,
    );
    const varKey = String(node.attrs.varKey ?? '');
    const def = bridge.variablesRef.current.find((v) => v.key === varKey);
    const label = def?.label || varKey || '未命名变量';
    const sample = def?.sample ? `示例：${def.sample}` : '点击配置该变量';

    return (
      <NodeViewWrapper as="span" className={styles.ttVarWrap}>
        <span
          role="button"
          tabIndex={-1}
          contentEditable={false}
          className={`${styles.ttVarChip} ${selected ? styles.ttVarChipSelected : ''}`}
          title={`${label}（{{${varKey}}}）· ${sample}`}
          onMouseDown={(e) => {
            // 阻止编辑器失去选区焦点闪烁，支持点击芯片直接弹出设置
            e.preventDefault();
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (varKey) {
              bridge.onClickVariableRef.current(varKey);
            }
          }}
        >
          <span className={styles.ttVarDot} aria-hidden="true" />
          <span>{label}</span>
        </span>
      </NodeViewWrapper>
    );
  };
}

export function createMailVariableExtension(bridge: MailVariableBridge) {
  return Node.create({
    name: 'mailVariable',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,

    addAttributes() {
      return {
        varKey: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-mail-var') ?? '',
          renderHTML: (attributes: Record<string, unknown>) => ({
            'data-mail-var': String(attributes.varKey ?? ''),
          }),
        },
      };
    },

    parseHTML() {
      return [{ tag: 'span[data-mail-var]' }];
    },

    renderHTML({ HTMLAttributes }) {
      const key = String(HTMLAttributes['data-mail-var'] ?? '');
      return ['span', mergeAttributes(HTMLAttributes), `{{${key}}}`];
    },

    addNodeView() {
      return ReactNodeViewRenderer(createVariableNodeView(bridge));
    },
  });
}
