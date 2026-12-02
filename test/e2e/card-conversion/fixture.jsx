import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, zhCN } from '@lec-space/liquidglass';
import '@lec-space/liquidglass/styles.css';
import '../../../src/styles/global.css';
import { PunchApiError, punchApi } from '../../../src/services/punchApi';
import { useOrbitStore } from '../../../src/stores/useOrbitStore';
import { PunchCardsPage } from '../../../src/pages/punch-cards';
import { getCardConversionScope, useCardConversion } from '../../../src/pages/punch-cards/useCardConversion';

const recordKey = scope => `orbit:punch:card-conversion:${scope}`;
let workshopMountId = 0;
const fixture = window.cardConversion = {
  requests: [],
  settled: [],
  readPending(scope) {
    return JSON.parse(localStorage.getItem(recordKey(scope)));
  },
  seedPending(scope, record) {
    localStorage.setItem(recordKey(scope), JSON.stringify(record));
  },
  corruptPending(scope) {
    for (const storage of [localStorage, sessionStorage]) storage.setItem(recordKey(scope), '{"request":');
  },
  hasPendingData(scope) {
    return [localStorage, sessionStorage].some(storage => storage.getItem(recordKey(scope)) !== null);
  },
  blockPendingRead(scope) {
    const getItem = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === recordKey(scope)) throw new DOMException('Storage unavailable', 'SecurityError');
      return getItem.call(this, key);
    };
    fixture.restoreStorage = () => { Storage.prototype.getItem = getItem; };
  },
  switchAccount(subject, game) {
    useOrbitStore.setState({
      auth: { authenticated: true, profile: { subject }, isStudioMember: true, isAdmin: false },
      cardGame: { ...game, conversionViewer: { subject, scope: subject } },
    });
  },
  setWorkshopBalance(balance) {
    const current = useOrbitStore.getState().cardGame;
    if (!current) return;
    useOrbitStore.setState({ cardGame: { ...current, points: { ...current.points, balance } } });
  },
  resolve(index, result) {
    responses[index].resolve({
      state: useOrbitStore.getState().cardGame,
      result: typeof result === 'string' ? { message: result } : result,
    });
  },
  reject(index, status, message = status === 404 ? '暂无回执' : '网络断开') {
    responses[index].reject(new PunchApiError(message, status));
  },
  mountWorkshop(balance = 12, batch = false) {
    workshopMountId += 1;
    fixture.switchAccount('workshop', {
      week: '2026-12-01',
      points: { balance, earned: balance, spent: 0, rule: 'unified-coin-v2' },
      freeRemaining: 2,
      giftDraws: 0,
      pity: { srRemaining: 30, ssrRemaining: 70 },
      statuses: {},
      players: [],
      events: [],
      collection: [
        ...['第一张卡', '第二张卡'].map((name, index) => ({
          id: `r-${index}`, name, rarity: 'R', quantity: batch ? [5, 2][index] : 1, unlocked: true, usable: true,
        })),
        ...(batch ? [{ id: 'sr-1', name: '融合产物', rarity: 'SR', quantity: 0, unlocked: true }] : []),
      ],
      batchFuseMaxGroups: batch ? 10 : undefined,
      conversionRules: {
        fuse: batch ? {
          R: { outputRarity: 'SR', baseRate: 25, boostedRate: 45, boostCost: 12 },
        } : {},
        split: {
          R: {
            outputRarity: 'N',
            baseRate: 85,
            boostedRate: 95,
            boostCost: 3,
            boostTiers: [
              { tier: 1, cost: 3, rate: 95 },
              { tier: 2, cost: 4, rate: 97 },
              { tier: 3, cost: 5, rate: 99 },
            ],
          },
        },
      },
    });
    root.render(<ConfigProvider locale={zhCN} theme={batch ? 'dark' : 'light'}><PunchCardsPage key={workshopMountId} /></ConfigProvider>);
  },
};
const responses = [];
function deferRequest(request) {
  const pendingAtSend = fixture.readPending(request.scope);
  fixture.requests.push({ ...request, pendingAtSend });
  return new Promise((resolve, reject) => responses.push({ resolve, reject }));
}

punchApi.performCardAction = input => deferRequest({ method: 'POST', scope: input.conversionScope, input });
punchApi.getCardActionStatus = (requestKey, scope) => deferRequest({ method: 'GET', scope, requestKey });
punchApi.fetchCardArtUrl = async () => null;

function onSettled(response) {
  fixture.settled.push(response.result.message);
}

function RecoveryProbe() {
  const scope = useOrbitStore(({ auth, cardGame }) => getCardConversionScope(auth, cardGame));
  const recovery = useCardConversion(scope, onSettled);
  useEffect(() => {
    fixture.scope = scope;
    fixture.recovery = recovery;
  });
  return null;
}

fixture.switchAccount('alice');
const root = createRoot(document.querySelector('#root'));
root.render(<RecoveryProbe />);
