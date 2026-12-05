import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@lec-space/ui/styles';
import { OrbitUIProvider } from '../../../src/components/ui/OrbitUIProvider';
import { MiniAppEngagementDialog } from '../../../src/pages/hub/MiniAppEngagementDialog';
import { InboxPage } from '../../../src/pages/inbox';
import { useOrbitStore } from '../../../src/stores/useOrbitStore';
import { orbitServerApi } from '../../../src/services/orbitServerApi';

const target = { appId: 'fixture', name: '示例作品' };
const fixture = window.fixture = { withdrawals: [], gl: 0 };
const getContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function (kind, ...options) {
  if (kind === 'webgl2') fixture.gl++;
  return getContext.call(this, kind, ...options);
};
const now = new Date();
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(now);
orbitServerApi.getMiniAppStats = async () => ({
  totalPlays: 12, uniquePlayers: 3, myPlayCount: 2, avgRating: 4.5, ratingCount: 2,
  players: [], activePlayers: [], reviews: [], myRatingChances: 1, dailyRatingsRemaining: 2,
  dailyMaxRatingsGlobal: 2, dailyAppRatingsRemaining: 1, dailyMaxRatingsPerApp: 1,
  dailyTrend: [{ day, plays: 12, uniquePlayers: 3 }],
});
fixture.overlays = () => useOrbitStore.getState().uiProviderOverlayCount;
orbitServerApi.deleteAnnouncement = async (id) => {
  fixture.withdrawals.push(id);
  await new Promise((resolve, reject) => {
    fixture.finishWithdrawal = ok => ok ? resolve() : reject(new Error('网络暂时不可用'));
  });
};
useOrbitStore.setState({
  auth: { authenticated: true, isAdmin: true },
  refreshOrbitCenter: async () => {}, refreshStudioMembers: async () => {},
  orbitAnnouncements: [{ id: 'ann', title: '示例公告', contentText: '公告正文', contentHtml: '<p>公告正文</p>',
    authorName: '队长', createdAt: now.toISOString(), isReadByMe: true, readCount: 1, totalCount: 2 }],
});

function Fixture() {
  const [inbox, setInbox] = useState(false);
  return <OrbitUIProvider colorScheme="light" syncNativeOverlay>
    {inbox ? <InboxPage /> : <MiniAppEngagementDialog target={target} onClose={() => setInbox(true)} />}
  </OrbitUIProvider>;
}

createRoot(document.getElementById('root')).render(<Fixture />);
