import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Mention } from '@lec-space/ui/mention';
import { GlassCard } from '@lec-space/ui/card';
import { GlassBadge } from '@lec-space/ui/badge';
import { GlassButton } from '@lec-space/ui/button';
import '@lec-space/ui/styles';
import '../../../src/styles/global.css';

function Fixture() {
  const [count, setCount] = useState(0);
  const activate = () => setCount((previous) => previous + 1);
  return (
    <main style={{ display: 'flex', alignItems: 'center', gap: 16, padding: 32 }}>
      <Mention name="成员" onClick={activate} />
      <Mention name="不可选成员" onClick={activate} disabled />
      <GlassCard role="button" tabIndex={0} onClick={activate}>成员名片</GlassCard>
      <GlassBadge onClick={activate}>在岗</GlassBadge>
      <GlassBadge onClick={activate} disabled>离岗</GlassBadge>
      <GlassButton material="tinted" onClick={activate}>登录</GlassButton>
      <output>{count}</output>
    </main>
  );
}
createRoot(document.querySelector('#root')).render(<Fixture />);
