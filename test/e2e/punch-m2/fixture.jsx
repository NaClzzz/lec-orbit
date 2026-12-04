import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@lec-space/ui/styles';
import { OrbitUIProvider } from '../../../src/components/ui/OrbitUIProvider';
import { PunchTodayPage } from '../../../src/pages/punch-today';
import { PunchGrowthPage } from '../../../src/pages/punch-growth';
import { useOrbitStore } from '../../../src/stores/useOrbitStore';
import { punchApi } from '../../../src/services/punchApi';
import { buildHomeLayoutStorageKey, createDefaultHomeLayoutDocument } from '../../../src/shared/homeWidgets';

const key = buildHomeLayoutStorageKey(null);
const original = createDefaultHomeLayoutDocument();
localStorage.setItem(key, JSON.stringify(original));
const fixture = window.fixture = { key, original, result: 'error' };
// 记录申请图形上下文的画布，而不是依赖测试机是否提供硬件加速。
const glCanvases = new Set();
const getContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function(kind, ...options) {
  if (kind === 'webgl2') glCanvases.add(this);
  return getContext.call(this, kind, ...options);
};
fixture.glRequests = () => glCanvases.size;
fixture.fever = feverActive => useOrbitStore.setState({ feverActive });
fixture.member = () => useOrbitStore.setState({ teamActive: [{ userId: 'fixture', displayName: '测试伙伴', checkedInAt: new Date().toISOString() }] });
fixture.overlays = () => useOrbitStore.getState().activeOverlayCount;
punchApi.fetchMyWeeklyHistory = async () => {
  if (fixture.result === 'error') throw Error('测试网络不可用');
  return fixture.result === 'empty' ? [] : [{ weekKey: '2026-11-30', weeklyGoalSeconds: 3600, totalDurationSeconds: 0, sessionsCount: 1, assessmentComplete: false }];
};
punchApi.fetchMyRecords = async () => [];
punchApi.fetchWeeklyReport = async () => null;

function Fixture() {
  const [page, setPage] = useState('today');
  fixture.showGrowth = () => {
    useOrbitStore.setState({ auth: { authenticated: true, profile: { subject: 'fixture' }, isStudioMember: false } });
    setPage('growth');
  };
  return <OrbitUIProvider colorScheme="light" withToastRegion>
    <main style={{ height: '100vh' }}>{page === 'today' ? <PunchTodayPage /> : <PunchGrowthPage />}</main>
  </OrbitUIProvider>;
}
createRoot(document.querySelector('#root')).render(<Fixture />);
