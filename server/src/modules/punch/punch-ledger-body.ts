import type { NestNodeApplication } from '@nestjs/platform-node';

export function registerLedgerEntryBodyParser(app: NestNodeApplication): void {
  // 2 MiB 凭证经 Base64 编码后约 2.67 MiB，仅新增流水接口使用较大的 JSON 上限。
  app.useBodyParser('json', {
    limit: '3mb',
    type: (request) => {
      const path = request.url?.split('?', 1)[0]?.replace(/\/$/, '');
      const mediaType = request.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase();
      return request.method === 'POST' && path === '/team-ledger/admin/entries' && mediaType === 'application/json';
    },
  });
  // 注册了定制 JSON parser 后，NodeAdapter 不会再自动注册默认 JSON parser。
  app.useBodyParser('json');
}
