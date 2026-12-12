interface LoginItemApp {
  isPackaged: boolean;
  getLoginItemSettings(): { executableWillLaunchAtLogin: boolean };
  setLoginItemSettings(settings: { openAtLogin: boolean; enabled?: boolean }): void;
}

/** 只读失败时返回 undefined 表示状态不可用；显式修改失败则抛错，阻止保存。 */
export function resolveAutoLaunch(
  app: LoginItemApp,
  platform: NodeJS.Platform,
  cached: boolean,
  requested?: boolean,
): boolean | undefined {
  if (!app.isPackaged) return requested ?? cached;
  if (platform !== 'win32') {
    if (requested !== undefined && requested !== cached) {
      app.setLoginItemSettings({ openAtLogin: requested });
    }
    return requested ?? cached;
  }

  try {
    // openAtLogin 只反映注册情况，任务管理器中禁用后仍可能为 true。
    const current = app.getLoginItemSettings().executableWillLaunchAtLogin;
    if (requested === undefined || current === requested) return current;

    app.setLoginItemSettings({ openAtLogin: requested, enabled: requested });
    const actual = app.getLoginItemSettings().executableWillLaunchAtLogin;
    if (actual === requested) return actual;
  } catch (cause) {
    if (requested === undefined) {
      console.warn('读取 Windows 开机自启状态失败。', cause);
      return undefined;
    }
    throw new Error('无法确认 Windows 开机自启设置，请在任务管理器的“启动应用”中检查。', { cause });
  }
  throw new Error('Windows 开机自启设置未生效，请在任务管理器的“启动应用”中检查。');
}
