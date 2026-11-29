import React from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, zhCN } from '@lec-space/liquidglass';
import '@lec-space/liquidglass/styles.css';
import '../../../src/styles/global.css';
import { StudioInvitesCard } from '../../../src/pages/settings/StudioInvitesCard';

const invite = { id: 'test', code: 'LEC-TEST', label: 'A'.repeat(128), status: 'active',
  maxUses: 25, usedCount: 0, allowedStudentNumbers: [], expiresAt: null };
const fixture = window.fixture = { requests: [], clipboard: [], failCopy: false, failRevoke: false, failCreate: false, empty: false };
window.orbit = { auth: {
  listStudioInvites: async () => fixture.empty ? [] : [invite],
  createStudioInvite: async input => {
    fixture.requests.push(input);
    if (fixture.failCreate) throw Error('邀请码请求参数无效。');
    await new Promise(resolve => { fixture.release = resolve; });
    return {...invite, id: 'second', code: 'LEC-NEW', label: input.label};
  },
  revokeStudioInvite: async id => {
    if (fixture.failRevoke) throw Error('仅工作室队长可管理邀请码。');
    return {...invite, id, status: 'revoked'};
  },
}, system: {
  copyText: async url => {
    if (fixture.failCopy) throw Error('clipboard denied');
    fixture.clipboard.push(url);
  },
} };
Object.defineProperty(navigator, 'clipboard', { value: {
  writeText: async () => { throw Error('expected native clipboard IPC'); },
} });
const root = createRoot(document.querySelector('#root'));
fixture.unmount = () => root.unmount();
fixture.theme = theme => {
  document.documentElement.dataset.theme = theme;
  root.render(<ConfigProvider locale={zhCN} theme={theme}><StudioInvitesCard /></ConfigProvider>);
};
fixture.theme('light');
