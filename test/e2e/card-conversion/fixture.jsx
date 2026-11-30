import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { PunchApiError, punchApi } from '../../../src/services/punchApi';
import { useOrbitStore } from '../../../src/stores/useOrbitStore';
import { getCardConversionScope, useCardConversion } from '../../../src/pages/punch-cards/useCardConversion';

const recordKey = scope => `orbit:punch:card-conversion:${scope}`;
const fixture = window.cardConversion = {
  requests: [],
  settled: [],
  readPending(scope) {
    return JSON.parse(localStorage.getItem(recordKey(scope)));
  },
  seedPending(scope, record) {
    localStorage.setItem(recordKey(scope), JSON.stringify(record));
  },
  switchAccount(subject) {
    useOrbitStore.setState({
      auth: { authenticated: true, profile: { subject }, isStudioMember: true, isAdmin: false },
      cardGame: { conversionViewer: { subject, scope: subject } },
    });
  },
  resolve(index, message) {
    responses[index].resolve({ result: { message } });
  },
  reject(index, status) {
    responses[index].reject(new PunchApiError(status === 404 ? '暂无回执' : '网络断开', status));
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
createRoot(document.querySelector('#root')).render(<RecoveryProbe />);
