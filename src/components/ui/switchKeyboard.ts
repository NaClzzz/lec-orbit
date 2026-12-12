import type { KeyboardEvent } from 'react';

/** 独立偏好开关用 Enter 切换。表单中的 Enter 仍交给组件库提交表单。 */
export function activateSwitchOnEnter(event: KeyboardEvent<HTMLElement>): void {
  const button = event.target;
  if (event.key !== 'Enter' || !(button instanceof HTMLButtonElement)
    || button.getAttribute('role') !== 'switch' || button.form) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat && !button.disabled) button.click();
}
