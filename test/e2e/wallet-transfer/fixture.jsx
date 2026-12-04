import React from 'react';
import { createRoot } from 'react-dom/client';
import '@lec-space/ui/styles';
import { OrbitUIProvider } from '../../../src/components/ui/OrbitUIProvider';
import { EconomyWalletDialog } from '../../../src/components/EconomyWalletDialog';
import { SubmitReportDialog } from '../../../src/components/SubmitReportDialog';
import { useOrbitStore } from '../../../src/stores/useOrbitStore';
import { orbitServerApi } from '../../../src/services/orbitServerApi';
import { punchApi } from '../../../src/services/punchApi';

const fixture = window.walletFixture = { transfers: [], reports: [], counts: () => {
  const state = useOrbitStore.getState();
  return [state.uiProviderOverlayCount, state.activeOverlayCount];
} };
useOrbitStore.setState({
  auth: { authenticated: true, profile: { subject: 'self' } },
  studioMembers: [{ id: 'member', name: '测试成员', username: 'member' }],
  refreshStudioMembers: async () => {}, refreshCardGame: async () => {},
});
orbitServerApi.getMyEconomyWallet = async () => ({
  coinBalance: 180, frozenCoins: 0, lifetimeEarnedCoins: 300, weeklyTradeMinutes: 40,
  quotas: { maxCoinPerOrder: 120, dailyCoinRemaining: 110, weeklyPunchGainRemaining: 80, weeklyPunchLossRemaining: 80 },
});
orbitServerApi.listMyEconomyLedger = async () => [];
orbitServerApi.listMyEconomyOrders = async () => [];
// 同一笔打赏第一次响应丢失，重试必须复用键、金额、收款人和留言。
orbitServerApi.tipEconomyCoin = async input => {
  fixture.transfers.push(input);
  if (fixture.transfers.length === 1) throw Error('模拟响应丢失');
};
punchApi.submitPunchReport = async input => { fixture.reports.push(input); };
createRoot(document.querySelector('#root')).render(<OrbitUIProvider colorScheme="dark" syncNativeOverlay>
  <EconomyWalletDialog /><SubmitReportDialog />
</OrbitUIProvider>);
