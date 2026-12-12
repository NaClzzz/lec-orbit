import { ColorPicker, ColorPickerSwatches, ColorPickerSwatchItem } from '@lec-space/ui/color-picker';
import styles from './OrbitColorSwatchPicker.module.css';

/** 课程、日历分组各自传入允许的预设色；回调返回供持久化的十六进制色值。 */
export interface OrbitColorSwatchPickerProps {
  colors: readonly string[];
  value: string;
  onValueChange: (value: string) => void;
  'aria-label': string;
}

export function OrbitColorSwatchPicker({ colors, value, onValueChange, 'aria-label': label }: OrbitColorSwatchPickerProps) {
  return (
    <ColorPicker value={value} onValueChange={onValueChange} format="hex" bordered={false} aria-label={label}>
      <ColorPickerSwatches className={styles.swatches}>
        {colors.map((color) => (
          <ColorPickerSwatchItem key={color} value={color} aria-label={color} className={styles.swatch} />
        ))}
      </ColorPickerSwatches>
    </ColorPicker>
  );
}
