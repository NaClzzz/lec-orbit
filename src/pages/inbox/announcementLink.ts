/** 公告编辑器只接受带主机名的 HTTP(S) 绝对地址，返回规范化后的链接或就地提示。 */
export function validateAnnouncementLink(raw: string): { href: string } | { error: string } {
  const value = raw.trim();
  if (!value) return { error: '请输入链接地址。' };
  if (!/^https?:\/\/[^/\s\\]/i.test(value) || /[\s\\]/.test(value)) {
    return { error: '请输入以 http:// 或 https:// 开头的完整网址。' };
  }
  try {
    return { href: new URL(value).href };
  } catch {
    return { error: '网址无效，请检查主机名和端口。' };
  }
}
