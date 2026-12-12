import type { BackdropPreset } from '@shared/ipc';

type Palette = { base: string; colors: string[] };
type Spot = { x: number; y: number; radius: number };
export type BackdropTheme = 'light' | 'dark';

interface BackdropDefinition {
  id: BackdropPreset;
  name: string;
  description: string;
  supportsMotion: boolean;
  light: Palette;
  dark: Palette;
  previewLight: string;
  previewDark: string;
}

/** 中心与半径均按画幅归一化，预览色卡和流动画布共用同一组初始光斑。 */
export const spots: Spot[] = [
  { x: 0.02, y: 0.16, radius: 0.72 },
  { x: 0.17, y: 0.78, radius: 0.61 },
  { x: 0.61, y: 0.43, radius: 0.75 },
  { x: 0.94, y: 0.86, radius: 0.57 },
];

function preview(id: BackdropPreset, { base, colors }: Palette): string {
  if (id === 'grid') {
    const line = colors[0];
    return `radial-gradient(ellipse at center, ${colors[1]}, transparent 76%), repeating-linear-gradient(0deg, ${line} 0 1px, transparent 1px 8px), repeating-linear-gradient(90deg, ${line} 0 1px, transparent 1px 8px), ${base}`;
  }
  const gradients = colors.map((color, i) => {
    const { x, y, radius } = spots[i]!;
    return `radial-gradient(ellipse ${radius * 100}% ${radius * 100}% at ${x * 100}% ${y * 100}%, ${color}, transparent)`;
  });
  return [...gradients.reverse(), base].join(', ');
}

function preset(id: BackdropPreset, name: string, description: string, light: Palette, dark: Palette): BackdropDefinition {
  return { id, name, description, light, dark, supportsMotion: id !== 'pure' && id !== 'grid',
    previewLight: preview(id, light), previewDark: preview(id, dark) };
}

export const backdropPresets = {
  glacier: preset('glacier', '冰川流光', '冰蓝雾青',
    { base: '#edf4fc', colors: ['#a9cff7', '#b8e4e0', '#d5cef4'] },
    { base: '#0e1522', colors: ['#284b72', '#195051', '#32345c'] }),
  grid: preset('grid', '晨雾微格', '细格柔光',
    { base: '#f4f6fa', colors: ['#8195ae45', '#ffffffa6'] },
    { base: '#161920', colors: ['#b3bfd527', '#46516a22'] }),
  sunset: preset('sunset', '日落暖霞', '暖杏珊瑚',
    { base: '#faf3ee', colors: ['#f5c599', '#efbcc7', '#d9c7ec'] },
    { base: '#1a1320', colors: ['#493053', '#6c4431', '#542b45'] }),
  sage: preset('sage', '薄荷雾林', '青玉松雾',
    { base: '#eff6f2', colors: ['#bad5b6', '#a7dace', '#c1dfee'] },
    { base: '#101917', colors: ['#254a3b', '#21584e', '#254248'] }),
  prism: preset('prism', '极光棱镜', '虹彩色散',
    { base: '#f2f4fc', colors: ['#94bdfa', '#8cdecd', '#d1abee', '#efc2dd'] },
    { base: '#101222', colors: ['#294d91', '#196b66', '#5e3c80', '#613157'] }),
  pure: preset('pure', '极简素面', '纯净留白',
    { base: '#f5f7fa', colors: [] }, { base: '#181a1f', colors: [] }),
} satisfies Record<BackdropPreset, BackdropDefinition>;

/** 兼容热重载或旧配置缺省字段，确保底板方案始终回落到合法预设。 */
export function resolveBackdropPreset(value: unknown): BackdropPreset {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(backdropPresets, value)
    ? (value as BackdropPreset)
    : 'glacier';
}
