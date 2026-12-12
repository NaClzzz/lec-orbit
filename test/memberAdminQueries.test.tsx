import { expect, mock, spyOn, test } from 'bun:test';
import { act } from 'react';
import { mount, setupDom } from './helpers/queryDom';
import { flush, member, setupOrbit } from './helpers/orbitQueries';
import { punchApi } from '../src/services/punchApi';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import * as components from '../src/components/ui';

mock.module('../src/components/ui', () => ({
  ...components,
  OrbitAlertDialog: ({onConfirm}) => <button id="confirm" onClick={onConfirm}>确认删除</button>,
}));
const { MembersAdminPanel } = await import('../src/pages/captain-admin/MembersAdminPanel');
const { useAdminQuery } = await import('../src/pages/captain-admin/adminPanelShared');

test('删除正式成员后列表与跨页面选择器只补读一次，其他查询继续命中', async () => {
  setupDom(); setupOrbit();
  useOrbitStore.setState({ready:true, auth:member('队长',true)});
  const item = {id:'成员一',username:'member',displayName:'测试成员',role:'member',status:'active',enrollYear:2024};
  const members = spyOn(punchApi, 'fetchAdminMembers').mockResolvedValueOnce([item] as never).mockResolvedValue([]);
  const remove = spyOn(punchApi, 'deleteAdminMember').mockResolvedValue(undefined);
  const other = mock(async () => '独立排班');
  function Selector() {
    const { data } = useAdminQuery(punchApi.fetchAdminMembers, '加载正式成员失败', true, {cacheKey:['members'],ttlMs:60_000});
    useAdminQuery(other, '排班', true, {cacheKey:['duty'],ttlMs:60_000});
    return <div>{data?.length}</div>;
  }
  const admin = await mount(<MembersAdminPanel />); const select = await mount(<Selector />);
  try {
    expect(members).toHaveBeenCalledTimes(1); expect(select.el.textContent).toBe('1');
    const button = Array.from(admin.el.querySelectorAll('button')).find(b => b.textContent === '删除')!;
    await act(async () => { button.click(); });
    await act(async () => { admin.el.querySelector<HTMLButtonElement>('#confirm')!.click(); await flush(); });
    expect(remove.mock.calls).toEqual([['成员一']]); expect(members).toHaveBeenCalledTimes(2);
    expect(select.el.textContent).toBe('0');
    expect(admin.el.textContent).toContain('没有符合条件的正式成员');
    expect(other).toHaveBeenCalledTimes(1);
  } finally { await admin.unmount(); await select.unmount(); mock.restore(); }
});

