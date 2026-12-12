import type { KeyboardEventHandler, Ref } from 'react';
import { Input, InputAddon, InputClear, InputGroup, type InputSize } from '@lec-space/ui/input';
import { SearchIcon, XIcon } from '@lec-space/ui/icons';

/** 内容区受控搜索框，aria-label 指明搜索范围，例如“搜索课程”。 */
export interface OrbitSearchFieldProps {
  value: string;
  onValueChange: (value: string) => void;
  'aria-label': string;
  size?: InputSize;
  placeholder?: string;
  /** 将页面快捷键焦点交给真实输入框。 */
  inputRef?: Ref<HTMLInputElement>;
  /** 搜索组合框布局、禁用状态及页面自定义按键。 */
  className?: string;
  disabled?: boolean;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
}

/** 首次 Esc 清空搜索；空值时留给外层菜单或弹窗处理。 */
export function OrbitSearchField({ value, onValueChange, size = 'md', placeholder, inputRef, className, disabled, onKeyDown, 'aria-label': label }: OrbitSearchFieldProps) {
  return (
    <InputGroup size={size} className={className}>
      <InputAddon><SearchIcon size={16} aria-hidden /></InputAddon>
      <Input size={size} value={value} onValueChange={onValueChange} placeholder={placeholder}
        aria-label={label} render={<input ref={inputRef} />} disabled={disabled}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (!event.defaultPrevented && !event.nativeEvent.isComposing && event.key === 'Escape' && value) {
            event.preventDefault();
            event.stopPropagation();
            onValueChange('');
          }
        }} />
      <InputClear disabled={disabled} aria-label="清空搜索"><XIcon size={14} aria-hidden /></InputClear>
    </InputGroup>
  );
}
