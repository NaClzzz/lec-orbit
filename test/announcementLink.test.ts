import { expect, test } from 'bun:test';
import { validateAnnouncementLink } from '../src/pages/inbox/announcementLink';

test('允许完整的 HTTP(S) 地址，保留路径、端口、查询及片段', () => {
  expect(validateAnnouncementLink('  HTTPS://EXAMPLE.com/a?b=1#c  ')).toEqual({ href: 'https://example.com/a?b=1#c' });
  expect(validateAnnouncementLink('http://localhost:8080')).toEqual({ href: 'http://localhost:8080/' });
});

test('空值、相对地址、非法协议及无效主机返回明确错误', () => {
  expect(validateAnnouncementLink('  ')).toEqual({ error: '请输入链接地址。' });
  for (const invalid of ['//example.com', 'example.com', '/a', 'https:///a', 'http://', 'https://a:99999', 'javascript:alert(1)', 'data:text/html,a', 'https://bad host']) {
    expect(validateAnnouncementLink(invalid)).toHaveProperty('error');
  }
});
