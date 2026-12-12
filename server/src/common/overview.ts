import { HttpException } from '@nestjs/common';

/** 各段共享一次 HTTP 往返。单段异常单独编码，客户端可保留该段上次成功值。 */
export async function collectOverview<T extends Record<string, () => unknown>>(reads: T) {
  const values = {} as Partial<{ [K in keyof T]: Awaited<ReturnType<T[K]>> }>;
  const errors: Record<string, { status: number; message: string }> = {};
  await Promise.all(
    Object.entries(reads).map(async ([key, read]) => {
      try {
        Object.assign(values, { [key]: await read() });
      } catch (error) {
        errors[key] =
          error instanceof HttpException
            ? { status: error.getStatus(), message: error.message }
            : { status: 500, message: '暂时无法读取该项数据' };
      }
    }),
  );
  return { ...values, errors, syncedAt: new Date().toISOString() };
}
