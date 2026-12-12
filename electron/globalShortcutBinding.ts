import type { globalShortcut } from 'electron';

export class GlobalShortcutBinding {
  private accelerator = '';

  constructor(
    private readonly shortcuts: Pick<typeof globalShortcut, 'register' | 'unregister'>,
    private readonly onTrigger: () => void,
  ) {}

  get active(): boolean {
    return this.accelerator !== '';
  }

  replace(accelerator: string, persist?: () => void): void {
    if (accelerator === this.accelerator) {
      // 启动时注册失败后，仍需允许清空配置中未生效的快捷键。
      persist?.();
      return;
    }

    if (accelerator) {
      const message = `无法注册快捷键 ${accelerator}，可能已被占用或当前系统不支持。`;
      let registered: boolean;
      try {
        registered = this.shortcuts.register(accelerator, this.onTrigger);
      } catch (cause) {
        throw new Error(message, { cause });
      }
      if (!registered) throw new Error(message);
    }

    try {
      persist?.();
    } catch (error) {
      if (accelerator) this.shortcuts.unregister(accelerator);
      throw error;
    }

    if (this.accelerator) this.shortcuts.unregister(this.accelerator);
    this.accelerator = accelerator;
  }
}
