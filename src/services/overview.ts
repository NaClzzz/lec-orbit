import type { AxiosInstance } from 'axios';

type Envelope = Record<string, unknown> & { errors?: Record<string, { status: number; message: string }> };
const unsupported = new Set<string>();
const probes = new Map<string, Promise<void>>();
const supported = new Set<string>();

/** 只缓存基址的路由能力。不同账号、参数的并发调用只共享探测信号，各自读取业务数据。 */
export const overviewTransport = {
  read(
    client: AxiosInstance,
    base: string,
    path: string,
    params?: object,
  ): Promise<Envelope | undefined> | undefined {
    const key = JSON.stringify([base, path]);
    if (unsupported.has(key)) return;
    const fetch = async () => {
      try {
        const { data } = await client.get<Envelope>(path, { baseURL: base, params });
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('聚合响应格式无效');
        supported.add(key);
        return data;
      } catch (error) {
        const status = (error as { status?: number } | null)?.status;
        if (status !== 404 && status !== 405 && status !== 501) throw error;
        supported.delete(key);
        unsupported.add(key);
        return undefined;
      }
    };
    const pending = probes.get(key);
    if (pending) return pending.then(() => (unsupported.has(key) ? undefined : fetch()));
    const result = fetch();
    if (!supported.has(key)) {
      const done = () => {
        probes.delete(key);
      };
      probes.set(key, result.then(done, done));
    }
    return result;
  },
};

/** 整体错误或局部错误沿用业务错误类型。只有确定未实现路由才能调用旧读取。 */
export function overviewSection<Raw, Value>(
  response: ReturnType<typeof overviewTransport.read>,
  key: string,
  adapt: (raw: Raw) => Value,
  legacy: () => Promise<Value>,
  errorType: new (message: string, status?: number) => Error,
  canFallback?: () => boolean,
) {
  const fallback = () => canFallback && !canFallback()
    ? Promise.reject(new DOMException('此次读取已结束', 'AbortError'))
    : legacy();
  if (!response) return fallback();
  return response.then((data) => {
    if (data === undefined) return fallback();
    const error = data.errors?.[key];
    if (error) throw new errorType(error.message, error.status);
    if (!Object.hasOwn(data, key)) throw new errorType('聚合响应缺少所需数据');
    return adapt(data[key] as Raw);
  });
}
